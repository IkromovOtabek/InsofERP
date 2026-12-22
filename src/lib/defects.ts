import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma";
import { audit } from "@/lib/audit";
import { qty as fq } from "@/lib/format";
import { unitLabel } from "@/lib/unit";
import { lockStock, STOCK_EPS } from "@/lib/stock-lock";
import { pickProductWarehouse } from "@/lib/warehouse";
import { ownerBalances, takeFromOwners } from "@/lib/brigade-products";

/**
 * Brak yozuvi — yagona joy (veb sex sahifasi ham, brigadir ilovasi ham).
 *
 * Mahsulot hovli qoldig'idan WRITE_OFF bilan ayriladi — shuning uchun qoldiqdan ko'p brak
 * yozib bo'lmaydi (u holda mahsulot hali kirim qilinmagan bo'ladi).
 */
export type DefectInput = { productId: string; qty: number; reason: string; brigadeId?: string | null; note?: string | null; taskId?: string | null; /** Brak sanasi; bo'sh — hozir */ date?: Date };

/** Topshiriq bo'yicha brak yig'indisi (id → miqdor) — kartochka va jadvallarda "nechtasi brak" uchun. */
export async function taskDefectTotals(taskIds: string[]): Promise<Map<string, number>> {
  if (!taskIds.length) return new Map();
  const g = await db.productDefect.groupBy({ by: ["taskId"], where: { taskId: { in: taskIds } }, _sum: { qty: true } });
  return new Map(g.map((r) => [r.taskId!, Number(r._sum.qty ?? 0)]));
}

export async function addProductDefect(d: DefectInput, userId: string): Promise<{ error: string } | { ok: true; id: string; text: string }> {
  if (!(d.qty > 0)) return { error: "Miqdor 0 dan katta bo'lsin" };
  if (!d.reason.trim()) return { error: "Sababini tanlang" };
  const product = await db.product.findUnique({ where: { id: d.productId }, select: { id: true, name: true, unit: true, price: true } });
  if (!product) return { error: "Mahsulot topilmadi" };

  // Tekshiruv va yozuv bitta tranzaksiyada, sklad qulfi ostida: ikki brak bir vaqtda kelsa
  // ikkalasi eski qoldiqni ko'rib o'tib ketmasin (bajarilganidan / hovlidagidan ko'p brak).
  const res = await db.$transaction(async (tx) => {
    await lockStock(tx);
    return writeDefect(tx, d, product, userId);
  });
  if ("error" in res) return res;
  return { ok: true, id: res.id, text: `${fq(d.qty)} ${unitLabel(product.unit)} ${product.name} — brak (${d.reason})` };
}

/**
 * Brak aynan shu sklad va shu brigada omboridan yechiladi (boshqa omborga o'tmaydi) — «Tayyor mahsulot qo'shish»da ishlab chiqarilgani
 * bilan birga yozilganda. `check` — omborda yetishi tekshiriladi (hozirgina kirim qilingan qatorda shart emas).
 */
type DefectFrom = { warehouseId: string; check: boolean };
type DefectProduct = { id: string; name: string; unit: string; price: Prisma.Decimal | number };

