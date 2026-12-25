import type { Prisma } from "@/generated/prisma";
import { db } from "./db";
import { MANUAL_OUTPUT_REF } from "./product-stock";
import { STOCK_EPS } from "./stock-lock";
import { brigadeLabel } from "./issue-target";
import { WB_IN_REF } from "./waybill-ref";

/**
 * Sklad → Tayyor mahsulot qo'shish → «Excel ko'rinish»: «Realizatsiya 2026» kitobining «Mahsulot 12» varag'i kabi oy matritsasi.
 * Qatorlar brigada bloklarida (oxirida «Jami <brigada>»), ustunlar — oyning har kuni × «Ishlab ch. / Chiqim / Qoldiq», keyin oy jami.
 *
 *  · Ishlab ch. — brigada ishlab chiqargani: qo'lda kiritilgan (`MANUAL_OUTPUT_REF`) va topshiriqdan (PRODUCTION_OUTPUT).
 *  · Chiqim — boshqa hamma harakat (reys, brak, ko'chirish, tuzatish) teskari ishora bilan: Qoldiq = oldingi + Ishlab ch. − Chiqim
 *    doim to'g'ri chiqadi. Boshqa ombordan ko'chirib kelingan bo'lsa Chiqim manfiy bo'lishi mumkin.
 *  · Qoldiq — kun oxiridagi brigada ombori qoldig'i (oy boshidagi qoldiq + kunlar).
 * Faol brigadada barcha faol dona mahsulot qatori bor (harakatsiz — nol); umumiy hovli va nofaol brigada — faqat harakati borlari.
 * Tanlangan sklad bo'yicha; kun chegarasi server vaqti (Asia/Tashkent), boshqa sklad hisobotlari kabi.
 */
/** `brak` — `out` ning brak qismi (kiritish varag'ida alohida ustun) */
export type YardCell = { in: number; out: number; brak: number; close: number };
export type YardMonthRow = { productId: string; name: string; open: number; days: YardCell[]; month: YardCell; cost: number | null; price: number };
/** `brigadeId` null — umumiy hovli (brigadasiz) */
export type YardMonthBlock = { brigadeId: string | null; name: string; rows: YardMonthRow[] };

/**
 * Kirim («Ishlab ch.») qoidasi bitta joyda — Excel ko'rinish, Hovli jadvali (`ownerTurnover`) va uning oynasi (`yardMoves`) uchun:
 * topshiriqdan chiqqani (teskarisi ham — ayiriladi) va brigadaga qo'lda qo'shilgani. Qolgan hamma harakat — Chiqim (netto).
 * `oneWarehouse` — bitta sklad ko'rilyapti: TTN bilan boshqa skladdan kelgan yuk (qaytarilgani ayirilib) ham Kirim. Barcha
 * skladlar birga ko'rilganda ko'chirish kirim emas — ikki tomoni bir-birini yopadi.
 */
export const madeWhere = (oneWarehouse = false): Prisma.StockMoveWhereInput =>
  ({ OR: [{ type: "PRODUCTION_OUTPUT" }, { type: "ADJUSTMENT", refId: MANUAL_OUTPUT_REF, qty: { gt: 0 } }, ...(oneWarehouse ? [{ type: "TRANSFER" as const, refType: WB_IN_REF }] : [])] });
/** `madeWhere` ning teskarisi. `NOT` emas: refId bo'sh (NULL) yozuvlar SQL'da tushib qolardi */
export const notMadeWhere = (oneWarehouse = false): Prisma.StockMoveWhereInput =>
  ({
    type: { not: "PRODUCTION_OUTPUT" }, OR: [{ type: { not: "ADJUSTMENT" } }, { refId: null }, { refId: { not: MANUAL_OUTPUT_REF } }, { qty: { lte: 0 } }],
    ...(oneWarehouse ? { AND: [{ OR: [{ type: { not: "TRANSFER" as const } }, { refType: null }, { refType: { not: WB_IN_REF } }] }] } : {}),
  });

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function monthBounds(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return { from: new Date(y, m - 1, 1), to: new Date(y, m, 1), days: new Date(y, m, 0).getDate() };
}

