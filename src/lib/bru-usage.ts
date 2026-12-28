import { isBruName } from "./issue-target";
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
  /** `since` — xomashyo bo'yicha boshlanish payti (BRU sanog'i): undan oldingi beton o'sha xomashyoga sanalmaydi */
  sum: (from?: Date, to?: Date, since?: Map<string, Date>) => { used: Map<string, number>; concrete: { name: string; qty: number; hasRecipe: boolean }[] };
  /** Hisobga kirgan beton qatorlari: marka, «Ortilgan joy»i va shu kunda hisoblanadigan retsept qatorlari (`lib/material-yield.ts`) */
  rows: (from: Date, to: Date) => { productId: string | null; name: string; qty: number; place: string | null; hasRecipe: boolean; recipe: { id: string; per: number }[] }[];
};

/** Oluvchi (StockRecipient) nomi BRU ekanini bildiradimi: «BRU (umumiy)», «BRU — Xusan», «Toxir BRU». */
export { isBruName };

const DAY = 86_400_000;

export async function bruUsage(): Promise<BruUsage> {
  const [entries, products, batches, trips, first] = await Promise.all([
    db.realizationEntry.findMany({ where: { cancelledAt: null, unit: "m3" }, select: { id: true, date: true, qty: true, productId: true, productName: true, ttn: true, loadPlace: true } }),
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
  const rows: { date: Date; productId: string | null; place: string | null; name: string; qty: number; recipe: { id: string; per: number }[] }[] = [];
  for (const p of products) if (guessProductGroup(p.name) === "Beton") for (const i of p.recipes[0]?.items ?? []) if (i.materialId) normed.add(i.materialId);
  for (const e of entries) {
    const p = (e.productId && byId.get(e.productId)) || byName.get(productNameKey(e.productName));
    const name = p?.name ?? e.productName;
    if (guessProductGroup(name) !== "Beton" || batched.has(e.id)) continue; // m³ da sotilgan sheben, qum — beton emas
    const k = ttnKey(e.ttn), at = e.date.getTime();
    if (k && p && tripBy.get(k)?.some((t) => t.products.includes(p.id) && t.at >= at - DAY && t.at < at + 2 * DAY)) continue;
    rows.push({ date: e.date, productId: p?.id ?? null, place: e.loadPlace, name, qty: Number(e.qty), recipe: (p?.recipes[0]?.items ?? []).flatMap((i) => (i.materialId ? [{ id: i.materialId, per: Number(i.qtyPerM3) }] : [])) });
  }
  return {
    normed,
    rows: (from, to) => rows.filter((r) => r.date >= from && r.date < to).map((r) => ({
      productId: r.productId, name: r.name, qty: r.qty, place: r.place, hasRecipe: r.recipe.length > 0, recipe: r.recipe.filter((i) => r.date.getTime() >= (since.get(i.id) ?? Infinity)),
    })),
    sum: (from, to, after) => {
      const used = new Map<string, number>(), concrete = new Map<string, { name: string; qty: number; hasRecipe: boolean }>();
      for (const r of rows) {
        if ((from && r.date < from) || (to && r.date >= to)) continue;
        const c = concrete.get(r.name) ?? { name: r.name, qty: 0, hasRecipe: r.recipe.length > 0 };
        c.qty += r.qty;
        concrete.set(r.name, c);
        for (const i of r.recipe) if (r.date.getTime() >= Math.max(since.get(i.id) ?? Infinity, after?.get(i.id)?.getTime() ?? 0)) used.set(i.id, (used.get(i.id) ?? 0) + r.qty * i.per);
      }
      return { used, concrete: [...concrete.values()].map((c) => ({ ...c, qty: Math.round(c.qty * 1000) / 1000 })).sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true })) };
    },
  };
}

export type BruBalance = {
  usage: BruUsage;
  /** `given` / `used` — oxirgi sanoqdan keyin (sanoq bo'lmasa — boshidan); `now` = sanalgani + given − used */
  of: (materialId: string) => { count: { qty: number; asOf: Date } | null; given: number; used: number; now: number };
  /** Berilgani, sarfi yoki sanog'i bor xomashyolar */
  ids: string[];
};

/** Hamma BRU birga: xomashyo qoldig'i. BRU — `isBru` brigadalar va nomi BRU bo'lgan oluvchilar («BRU (umumiy)»). */
export async function bruBalance(): Promise<BruBalance> {
  const [usage, brigades, recipients, counts] = await Promise.all([
    bruUsage(),
    db.brigade.findMany({ where: { isBru: true }, select: { id: true } }),
    db.stockRecipient.findMany({ select: { id: true, name: true } }),
    db.bruStockCount.findMany({ where: { cancelledAt: null }, orderBy: [{ asOf: "desc" }, { createdAt: "desc" }], select: { materialId: true, asOf: true, qty: true } }),
  ]);
  const count = new Map<string, { qty: number; asOf: Date }>();
  for (const c of counts) if (!count.has(c.materialId)) count.set(c.materialId, { qty: Number(c.qty), asOf: c.asOf });
  const moves = await db.stockMove.findMany({
    where: { materialId: { not: null }, type: { in: ["ISSUE", "BRIGADE_ISSUE", "BRIGADE_RETURN"] }, OR: [{ brigadeId: { in: brigades.map((b) => b.id) } }, { recipientId: { in: recipients.filter((r) => isBruName(r.name)).map((r) => r.id) } }] },
    select: { date: true, materialId: true, qty: true, refType: true, refId: true },
  });
  // Bekor qilingan chiqim / kirim asl sanasida, teskarisi bekor qilingan kunda turadi — orasiga sanoq tushsa qoldiq buzilmasin: ikkalasi ham olinmaydi
  const refs = [...new Set(moves.flatMap((m) => (m.refType === "GoodsReceipt" && m.refId ? [m.refId] : [])))];
  const dead = new Set<string | null>(moves.filter((m) => m.refType === "IssueStorno").map((m) => m.refId));
  for (const r of await db.goodsReceipt.findMany({ where: { id: { in: refs }, cancelledAt: { not: null } }, select: { id: true } })) dead.add(r.id);
  dead.delete(null);
  const given = new Map<string, number>();
  for (const m of moves) {
    const id = m.materialId!, c = count.get(id);
    if (dead.has(m.refId) || (c && m.date < c.asOf)) continue;
    given.set(id, (given.get(id) ?? 0) - Number(m.qty));
  }
  const { used } = usage.sum(undefined, undefined, new Map([...count].map(([id, c]) => [id, c.asOf])));
  return {
    usage, ids: [...new Set([...given.keys(), ...used.keys(), ...count.keys()])],
    of: (id) => {
      const c = count.get(id) ?? null, g = given.get(id) ?? 0, u = used.get(id) ?? 0;
      return { count: c, given: g, used: u, now: (c?.qty ?? 0) + g - u };
    },
  };
}
