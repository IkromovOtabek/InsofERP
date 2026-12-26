import { db } from "./db";
import { guessProductGroup, productNameKey } from "./product-name";
import { ttnKey } from "./ttn-key";

/**
 * BRU'da betonga ketgan xomashyo — faqat ko'rsatish uchun hisob (skladga, tannarxga yozilmaydi): sotilgan beton m³ × faol retsept.
 * Beton — Realizatsiya reestri (TTN ham shu yerga tushadi), «Ortilgan joy»idan qat'i nazar: zavodning hamma betoni BRU'da quyiladi.
 *
 * Ikki marta ayirilmasin: zamesi bor beton xomashyoni skladning o'zidan yechgan, BRU'dan olinmaydi —
 *  · qatorning avto zamesi (izohida `[rz:<id>]`, `lib/realization-stock.ts`);
 *  · shu TTN bilan ±1 kunda yuklangan reys (reys yuklanganda zames yoziladi, `lib/trips.ts`). Reyslarning o'zi ham shu sababli sanalmaydi.
 * Xomashyo skladda birinchi marta ko'ringan kundan oldingi beton o'sha xomashyoga hisoblanmaydi (kirimi yozilmagan).
 * Dona mahsulot (plita, blok) uchun BRU'dan olingan beton bu yerda yo'q — u hech qayerda qayd qilinmaydi.
 */
export type BruUsage = {
  /** Retseptda bor xomashyolar — sarfi hisoblanadi; qolganlarida (retseptda yo'q) faqat berilgani ma'lum */
  normed: Set<string>;
  sum: (from?: Date, to?: Date) => { used: Map<string, number>; concrete: { name: string; qty: number; hasRecipe: boolean }[] };
};

/** Oluvchi (StockRecipient) nomi BRU ekanini bildiradimi: «BRU (umumiy)», «BRU — Xusan», «Toxir BRU». */
export const isBruName = (name: string) => /(^|[^\p{L}])(bru|rbu|бру|рбу)([^\p{L}]|$)/iu.test(name);

const DAY = 86_400_000;

export async function bruUsage(): Promise<BruUsage> {
  const [entries, products, batches, trips, first] = await Promise.all([
    db.realizationEntry.findMany({ where: { cancelledAt: null, unit: "m3" }, select: { id: true, date: true, qty: true, productId: true, productName: true, ttn: true } }),
    db.product.findMany({ where: { unit: "m3" }, select: { id: true, name: true, recipes: { where: { isActive: true }, orderBy: { version: "desc" }, take: 1, select: { items: { select: { materialId: true, qtyPerM3: true } } } } } }),
    db.productionBatch.findMany({ where: { cancelledAt: null, note: { contains: "[rz:" } }, select: { note: true } }),
    db.trip.findMany({ where: { status: { notIn: ["PLANNED", "CANCELLED"] }, loadedAt: { not: null } }, select: { ttn: true, deliveryNoteNo: true, loadedAt: true, order: { select: { items: { select: { productId: true } } } } } }),
    db.stockMove.groupBy({ by: ["materialId"], where: { materialId: { not: null } }, _min: { date: true } }),
  ]);
  const since = new Map(first.map((x) => [x.materialId!, x._min.date ? new Date(x._min.date).setHours(0, 0, 0, 0) : 0]));
  const byId = new Map(products.map((p) => [p.id, p]));
  const byName = new Map(products.map((p) => [productNameKey(p.name), p]));
  const batched = new Set(batches.flatMap((b) => [...(b.note ?? "").matchAll(/\[rz:([^\]]+)\]/g)].map((m) => m[1]!)));
  const tripBy = new Map<string, { at: number; products: string[] }[]>();
  for (const t of trips) for (const k of new Set([ttnKey(t.ttn), ttnKey(t.deliveryNoteNo)])) {
    if (k) tripBy.set(k, [...(tripBy.get(k) ?? []), { at: t.loadedAt!.getTime(), products: t.order.items.map((i) => i.productId) }]);
  }

  const normed = new Set<string>();
  const rows: { date: Date; name: string; qty: number; recipe: { id: string; per: number }[] }[] = [];
  for (const p of products) if (guessProductGroup(p.name) === "Beton") for (const i of p.recipes[0]?.items ?? []) if (i.materialId) normed.add(i.materialId);
  for (const e of entries) {
    const p = (e.productId && byId.get(e.productId)) || byName.get(productNameKey(e.productName));
    const name = p?.name ?? e.productName;
    if (guessProductGroup(name) !== "Beton" || batched.has(e.id)) continue; // m³ da sotilgan sheben, qum — beton emas
    const k = ttnKey(e.ttn), at = e.date.getTime();
    if (k && p && tripBy.get(k)?.some((t) => t.products.includes(p.id) && t.at >= at - DAY && t.at < at + 2 * DAY)) continue;
    rows.push({ date: e.date, name, qty: Number(e.qty), recipe: (p?.recipes[0]?.items ?? []).flatMap((i) => (i.materialId ? [{ id: i.materialId, per: Number(i.qtyPerM3) }] : [])) });
  }
  return {
    normed,
    sum: (from, to) => {
      const used = new Map<string, number>(), concrete = new Map<string, { name: string; qty: number; hasRecipe: boolean }>();
      for (const r of rows) {
        if ((from && r.date < from) || (to && r.date >= to)) continue;
        const c = concrete.get(r.name) ?? { name: r.name, qty: 0, hasRecipe: r.recipe.length > 0 };
        c.qty += r.qty;
        concrete.set(r.name, c);
        for (const i of r.recipe) if (r.date.getTime() >= (since.get(i.id) ?? Infinity)) used.set(i.id, (used.get(i.id) ?? 0) + r.qty * i.per);
      }
      return { used, concrete: [...concrete.values()].map((c) => ({ ...c, qty: Math.round(c.qty * 1000) / 1000 })).sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true })) };
    },
  };
}