export async function yardMonth(ym: string, warehouseId: string, costs?: Map<string, number | null>): Promise<{ days: number; blocks: YardMonthBlock[] }> {
  const { from, to, days } = monthBounds(ym);
  const dona = { productId: { not: null }, product: { unit: { not: "m3" } }, warehouseId } as const;
  const [opening, moves, products, brigades] = await Promise.all([
    db.stockMove.groupBy({ by: ["productId", "ownerBrigadeId"], where: { ...dona, date: { lt: from } }, _sum: { qty: true } }),
    db.stockMove.findMany({ where: { ...dona, date: { gte: from, lt: to } }, select: { date: true, qty: true, type: true, refType: true, refId: true, productId: true, ownerBrigadeId: true } }),
    db.product.findMany({ where: { unit: { not: "m3" } }, select: { id: true, name: true, price: true, isActive: true } }),
    db.brigade.findMany({ where: { OR: [{ isActive: true, isBru: false }, { ownedMoves: { some: { warehouseId, productId: { not: null } } } }] }, select: { id: true, name: true, isActive: true, isBru: true, leader: { select: { fullName: true } } } }),
  ]);
  const prod = new Map(products.map((p) => [p.id, p]));
  // owner ("" — umumiy hovli) → productId → qator
  const byOwner = new Map<string, Map<string, YardMonthRow>>();
  const rowOf = (owner: string | null, productId: string | null) => {
    const p = productId ? prod.get(productId) : undefined;
    if (!p) return null;
    const k = owner ?? "";
    let m = byOwner.get(k);
    if (!m) { m = new Map(); byOwner.set(k, m); }
    let r = m.get(p.id);
    if (!r) {
      r = { productId: p.id, name: p.name, open: 0, days: Array.from({ length: days }, () => ({ in: 0, out: 0, brak: 0, close: 0 })), month: { in: 0, out: 0, brak: 0, close: 0 }, cost: costs?.get(p.id) ?? null, price: Number(p.price) };
      m.set(p.id, r);
    }
    return r;
  };
  for (const o of opening) {
    const q = Number(o._sum.qty ?? 0);
    if (Math.abs(q) <= STOCK_EPS) continue;
    const r = rowOf(o.ownerBrigadeId, o.productId);
    if (r) r.open = r3(r.open + q);
  }
  for (const mv of moves) {
    const r = rowOf(mv.ownerBrigadeId, mv.productId);
    if (!r) continue;
    const q = Number(mv.qty);
    const c = r.days[mv.date.getDate() - 1];
    if (!c) continue;
    // Topshiriq qaydi bekor qilinsa teskari PRODUCTION_OUTPUT (manfiy) shu kunga yoziladi — chiqim emas, ishlab chiqarilgandan ayiriladi
    const made = mv.type === "PRODUCTION_OUTPUT" || (mv.type === "TRANSFER" && mv.refType === WB_IN_REF) || (q > 0 && mv.type === "ADJUSTMENT" && mv.refId === MANUAL_OUTPUT_REF);
    if (made) c.in = r3(c.in + q);
    else c.out = r3(c.out - q);
    if (mv.refType === "ProductDefect") c.brak = r3(c.brak - q);
  }
  // Excel'dagidek: har faol brigadada barcha faol tayyor mahsulot qatori (harakati bo'lmasa ham — nol bilan, son kiritish uchun)
  const active = products.filter((p) => p.isActive);
  for (const b of brigades) if (b.isActive && !b.isBru) for (const p of active) rowOf(b.id, p.id);
  for (const m of byOwner.values()) for (const r of m.values()) {
    let bal = r.open;
    for (const c of r.days) {
      bal = r3(bal + c.in - c.out);
      c.close = bal;
      r.month.in = r3(r.month.in + c.in);
      r.month.out = r3(r.month.out + c.out);
      r.month.brak = r3(r.month.brak + c.brak);
    }
    r.month.close = bal;
  }
  const sortRows = (m?: Map<string, YardMonthRow>) => [...(m?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name, "uz", { numeric: true }));
  // Faol brigadalar (bo'sh bo'lsa ham — qator qo'shib kiritiladi), nofaoli — faqat shu skladda harakati bo'lsa
  const blocks: YardMonthBlock[] = brigades
    .filter((b) => b.isActive || byOwner.has(b.id))
    .map((b) => ({ brigadeId: b.id, name: brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }), rows: sortRows(byOwner.get(b.id)) }))
    .sort((a, b) => a.name.localeCompare(b.name, "uz", { numeric: true }));
  if (byOwner.has("")) blocks.push({ brigadeId: null, name: "Umumiy hovli", rows: sortRows(byOwner.get("")) });
  return { days, blocks };
}
