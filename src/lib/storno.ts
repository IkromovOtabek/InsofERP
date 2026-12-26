import { db } from "./db";
import type { Prisma } from "@/generated/prisma";
import { audit } from "./audit";
import { lockStock, STOCK_EPS } from "./stock-lock";
import { lockReceipt } from "./receipt-payables";
import { receiptAmounts } from "./receipt-vat";
import { money, qty as fq } from "./format";

/**
 * Storno — xato kiritilgan kirim hujjati yoki zamesni bekor qilish. Yozuvlar o'chirilmaydi:
 * har bir sklad harakatiga teskari harakat (o'sha tur, o'sha sklad, o'sha tannarx, ishorasi teskari)
 * yoziladi, hujjat CANCELLED deb belgilanadi (kim, qachon, sabab) va audit jurnaliga tushadi.
 *
 * Teskari kirim (RECEIPT, qty < 0, o'sha unitCost) o'rtacha tannarxda asl kirimni aynan yo'qqa
 * chiqaradi: `avgUnitCosts` Σ(qty × narx) / Σqty ni RECEIPT harakatlarining ishorasi bilan hisoblaydi.
 *
 * Rad etiladi: qoldiq minusga tushsa (xomashyo allaqachon sarflangan / mahsulot jo'natilgan),
 * kirimga to'lov bog'langan bo'lsa (avval to'lovni storno qilish kerak), ta'minot zanjiridan kelgan kirim.
 * Ruxsat (DIRECTOR yoki direktor bergan amal) — chaqiruvchida.
 */
export type StornoResult = { ok: true; note: string } | { error: string };

class StornoError extends Error {}

type Move = {
  warehouseId: string; materialId: string | null; productId: string | null; qty: Prisma.Decimal | number; type: Prisma.StockMoveCreateManyInput["type"];
  unitCost: Prisma.Decimal | number | null; brigadeId: string | null; recipientId?: string | null; employeeId?: string | null; vehicleId?: string | null;
  /** Tayyor mahsulot qaysi brigada omborida — teskari yozuv ham o'sha omborga (`lib/brigade-products.ts`) */
  ownerBrigadeId?: string | null;
};

/**
 * Teskari harakatlardan keyin qoldiq (sklad × xomashyo/mahsulot) minusga tushmasligini tekshiradi.
 * Hujjat harakatlari sklad × xomashyo bo'yicha jamlanadi (kirim + «Darhol kimga berildi» avto chiqimi bir-birini
 * yo'qqa chiqaradi) — faqat qoldiqni kamaytiradigan (jami musbat) qatorlar tekshiriladi.
 */
async function checkNoNegative(tx: Prisma.TransactionClient, moves: Move[], names: Map<string, string>) {
  const need = new Map<string, { warehouseId: string; materialId: string | null; productId: string | null; qty: number }>();
  for (const m of moves) {
    const k = `${m.warehouseId}|${m.materialId ?? ""}|${m.productId ?? ""}`;
    const cur = need.get(k) ?? { warehouseId: m.warehouseId, materialId: m.materialId, productId: m.productId, qty: 0 };
    cur.qty += Number(m.qty);
    need.set(k, cur);
  }
  const short: string[] = [];
  for (const n of need.values()) {
    if (n.qty <= STOCK_EPS) continue; // teskarisi qoldiqni oshiradi yoki o'zgartirmaydi
    const b = await tx.stockMove.aggregate({
      where: { warehouseId: n.warehouseId, ...(n.materialId ? { materialId: n.materialId } : { productId: n.productId }) },
      _sum: { qty: true },
    });
    const bal = Number(b._sum.qty ?? 0);
    if (bal - n.qty < -STOCK_EPS) short.push(`${names.get(n.materialId ?? n.productId ?? "") ?? "?"}: qoldiq ${fq(Math.max(0, bal))}, qaytarish kerak ${fq(n.qty)}`);
  }
  if (short.length) throw new StornoError(`Bekor qilinsa qoldiq minusga tushadi (allaqachon sarflangan yoki jo'natilgan): ${short.join("; ")}`);
}

/** `reverseMoves`/`cancelBatchTx` rad etgani — xabari foydalanuvchiga boradi (boshqa hujjat stornosi bilan bitta tranzaksiyada). */
export const isStornoError = (e: unknown): e is Error => e instanceof StornoError;

