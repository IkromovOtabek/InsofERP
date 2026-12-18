import { db } from "@/lib/db";
import { tripCoveredQty } from "@/lib/trips";
import { guessProductGroup, productNameKey } from "@/lib/product-name";
import type { Prisma } from "@/generated/prisma";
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
type Share = { brigadeId: string; qty: number; throughDay: number; loadPlace: string };
const COMMON = "source:common";
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Kun × marka hajmini qolgan ulushlarga mutanosib bo'lamiz. Yaxlitlash qoldig'i
 * eng katta kasrga beriladi. Har bir katak ham, har bir BRU jami ham aniq saqlanadi.
 * Bu faqat hisobot hisob-kitobi, alohida TTN uchun BRU belgilanmaydi. */
function distribute(cells: { row: BruSalesRow; day: number; qty: number }[], shares: Share[],
  add: (id: string, product: { id: string; name: string }, day: number, qty: number) => void) {
  const quantities = [...shares, ...cells].map((x) => Math.round(x.qty * 1000));
  const unit = quantities.every((n) => n % 100 === 0) ? 100 : quantities.every((n) => n % 10 === 0) ? 10 : 1;
  const units = (qty: number) => Math.round(qty * 1000) / unit;
  const left = shares.map((s) => ({ id: s.brigadeId, qty: units(s.qty) }));
  let remaining = left.reduce((sum, s) => sum + s.qty, 0);
  // Baza qatorlarining kelish tartibiga bog'liq bo'lmasin. Katta hajmlarni oxirida bo'lamiz.
  cells.sort((a, b) => a.qty - b.qty || a.day - b.day || a.row.productId.localeCompare(b.row.productId));
  for (const { row, day, qty } of cells) {
    const count = units(qty);
    const parts = left.map((s) => {
      const exact = count * s.qty / remaining;
      return { s, value: Math.floor(exact), fraction: exact % 1 };
    }).sort((a, b) => b.fraction - a.fraction);
    const extra = count - parts.reduce((sum, p) => sum + p.value, 0);
    for (const [i, { s, value }] of parts.entries()) {
      const allocated = value + (i < extra ? 1 : 0);
      s.qty -= allocated;
      if (allocated) add(s.id, { id: row.productId, name: row.name }, day, allocated * unit / 1000);
    }
    remaining -= count;
    row.byDay.delete(day);
  }
}

/** Jamlanma va kunlik jadval ayni qatorlardan hisoblanadi. */
function bruPeriodSummary(brus: BruSales[], shares: Share[], allocation: {
  throughDay: number; loadPlace: string; valid: boolean; expected: number; actual: number;
}) {
  const { throughDay, valid } = allocation;
  const split = (rows: BruSalesRow[]) => {
    let period = 0, next = 0, later = 0;
    for (const row of rows) for (const [day, qty] of row.byDay) {
      if (day <= throughDay) period += qty;
      else if (day === throughDay + 1) next += qty;
      else later += qty;
    }
    return { period: round(period), next: round(next), later: round(later) };
  };
  const byBru = new Map(shares.map((s) => [s.brigadeId, s.qty]));
  const rows = brus.map((b) => ({
    id: b.id, name: b.name, ...split(b.rows), share: valid ? byBru.get(b.id) ?? 0 : 0,
  }));
  return { ...allocation, rows, total: split(brus.flatMap((b) => b.rows)) };
}