/** Bitta brak yozuvi — sklad qulfi chaqiruvchida (`addProductDefect`, `addProductDefectLines`, `product-stock.ts` → `addProductStockLines`). */
export async function writeDefect(tx: Prisma.TransactionClient, d: DefectInput, product: DefectProduct, userId: string, from?: DefectFrom): Promise<{ error: string } | { id: string }> {
  let brigadeId = d.brigadeId || null;
  // Topshiriqdan chiqqan brak — shu topshiriqda bajarilganidan (oldingi braklar ayirilgan) ko'p bo'lolmaydi
  if (d.taskId) {
    const t = await tx.brigadeTask.findUnique({ where: { id: d.taskId }, select: { doneQty: true, brigadeId: true, orderItem: { select: { productId: true } } } });
    if (!t) return { error: "Topshiriq topilmadi" };
    if (t.orderItem.productId !== product.id) return { error: "Brak topshiriqdagi mahsulotga yozilishi kerak" };
    const g = await tx.productDefect.aggregate({ where: { taskId: d.taskId }, _sum: { qty: true } });
    const prev = Number(g._sum.qty ?? 0);
    const room = Number(t.doneQty) - prev;
    if (d.qty > room + STOCK_EPS) {
      return { error: room > 0 ? `Bu topshiriqda bajarilgan ${fq(Number(t.doneQty))} ${unitLabel(product.unit)}, shundan ${fq(prev)} brak yozilgan — yana ko'pi bilan ${fq(room)}` : "Avval bajarilgan miqdorni kiriting — brak undan oshmaydi" };
    }
    brigadeId = brigadeId ?? t.brigadeId;
  }
  // Qoldiq va hisobdan chiqarish bitta skladda (avval asosiy sklad) — tasodifiy skladdan minusga ketmasin
  if (from?.check) {
    const have = (await ownerBalances(tx, from.warehouseId, product.id)).get(brigadeId) ?? 0;
    if (d.qty > have + STOCK_EPS) return { error: `omborda faqat ${fq(Math.max(0, have))} ${unitLabel(product.unit)} bor — brak undan ko'p bo'lolmaydi. Avval ishlab chiqarilganini kiriting` };
  }
  const wh = from ? { id: from.warehouseId } : await pickProductWarehouse(tx, product.id, d.qty);
  if ("short" in wh) {
    if (wh.none) return { error: "Sklad ochilmagan" };
    return { error: `Hovlida ${product.name} faqat ${fq(Math.max(0, wh.total))} ${unitLabel(product.unit)}${wh.detail ? ` (${wh.detail})` : ""} — brak bitta skladdagi qoldiqdan ko'p bo'lolmaydi. Avval ishlab chiqarilgani qayd qilinsin.` };
  }

  const date = d.date ?? new Date();
  const def = await tx.productDefect.create({
    data: { date, productId: product.id, qty: d.qty, amount: Math.round(d.qty * Number(product.price) * 100) / 100, reason: d.reason, brigadeId, taskId: d.taskId || null, note: d.note || null, createdById: userId },
  });
  // Brak avval shu brigada omboridan yechiladi (u chiqargan), yetmasa — umumiy hovli va boshqa omborlardan
  const parts = from ? [{ owner: brigadeId, qty: d.qty }] : await takeFromOwners(tx, { warehouseId: wh.id, productId: product.id, qty: d.qty, prefer: brigadeId ? [brigadeId] : [] });
  for (const part of parts) {
    await tx.stockMove.create({
      data: {
        date, type: "WRITE_OFF", warehouseId: wh.id, productId: product.id, brigadeId, ownerBrigadeId: part.owner, qty: -part.qty,
        refType: "ProductDefect", refId: def.id, note: `Brak: ${d.reason}${d.note ? ` · ${d.note}` : ""}`, createdById: userId,
      },
    });
  }
  await audit(tx, userId, "CREATE", "ProductDefect", def.id, undefined, def);
  return { id: def.id };
}

/**
 * Sklad → Tayyor mahsulot qo'shish → «Brak» varag'i: bir sana, bir nechta qator (mahsulot, brigada, miqdor, sabab).
 * Hammasi bitta tranzaksiyada — biror qator xato bo'lsa (hovlida yetmaydi va h.k.) hech biri yozilmaydi.
 */
