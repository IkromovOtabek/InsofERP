import { db } from "@/lib/db";
import { tripCoveredQty } from "@/lib/trips";
import { productNameKey } from "@/lib/product-name";
import { ttnKey } from "@/lib/ttn-key";
import { nameKey } from "@/lib/hr/name-key";

/**
 * BRU (Brigade.isBru) lar bo'yicha sotilgan beton m³ — Tahlil → Ombor → Tayyor mahsulot → «Betonlar» (BRU × kun).
 * Ish haqi → Tabel'ga tushmaydi (BRU varag'i qo'lda).
 *
 * Manbalar:
 *  · Logistika → Realizatsiyaning qo'lda/Excel/TTN qatorlari (`RealizationEntry`, m³) — «Ortilgan joy» bo'yicha: faol BRU nomi,
 *    BRU ning «Boshqa nomlari» (Brigadalar → tahrir, `aliases`), oxirida nofaol BRU nomi (eski tashqi zavod kartalari —
 *    faol BRU ga boshqa nom bo'lib ulangan bo'lsa, o'sha faol BRU ga tushadi);
 *  · reyslar (zayavkada BRU tanlangan, `Trip.bruId`): yetkazilgan yoki TTN yozilgan; miqdor — yetkazilgan bo'lsa mijoz qabul qilgani,
 *    aks holda ortilgani; kuni — yetkazilgan → yuklangan → rejadagi → ochilgan. Bekor qilingani — yo'q.
 *  · Bir jo'natma reys va qo'lda qator bo'lib ikki yozilgan bo'lsa (TTN, ±1 kun, miqdor teng) — qo'lda qator qoladi (reestrdagidek).
 */
export type BruSalesRow = { productId: string; name: string; byDay: Map<number, number> };
export type BruSales = { id: string; name: string; isActive: boolean; rows: BruSalesRow[] };

const tripDay = (t: { status: string; deliveredAt: Date | null; loadedAt: Date | null; plannedAt: Date | null; createdAt: Date }) =>
  t.status === "DELIVERED" ? t.deliveredAt : (t.loadedAt ?? t.plannedAt ?? t.createdAt);
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** «Ortilgan joy» matni → BRU id (faol nom > boshqa nom > nofaol nom). */
export function bruResolver(brus: { id: string; name: string; aliases: string[]; isActive: boolean }[]): (place: string | null | undefined) => string | undefined {
  const m = new Map<string, string>();
  for (const b of brus) if (!b.isActive) m.set(nameKey(b.name), b.id);
  for (const b of brus) for (const a of b.aliases) m.set(nameKey(a), b.id);
  for (const b of brus) if (b.isActive) m.set(nameKey(b.name), b.id);
  return (place) => (place ? m.get(nameKey(place)) : undefined);
}

/** `month` — "YYYY-MM"; kunlar mahalliy sana bo'yicha (1..31). */
export async function bruSalesMonth(month: string): Promise<BruSales[]> {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const range = { gte: new Date(y, m - 1, 1), lt: new Date(y, m, 1) };
  const brus = await db.brigade.findMany({ where: { isBru: true }, orderBy: { name: "asc" }, select: { id: true, name: true, aliases: true, isActive: true } });
  if (!brus.length) return [];
  const out = new Map<string, Map<string, BruSalesRow>>();
  const add = (bruId: string, p: { id: string; name: string }, date: Date, q: number) => {
    if (!(q > 0)) return;
    const rows = out.get(bruId) ?? new Map<string, BruSalesRow>();
    const r = rows.get(p.id) ?? { productId: p.id, name: p.name, byDay: new Map<number, number>() };
    const day = date.getDate();
    r.byDay.set(day, Math.round(((r.byDay.get(day) ?? 0) + q) * 1000) / 1000);
    rows.set(p.id, r); out.set(bruId, rows);
  };
  const resolve = bruResolver(brus);
  const [entries, m3Products] = await Promise.all([
    db.realizationEntry.findMany({ where: { cancelledAt: null, unit: "m3", date: range }, select: { date: true, qty: true, loadPlace: true, ttn: true, productName: true, productId: true } }),
    db.product.findMany({ where: { unit: "m3" }, select: { id: true, name: true } }),
  ]);
  const prodById = new Map(m3Products.map((p) => [p.id, p]));
  const prodByName = new Map(m3Products.map((p) => [productNameKey(p.name), p]));
  const typed: { bru: string; ttn: string; day: number; qty: number }[] = [];
  for (const e of entries) {
    const bru = resolve(e.loadPlace);
    if (!bru) continue;
    // Katalogda yo'q nom — o'z nomi bilan alohida qator
    const p = (e.productId && prodById.get(e.productId)) || prodByName.get(productNameKey(e.productName)) || { id: `n:${productNameKey(e.productName)}`, name: e.productName };
    add(bru, p, e.date, Number(e.qty));
    const k = ttnKey(e.ttn);
    if (k) typed.push({ bru, ttn: k, day: dayStart(e.date), qty: Number(e.qty) });
  }
  const ttnSet = { AND: [{ ttn: { not: null } }, { ttn: { not: "" } }] };
  const trips = await db.trip.findMany({
    where: {
      bruId: { in: brus.map((b) => b.id) },
      OR: [
        { status: "DELIVERED", deliveredAt: range },
        { status: { in: ["PLANNED", "LOADED", "ON_ROAD"] }, ...ttnSet, OR: [
          { loadedAt: range },
          { loadedAt: null, plannedAt: range },
          { loadedAt: null, plannedAt: null, createdAt: range },
        ] },
      ],
    },
    select: { bruId: true, deliveredAt: true, loadedAt: true, plannedAt: true, createdAt: true, status: true, qtyM3: true, acceptedQty: true, returnedQty: true, ttn: true, deliveryNoteNo: true,
      product: { select: { id: true, name: true, unit: true } },
      order: { select: { items: { where: { product: { unit: "m3" } }, select: { bruId: true, product: { select: { id: true, name: true } } } } } } },
  });
  for (const t of trips) {
    const p = t.product?.unit === "m3" ? t.product : (t.order.items.find((i) => i.bruId === t.bruId) ?? t.order.items[0])?.product;
    const at = tripDay(t);
    if (!p || !at) continue;
    const q = tripCoveredQty(t), ks = [ttnKey(t.ttn), ttnKey(t.deliveryNoteNo)].filter(Boolean), d = dayStart(at);
    if (typed.some((x) => x.bru === t.bruId && ks.includes(x.ttn) && Math.abs(x.day - d) <= 86_400_000 && Math.abs(x.qty - q) < 0.0005)) continue;
    add(t.bruId!, p, at, q);
  }
  // Faol BRU — doim ko'rinadi; nofaol — faqat shu oyda sotuvi bo'lsa
  return brus.filter((b) => b.isActive || out.has(b.id)).map((b) => ({
    id: b.id, name: b.name, isActive: b.isActive,
    rows: [...(out.get(b.id)?.values() ?? [])].sort((a, c) => a.name.localeCompare(c.name, "ru", { numeric: true })),
  }));
}