export type BruSalesReport = {
  detail: BruSales[];
  summary: ReturnType<typeof bruPeriodSummary> | null;
};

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
export async function bruSalesMonth(month: string, client: Prisma.TransactionClient = db): Promise<BruSalesReport> {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const range = { gte: new Date(y, m - 1, 1), lt: new Date(y, m, 1) };
  const [brus, allocations] = await Promise.all([
    client.brigade.findMany({ where: { isBru: true }, orderBy: { name: "asc" }, select: { id: true, name: true, aliases: true, isActive: true } }),
    client.bruSalesShare.findMany({ where: { month }, orderBy: { brigadeId: "asc" } }),
  ]);
  if (!brus.length) return { detail: [], summary: null };
  const shares = allocations.map((s) => ({ ...s, qty: Number(s.qty) }));
  const sharedPlace = shares.length ? nameKey(shares[0].loadPlace) : "";
  const out = new Map<string, Map<string, BruSalesRow>>();
  const add = (bruId: string, p: { id: string; name: string }, day: number, q: number) => {
    if (!(q > 0)) return;
    const rows = out.get(bruId) ?? new Map<string, BruSalesRow>();
    const r = rows.get(p.id) ?? { productId: p.id, name: p.name, byDay: new Map<number, number>() };
    r.byDay.set(day, round((r.byDay.get(day) ?? 0) + q));
    rows.set(p.id, r); out.set(bruId, rows);
  };
  const resolve = bruResolver(brus);
  const [entries, m3Products] = await Promise.all([
    client.realizationEntry.findMany({ where: { cancelledAt: null, unit: "m3", date: range }, select: { date: true, qty: true, loadPlace: true, ttn: true, productName: true, productId: true } }),
    client.product.findMany({ where: { unit: "m3" }, select: { id: true, name: true } }),
  ]);
  const prodById = new Map(m3Products.map((p) => [p.id, p]));
  const prodByName = new Map(m3Products.map((p) => [productNameKey(p.name), p]));
  const typed: { bru: string; ttn: string; day: number; qty: number }[] = [];
  for (const e of entries) {
    const bru = resolve(e.loadPlace) ?? (sharedPlace && nameKey(e.loadPlace ?? "") === sharedPlace &&
      guessProductGroup(e.productName) === "Beton" ? COMMON : undefined);
    if (!bru) continue;
    // Katalogda yo'q nom — o'z nomi bilan alohida qator
    const p = (e.productId && prodById.get(e.productId)) || prodByName.get(productNameKey(e.productName)) || { id: `n:${productNameKey(e.productName)}`, name: e.productName };
    add(bru, p, e.date.getDate(), Number(e.qty));
    const k = ttnKey(e.ttn);
    if (k) typed.push({ bru, ttn: k, day: dayStart(e.date), qty: Number(e.qty) });
  }
  const ttnSet = { AND: [{ ttn: { not: null } }, { ttn: { not: "" } }] };
  const trips = await client.trip.findMany({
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
    if (typed.some((x) => (x.bru === t.bruId || x.bru === COMMON) && ks.includes(x.ttn) && Math.abs(x.day - d) <= 86_400_000 && Math.abs(x.qty - q) < 0.0005)) continue;
    add(t.bruId!, p, at.getDate(), q);
  }
  const common = [...(out.get(COMMON)?.values() ?? [])];
  let allocation = null;
  if (shares.length) {
    const { throughDay, loadPlace } = shares[0];
    const cells = common.flatMap((row) => [...row.byDay]
      .filter(([day]) => day <= throughDay).map(([day, qty]) => ({ row, day, qty })));
    const actual = round(cells.reduce((n, c) => n + c.qty, 0));
    const expected = round(shares.reduce((n, s) => n + s.qty, 0));
    const valid = throughDay >= 1 && throughDay <= new Date(y, m, 0).getDate() && !!sharedPlace &&
      shares.length === new Set(shares.map((s) => s.brigadeId)).size &&
      shares.every((s) => s.throughDay === throughDay && s.qty > 0 && s.loadPlace === loadPlace &&
        brus.some((b) => b.id === s.brigadeId)) && expected === actual;
    if (valid) distribute(cells, shares, add);
    allocation = { throughDay, loadPlace, valid, expected, actual };
  }
  // Faol BRU — doim ko'rinadi; nofaol — faqat shu oyda sotuvi bo'lsa
  const detail = brus.filter((b) => b.isActive || out.has(b.id) || shares.some((s) => s.brigadeId === b.id)).map((b) => ({
    id: b.id, name: b.name, isActive: b.isActive,
    rows: [...(out.get(b.id)?.values() ?? [])].sort((a, c) => a.name.localeCompare(c.name, "ru", { numeric: true })),
  }));
  // Tasdiqlanmagan yoki davrdan keyingi hajmni yo'qotmaymiz.
  const unassigned = common.filter((row) => row.byDay.size);
  if (unassigned.length) detail.push({ id: COMMON, name: "Taqsimlanmagan", isActive: true, rows: unassigned });
  const summary = allocation ? bruPeriodSummary(detail, shares, allocation) : null;
  return { detail, summary };
}