export async function addProductDefectLines(
  input: { date: Date; lines: { productId: string; qty: number; reason: string; brigadeId?: string | null }[]; note?: string | null; /** Berilsa — faqat shu sklad va qatordagi brigada omboridan */ warehouseId?: string },
  userId: string,
): Promise<{ error: string } | { ok: true; count: number; total: number; noPrice: string[] }> {
  if (!input.lines.length) return { error: "Kamida bitta qator kerak" };
  for (const [i, l] of input.lines.entries()) {
    const at = input.lines.length > 1 ? `${i + 1}-qator: ` : "";
    if (!l.productId) return { error: `${at}Mahsulot tanlanmagan` };
    if (!(l.qty > 0) || !Number.isInteger(l.qty)) return { error: `${at}Miqdor butun son va 0 dan katta bo'lsin` };
    if (!l.reason.trim()) return { error: `${at}Sababini tanlang` };
  }
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  const products = new Map((await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, unit: true, price: true } })).map((p) => [p.id, p]));
  if (ids.some((id) => { const p = products.get(id); return !p || p.unit === "m3"; })) return { error: "Faqat dona mahsulotga brak yoziladi" };
  const note = input.note?.trim() || null;
  try {
    await db.$transaction(async (tx) => {
      await lockStock(tx);
      for (const [i, l] of input.lines.entries()) {
        const r = await writeDefect(tx, { productId: l.productId, qty: l.qty, reason: l.reason, brigadeId: l.brigadeId || null, note, date: input.date }, products.get(l.productId)!, userId, input.warehouseId ? { warehouseId: input.warehouseId, check: true } : undefined);
        if ("error" in r) throw new LineError(input.lines.length > 1 ? `${i + 1}-qator: ${r.error}` : r.error);
      }
    });
  } catch (e) {
    if (e instanceof LineError) return { error: e.message };
    throw e;
  }
  return { ok: true, count: input.lines.length, total: input.lines.reduce((s, l) => s + l.qty, 0), noPrice: noPriceNames(products.values()) };
}

class LineError extends Error {}

/** Sotuv narxi yo'q mahsulotlar — brak summasi 0 bo'ladi, ya'ni oylikdan ushlanmaydi (foydalanuvchiga aytiladi). */
export const noPriceNames = (products: Iterable<{ name: string; price: Prisma.Decimal | number }>) => [...products].filter((p) => !(Number(p.price) > 0)).map((p) => p.name);

/**
 * «Excel ko'rinish»: «Brak» katagini kamaytirish / bo'shatish. Shu kun · sklad · brigada · mahsulot brak yozuvlari eng yangisidan
 * kamaytiriladi (to'liq yopilgani o'chadi, summasi mos kamayadi) — qaysi yozuvga tegish mumkinligi `canDeleteDefect` da.
 * Hovliga qaytishi brakning o'z sanasi bilan yoziladi: o'sha kun katagi va qoldig'i to'g'ri chiqsin.
 */
