import type { Prisma } from "@/generated/prisma";
import { lockStock, STOCK_EPS } from "@/lib/stock-lock";
import { takeFromOwners } from "@/lib/brigade-products";
import { findProducts } from "@/lib/realization-log";
import { WB_IN_REF, WB_OUT_REF } from "@/lib/waybill-ref";
import { fmtNum } from "@/lib/format";

/**
 * Skladlararo TTN (2026-12-25, Otabek: «Gisht Zavod — ikkinchi skladimiz»): yuk xati mijozga emas, o'z skladimizga yozilgan
 * (`Waybill.toWarehouseId`). Realizatsiyaga, debitorka va tushumga tushmaydi — har qatorga juft `TRANSFER`: bir skladdan chiqim,
 * ikkinchisiga kirim. Korxona bo'yicha jami qoldiq o'zgarmaydi. Haydovchi reysi — Hisob varag'ida (`syncWaybillLedgerTx`).
 *  · Manbada yetmasa — rad (sotuvdan farqi: ko'chirish yo'q narsani ikkinchi skladda paydo qilmasin).
 *  · Manbada omborlar tartibi sotuvdagidek (umumiy hovli → brigadalar); qabul skladida — umumiy hovli.
 *  · Beton (m³) ko'chirilmaydi — saqlanmaydigan mahsulot.
 */
export class WaybillTransferError extends Error {}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
export type TransferLine = { productId: string; name: string; unit: string; qty: number };

export async function transferLines(lines: { productName: string; qty: number }[]): Promise<TransferLine[]> {
  const found = await findProducts(lines.map((l) => l.productName));
  return lines.map((l, n) => {
    const p = found[n];
    if (!p) throw new WaybillTransferError(`${n + 1}-qator: «${l.productName}» mahsulotlar ro'yxatida yo'q — ro'yxatdagi nomni tanlang`);
    if (p.unit === "m3") throw new WaybillTransferError(`${n + 1}-qator: beton skladga ko'chirilmaydi`);
    return { productId: p.id, name: p.name, unit: p.unit, qty: r3(l.qty) };
  });
}

/** Juft yozuvlar. `parts` — manba omborlari oldindan ma'lum bo'lsa (eski sotuvni ko'chirishga aylantirish); aks holda tartib bo'yicha. */
export async function writeTransferTx(
  tx: Prisma.TransactionClient,
  w: { id: string; no: string; date: Date; from: { id: string; name: string }; to: { id: string; name: string } },
  lines: TransferLine[], userId: string, parts?: { productId: string; owner: string | null; qty: number }[],
): Promise<void> {
  await lockStock(tx);
  const need = new Map<string, TransferLine>();
  for (const l of lines) { const x = need.get(l.productId); need.set(l.productId, { ...l, qty: r3((x?.qty ?? 0) + l.qty) }); }
  const sums = await tx.stockMove.groupBy({ by: ["productId"], where: { warehouseId: w.from.id, productId: { in: [...need.keys()] } }, _sum: { qty: true } });
  const have = new Map(sums.map((s) => [s.productId!, Number(s._sum.qty ?? 0)]));
  const short = parts ? [] : [...need.values()].filter((l) => (have.get(l.productId) ?? 0) < l.qty - STOCK_EPS);
  if (short.length) throw new WaybillTransferError(`«${w.from.name}» da yetarli emas: ${short.map((l) => `${l.name} — bor ${fmtNum(Math.max(0, have.get(l.productId) ?? 0), 3)}, kerak ${fmtNum(l.qty, 3)}`).join("; ")}`);
  for (const l of need.values()) {
    const from = parts ? parts.filter((p) => p.productId === l.productId) : (await takeFromOwners(tx, { warehouseId: w.from.id, productId: l.productId, qty: l.qty })).map((p) => ({ owner: p.owner, qty: p.qty }));
    const base = { type: "TRANSFER" as const, productId: l.productId, date: w.date, refId: w.id, createdById: userId, note: `TTN №${w.no}: ${w.from.name} → ${w.to.name}` };
    for (const p of from) await tx.stockMove.create({ data: { ...base, warehouseId: w.from.id, ownerBrigadeId: p.owner, qty: -p.qty, refType: WB_OUT_REF } });
    await tx.stockMove.create({ data: { ...base, warehouseId: w.to.id, qty: l.qty, refType: WB_IN_REF } });
  }
}

/** Qaytarish: shu yuk xatining sof harakati teskari yozuv bilan yopiladi (o'sha kunda). Qabul skladidan sarflangan bo'lsa — rad. */
export async function reverseTransferTx(tx: Prisma.TransactionClient, w: { id: string; no: string }, userId: string): Promise<void> {
  await lockStock(tx);
  const moves = await tx.stockMove.findMany({ where: { refId: w.id, refType: { in: [WB_OUT_REF, WB_IN_REF] } }, select: { warehouseId: true, productId: true, ownerBrigadeId: true, qty: true, refType: true, date: true } });
  const net = new Map<string, (typeof moves)[number] & { sum: number }>();
  for (const m of moves) {
    const k = `${m.refType}|${m.warehouseId}|${m.productId}|${m.ownerBrigadeId ?? ""}|${m.date.getTime()}`;
    const x = net.get(k) ?? { ...m, sum: 0 };
    x.sum = r3(x.sum + Number(m.qty));
    net.set(k, x);
  }
  const live = [...net.values()].filter((x) => Math.abs(x.sum) > STOCK_EPS);
  for (const x of live.filter((m) => m.sum > 0)) {
    const b = Number((await tx.stockMove.aggregate({ where: { warehouseId: x.warehouseId, productId: x.productId, ownerBrigadeId: x.ownerBrigadeId }, _sum: { qty: true } }))._sum.qty ?? 0);
    if (b < x.sum - STOCK_EPS) {
      const [p, wh] = await Promise.all([tx.product.findUnique({ where: { id: x.productId! }, select: { name: true } }), tx.warehouse.findUnique({ where: { id: x.warehouseId }, select: { name: true } })]);
      throw new WaybillTransferError(`«${wh?.name}» da ${p?.name} ${fmtNum(b, 3)} dona qolgan, qaytarish uchun ${fmtNum(x.sum, 3)} kerak — avval u yerdagi chiqimlarni tuzating`);
    }
  }
  for (const x of live) {
    await tx.stockMove.create({ data: { type: "TRANSFER", warehouseId: x.warehouseId, productId: x.productId, ownerBrigadeId: x.ownerBrigadeId, qty: -x.sum, date: x.date, refType: x.refType, refId: w.id, note: `TTN №${w.no}: ko'chirish qaytarildi`, createdById: userId } });
  }
}