/** Har harakatga teskarisi (o'sha tur, sklad, ombor, tannarx, ishorasi teskari). Reys yuklashini qaytarish ham shuni ishlatadi (`lib/trips.ts`). */
export async function reverseMoves(tx: Prisma.TransactionClient, moves: Move[], refType: string, refId: string, note: string, userId: string) {
  if (!moves.length) return;
  // Brigadaga berilgani (kirimdagi «Kimga» = brigada): teskari StockMove + brigada qoldig'idan ayirish (BrigadeMove ISSUE −)
  const toBrigade = moves.filter((m) => m.type === "BRIGADE_ISSUE" && m.brigadeId && m.materialId);
  const rest = moves.filter((m) => !toBrigade.includes(m));
  if (rest.length) {
    await tx.stockMove.createMany({
      data: rest.map((m) => ({
        type: m.type, warehouseId: m.warehouseId, materialId: m.materialId, productId: m.productId, brigadeId: m.brigadeId,
        recipientId: m.recipientId ?? null, employeeId: m.employeeId ?? null, vehicleId: m.vehicleId ?? null, ownerBrigadeId: m.ownerBrigadeId ?? null,
        qty: -Number(m.qty), unitCost: m.unitCost, refType, refId, note, createdById: userId,
      })),
    });
  }
  for (const m of toBrigade) {
    const back = await tx.stockMove.create({
      data: {
        type: m.type, warehouseId: m.warehouseId, materialId: m.materialId, brigadeId: m.brigadeId,
        qty: -Number(m.qty), unitCost: m.unitCost, refType, refId, note, createdById: userId,
      },
    });
    await tx.brigadeMove.create({
      data: { type: "ISSUE", brigadeId: m.brigadeId!, materialId: m.materialId!, qty: Number(m.qty), unitCost: m.unitCost, refType: "StockMove", refId: back.id, note, createdById: userId },
    });
  }
}

/** Kirim bilan brigadaga darhol berilgan xomashyo hali brigada qo'lida bormi (sarflangan / qaytarilgan bo'lsa storno rad). */
async function checkBrigadeHeld(tx: Prisma.TransactionClient, moves: Move[], names: Map<string, string>) {
  const need = new Map<string, { brigadeId: string; materialId: string; qty: number }>();
  for (const m of moves) {
    if (m.type !== "BRIGADE_ISSUE" || !m.brigadeId || !m.materialId) continue;
    const k = `${m.brigadeId}|${m.materialId}`;
    const cur = need.get(k) ?? { brigadeId: m.brigadeId, materialId: m.materialId, qty: 0 };
    cur.qty += -Number(m.qty);
    need.set(k, cur);
  }
  const short: string[] = [];
  for (const n of need.values()) {
    if (n.qty <= STOCK_EPS) continue;
    const held = Number((await tx.brigadeMove.aggregate({ where: { brigadeId: n.brigadeId, materialId: n.materialId }, _sum: { qty: true } }))._sum.qty ?? 0);
    if (held < n.qty - STOCK_EPS) short.push(`${names.get(n.materialId) ?? "?"}: brigadada ${fq(Math.max(0, held))}, qaytarish kerak ${fq(n.qty)}`);
  }
  if (short.length) throw new StornoError(`Bekor qilib bo'lmaydi: brigada xomashyoning bir qismini sarflagan yoki qaytargan (${short.join("; ")})`);
}

/** Kirim hujjatini storno qilish. */
export async function cancelReceipt(id: string, reason: string, userId: string): Promise<StornoResult> {
  const why = reason.trim();
  if (why.length < 3) return { error: "Bekor qilish sababini yozing" };
  return db.$transaction(async (tx): Promise<StornoResult> => {
    // Kirim qulfi (to'lash bilan navbat) va sklad qulfi (qoldiq tekshiruvi bilan navbat)
    await lockReceipt(tx, id);
    await lockStock(tx);
    const rec = await tx.goodsReceipt.findUnique({ where: { id }, include: { items: { include: { material: { select: { id: true, name: true } } } }, supply: { select: { docNo: true } } } });
    if (!rec) throw new StornoError("Kirim topilmadi");
    if (rec.cancelledAt) throw new StornoError("Kirim allaqachon bekor qilingan");
    if (rec.supply) throw new StornoError(`Bu kirim ta'minot zayavkasidan (${rec.supply.docNo}) — puli zanjirda ajratilgan. Bekor qilish moliya bilan ta'minot bo'limi orqali hal qilinadi`);
    const paid = await tx.cashTransaction.aggregate({ where: { type: "EXPENSE", refType: "GoodsReceipt", refId: id, cancelledAt: null }, _sum: { amount: true }, _count: { _all: true } });
    if (paid._count._all > 0) {
      throw new StornoError(`Kirimga ${paid._count._all} ta to'lov bog'langan (${money(Number(paid._sum.amount ?? 0))}). Avval to'lovni bekor qiling (Kirim-Chiqim → chiqimni o'chirish), keyin kirimni`);
    }
    const moves = await tx.stockMove.findMany({ where: { refType: "GoodsReceipt", refId: id } });
    const names = new Map(rec.items.map((i) => [i.material.id, i.material.name]));
    await checkNoNegative(tx, moves, names);
    await checkBrigadeHeld(tx, moves, names);
    await reverseMoves(tx, moves, "GoodsReceipt", id, `Bekor qilish ${rec.docNo}: ${why}`, userId);
    const r = await tx.goodsReceipt.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelReason: why, cancelledById: userId } });
    if (r.count !== 1) throw new StornoError("Kirim shu payt boshqa joyda o'zgardi — sahifani yangilang");
    // Audit: hujjat summasi QQS bilan (va alohida QQS) — storno aynan shu summalarni bekor qiladi
    const { base, vat, total } = receiptAmounts(rec.items);
    await audit(tx, userId, "STATUS_CHANGE", "GoodsReceipt", id, { status: "ACTIVE" }, { status: "CANCELLED", reason: why, reversedMoves: moves.length, base, vat, total });
    return { ok: true, note: `${rec.docNo} bekor qilindi: ${moves.length} ta sklad harakati teskari yozildi` };
  }).catch((e: Error) => { if (e instanceof StornoError) return { error: e.message }; throw e; });
}