export async function reduceProductDefects(
  input: { warehouseId: string; productId: string; brigadeId: string; day: Date; qty: number },
  who: { userId: string; role: string },
): Promise<{ error: string } | { ok: true }> {
  if (!(input.qty > 0)) return { error: "Kamaytirish miqdori 0 dan katta bo'lsin" };
  const from = new Date(input.day); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(to.getDate() + 1);
  try {
    await db.$transaction(async (tx) => {
      await lockStock(tx);
      const defects = await tx.productDefect.findMany({ where: { productId: input.productId, brigadeId: input.brigadeId, date: { gte: from, lt: to } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      const r3 = (n: number) => Math.round(n * 1000) / 1000;
      let left = input.qty;
      for (const def of defects) {
        if (left <= STOCK_EPS) break;
        if (!canDeleteDefect(def, who)) continue;
        // Shu yozuv bo'yicha shu ombordan hozir yechilgani (oldingi qaytarishlar ayirilgan)
        const own = await tx.stockMove.aggregate({ where: { refType: "ProductDefect", refId: def.id, warehouseId: input.warehouseId, ownerBrigadeId: input.brigadeId }, _sum: { qty: true } });
        const old = Number(def.qty);
        const take = r3(Math.min(left, old, -Number(own._sum.qty ?? 0)));
        if (take <= STOCK_EPS) continue;
        await tx.stockMove.create({
          data: {
            date: def.date, type: "ADJUSTMENT", warehouseId: input.warehouseId, productId: def.productId, brigadeId: def.brigadeId, ownerBrigadeId: input.brigadeId, qty: take,
            refType: "ProductDefect", refId: def.id, note: "Brak kamaytirildi", createdById: who.userId,
          },
        });
        const rest = r3(old - take);
        if (rest <= STOCK_EPS) {
          await tx.productDefect.delete({ where: { id: def.id } });
          await audit(tx, who.userId, "DELETE", "ProductDefect", def.id, def);
        } else {
          const data = { qty: rest, amount: Math.round((Number(def.amount) * rest / old) * 100) / 100 };
          await tx.productDefect.update({ where: { id: def.id }, data });
          await audit(tx, who.userId, "UPDATE", "ProductDefect", def.id, { qty: def.qty, amount: def.amount }, data);
        }
        left = r3(left - take);
      }
      if (left > STOCK_EPS) throw new LineError("Faqat bugun o'zingiz yozgan brakni kamaytira olasiz — qolganini direktor kamaytiradi");
    });
  } catch (e) {
    if (e instanceof LineError) return { error: e.message };
    throw e;
  }
  return { ok: true };
}

/** Brak yozuvini o'chira oladimi: direktor — har doim, boshqalar — faqat bugun o'zi yozganini (veb va mobil bir qoida). */
export function canDeleteDefect(def: { createdById: string; createdAt: Date }, who: { userId: string; role: string }): boolean {
  if (who.role === "DIRECTOR") return true;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return def.createdById === who.userId && def.createdAt >= today;
}

/**
 * Xato yozilgan brakni o'chirish — yagona joy (veb sex sahifasi ham, mobil ilova ham). Hovli qoldig'i qaytadi:
 * StockMove o'zgarmas jurnal — brak harakati o'chirilmaydi, teskari yozuv bilan qoldiq qaytariladi.
 * Ruxsat (`production` → `report`) — chaqiruvchida; kim qaysi yozuvni — shu yerda (`canDeleteDefect`).
 */
export async function deleteProductDefect(id: string, who: { userId: string; role: string }): Promise<{ error: string } | { ok: true }> {
  const def = await db.productDefect.findUnique({ where: { id } });
  if (!def) return { error: "Yozuv topilmadi" };
  if (!canDeleteDefect(def, who)) {
    return { error: "Faqat bugun o'zingiz yozgan brakni o'chira olasiz — qolganini direktor o'chiradi" };
  }
  await db.$transaction(async (tx) => {
    await lockStock(tx);
    // Ombor bo'yicha hozir yechilib turgani: qisman kamaytirilgan brak (`reduceProductDefects`) ikki marta qaytmasin
    const moves = await tx.stockMove.groupBy({ by: ["warehouseId", "productId", "brigadeId", "ownerBrigadeId"], where: { refType: "ProductDefect", refId: id }, _sum: { qty: true } });
    for (const m of moves) {
      const out = Number(m._sum.qty ?? 0);
      if (Math.abs(out) <= STOCK_EPS) continue;
      await tx.stockMove.create({
        data: {
          type: "ADJUSTMENT", warehouseId: m.warehouseId, productId: m.productId, brigadeId: m.brigadeId, ownerBrigadeId: m.ownerBrigadeId, qty: -out,
          refType: "ProductDefect", refId: id, note: "Brak yozuvi bekor qilindi", createdById: who.userId,
        },
      });
    }
    await tx.productDefect.delete({ where: { id } });
    await audit(tx, who.userId, "DELETE", "ProductDefect", id, def);
  });
  return { ok: true };
}

/**
 * Brak summasini tahrirlash (brigada oyligidan ushlanadigan pul). Ruxsat (`tasks` → `pay`) — chaqiruvchida.
 * Yozuv o'chirilmaydi, faqat summa o'zgaradi — eski va yangi qiymat auditda.
 */
export async function setDefectAmount(id: string, amount: number, userId: string): Promise<{ error: string } | { ok: true }> {
  if (!(amount >= 0)) return { error: "Summa manfiy bo'lmaydi" };
  const def = await db.productDefect.findUnique({ where: { id }, select: { id: true, amount: true } });
  if (!def) return { error: "Yozuv topilmadi" };
  await db.$transaction(async (tx) => {
    await tx.productDefect.update({ where: { id }, data: { amount } });
    await audit(tx, userId, "UPDATE", "ProductDefect", id, { amount: def.amount }, { amount });
  });
  return { ok: true };
}