/** Zamesni storno qilish: xomashyo skladga qaytadi, tayyor mahsulot qoldiqdan chiqariladi. */
export async function cancelBatch(id: string, reason: string, userId: string): Promise<StornoResult> {
  const why = reason.trim();
  if (why.length < 3) return { error: "Bekor qilish sababini yozing" };
  return db.$transaction(async (tx): Promise<StornoResult> => {
    await lockStock(tx);
    return { ok: true, note: await cancelBatchTx(tx, id, why, userId) };
  }).catch((e: Error) => { if (e instanceof StornoError) return { error: e.message }; throw e; });
}

/**
 * Zames stornosi tranzaksiya ichida — boshqa amal bilan birga (reys yuklashini qaytarish: avtomatik zames, `lib/trips.ts`).
 * Sklad qulfi (`lockStock`) chaqiruvchida olingan bo'ladi. Rad etilsa xato tashlanadi (`isStornoError`), natija — izoh matni.
 */
export async function cancelBatchTx(tx: Prisma.TransactionClient, id: string, why: string, userId: string): Promise<string> {
  const b = await tx.productionBatch.findUnique({ where: { id }, include: { product: { select: { id: true, name: true } } } });
  if (!b) throw new StornoError("Zames topilmadi");
  if (b.cancelledAt) throw new StornoError("Zames allaqachon bekor qilingan");
  const moves = await tx.stockMove.findMany({ where: { refType: "ProductionBatch", refId: id }, include: { material: { select: { name: true } }, product: { select: { name: true } } } });
  const names = new Map<string, string>();
  for (const m of moves) {
    if (m.materialId && m.material) names.set(m.materialId, m.material.name);
    if (m.productId && m.product) names.set(m.productId, m.product.name);
  }
  await checkNoNegative(tx, moves, names);
  await reverseMoves(tx, moves, "ProductionBatch", id, `Bekor qilish ${b.batchNo}: ${why}`, userId);
  const r = await tx.productionBatch.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelReason: why, cancelledById: userId } });
  if (r.count !== 1) throw new StornoError("Zames shu payt boshqa joyda o'zgardi — sahifani yangilang");
  // Zayavka faqat shu zames tufayli "Ishlab chiqarilmoqda" bo'lgan bo'lsa — "Tasdiqlangan" ga qaytadi
  if (b.orderId) {
    const [batches, trips, progress] = await Promise.all([
      tx.productionBatch.count({ where: { orderId: b.orderId, cancelledAt: null } }),
      tx.trip.count({ where: { orderId: b.orderId, status: { not: "CANCELLED" } } }),
      tx.brigadeTask.count({ where: { orderId: b.orderId, doneQty: { gt: 0 } } }),
    ]);
    if (!batches && !trips && !progress) {
      const o = await tx.order.updateMany({ where: { id: b.orderId, status: "IN_PRODUCTION" }, data: { status: "CONFIRMED" } });
      if (o.count) await audit(tx, userId, "STATUS_CHANGE", "Order", b.orderId, { status: "IN_PRODUCTION" }, { status: "CONFIRMED", by: "batch-storno", batchId: id });
    }
  }
  await audit(tx, userId, "STATUS_CHANGE", "ProductionBatch", id, { status: "ACTIVE" }, { status: "CANCELLED", reason: why, reversedMoves: moves.length, qty: Number(b.qtyM3), product: b.product.name });
  return `${b.batchNo} bekor qilindi: ${moves.length} ta sklad harakati teskari yozildi`;
}
