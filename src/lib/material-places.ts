import { db } from "./db";
import { brigadeLabel } from "./issue-target";
import { rasxodJournal, type RasxodRow } from "./stock-issue";
import { baseMaterial } from "./sklad-logistika";
import { bruBalance, isBruName } from "./bru-usage";
import { fmtUnitTotals, type UnitRow } from "./unit";
import type { MaterialCategory } from "@/generated/prisma";

/**
 * «Qayerda qancha» — Mexanik bosh sahifasidagi Sheben / Klines / Qum kartasi bosilganda: xomashyo qaysi joyda turibdi.
 * Har oluvchi (BRU, brigada, xodim, transport…) — alohida joy, skladning o'zi ham.
 *
 * Davr tengligi (karta soni shu yerda bo'linadi): boshida skladda + keldi + boshqa kirim = joylarga berildi + sarf / boshqa chiqim + oxirida skladda.
 * «Hozir turibdi»: sklad — StockMove qoldig'i; brigada — qo'lidagi (BrigadeMove: berildi − sarf − qaytdi); BRU — berilgani minus
 * sotilgan betonga retsept bo'yicha ketgani (`lib/bru-usage.ts`); qolganlar — jami berilgani, sarfi hech qayerda yozilmaydi (`tracked: false`).
 * BRU'lar bitta joy (`BRU_KEY`): kirim «BRU (umumiy)» ga yoziladi, beton esa ko'pincha qaysi BRU'dan ekani yozilmay sotiladi.
 * Bekor qilingan kirim va chiqim (asl + teskari harakat) hisobga kirmaydi — sanalari boshqa davrda bo'lsa ham.
 */

/** Hamma BRU birga — `?kim=bru` */
export const BRU_KEY = "bru";

type Bag = Map<string, number>; // materialId → miqdor
export type PlaceQty = { text: string; zero: boolean; negative: boolean; parts: { name: string; text: string }[] };
export type MaterialPlace = {
  key: string; kind: "sklad" | "brigade" | "bru" | "employee" | "recipient" | "vehicle"; name: string;
  /** Davrda berilgani (skladda — davr oxiridagi qoldiq) */
  period: PlaceQty; now: PlaceQty;
  /** Sarfi yoziladimi: yo'q bo'lsa `now` — jami berilgani */
  tracked: boolean; lastAt: Date | null;
  /** Brigada skladdan olganidan ko'p ishlatgani (betonni BRU'dan tayyor oladi) — qoldiq minus emas, 0 */
  over?: PlaceQty;
  /** BRU: berilgani va betonga ketgani (sanoq bo'lsa — undan keyingisi, `counted` — sanalgani), davrda qaysi BRU'ga yozilgani; `noNorm` — retseptda yo'q xomashyo (sarfi noma'lum) */
  bru?: { counted: { text: string; asOf: Date } | null; given: PlaceQty; used: PlaceQty; members: { name: string; text: string }[]; noNorm: string[] };
};
export type MaterialPlaces = {
  label: string; found: boolean;
  opening: PlaceQty; came: PlaceQty; otherIn: PlaceQty; total: PlaceQty; issued: PlaceQty; closing: PlaceQty; nowAll: PlaceQty;
  places: MaterialPlace[];
  /** Joyga emas, sarfga ketgani: zames, hisobdan chiqarish, boshqa */
  used: { key: string; name: string; drill: boolean; qty: PlaceQty }[];
};

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const add = (b: Bag, id: string, q: number) => void b.set(id, (b.get(id) ?? 0) + q);
const sumBags = (bags: Bag[]): Bag => { const out: Bag = new Map(); for (const b of bags) for (const [id, q] of b) add(out, id, q); return out; };
/** kg — tonnada (karta bilan bir xil) */
const unitRow = (unit: string, v: number): UnitRow => (unit === "kg" ? { unit: "t", qty: v / 1000 } : { unit, qty: v });

/** `StockMove` qatori qaysi joyga: oluvchi kaliti (`lib/stock-issue.ts` dagi kalitlar bilan bir xil). */
const placeKey = (m: { type: string; brigadeId: string | null; vehicleId: string | null; employeeId: string | null; recipientId: string | null }): string | null => {
  if (m.type === "BRIGADE_ISSUE" || m.type === "BRIGADE_RETURN") return m.brigadeId ? `b:${m.brigadeId}` : null;
  if (m.type !== "ISSUE") return null;
  return m.vehicleId ? `v:${m.vehicleId}` : m.employeeId ? `e:${m.employeeId}` : m.recipientId ? `r:${m.recipientId}` : null;
};

export async function materialPlaces(tur: string, p: { from: Date; to: Date }): Promise<MaterialPlaces | null> {
  const base = baseMaterial(tur);
  if (!base) return null;
  const materials = (await db.material.findMany({ where: { isActive: true, category: "XOMASHYO" }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } })).filter((m) => base.re.test(m.name));
  const ids = materials.map((m) => m.id);
  const mat = new Map(materials.map((m) => [m.id, m]));
  const qtyOf = (b: Bag): PlaceQty => {
    const rows = [...b].filter(([, q]) => Math.abs(q) > EPS).map(([id, q]) => ({ m: mat.get(id)!, q: r3(q) })).sort((x, y) => x.m.name.localeCompare(y.m.name));
    const units = rows.length ? rows.map((x) => unitRow(x.m.unit, x.q)) : materials.slice(0, 1).map((m) => unitRow(m.unit, 0));
    return {
      text: fmtUnitTotals(units), zero: !rows.length, negative: rows.some((x) => x.q < 0),
      parts: materials.length > 1 ? rows.map((x) => ({ name: x.m.name, text: fmtUnitTotals([unitRow(x.m.unit, x.q)]) })) : [],
    };
  };

  const [moves, hand, deadReceipts, balance] = await Promise.all([
    db.stockMove.findMany({
      where: { materialId: { in: ids } },
      select: { date: true, type: true, warehouseId: true, materialId: true, brigadeId: true, recipientId: true, employeeId: true, vehicleId: true, qty: true, refType: true, refId: true },
    }),
    db.brigadeMove.groupBy({ by: ["brigadeId", "materialId"], where: { materialId: { in: ids } }, _sum: { qty: true } }),
    db.goodsReceipt.findMany({ where: { cancelledAt: { not: null }, items: { some: { materialId: { in: ids } } } }, select: { id: true } }),
    bruBalance(),
  ]);
  const dead = new Set<string | null>([...deadReceipts.map((r) => r.id), ...moves.filter((m) => m.refType === "IssueStorno").map((m) => m.refId)]);
  dead.delete(null);

  type Acc = { period: Bag; now: Bag; lastAt: Date | null };
  const acc = (m: Map<string, Acc>, k: string) => { let a = m.get(k); if (!a) m.set(k, a = { period: new Map(), now: new Map(), lastAt: null }); return a; };
  const wh = new Map<string, Acc>(), to = new Map<string, Acc>(), used = new Map<string, Bag>();
  const opening: Bag = new Map(), came: Bag = new Map(), otherIn: Bag = new Map();
  for (const m of moves) {
    if (m.refId && dead.has(m.refId)) continue;
    const id = m.materialId!, q = Number(m.qty);
    const w = acc(wh, m.warehouseId);
    add(w.now, id, q);
    if (m.date < p.to) add(w.period, id, q);
    if (m.date < p.from) add(opening, id, q);
    const inPeriod = m.date >= p.from && m.date < p.to;
    const key = placeKey(m);
    if (key) {
      const a = acc(to, key);
      add(a.now, id, -q);
      if (q < 0 && (!a.lastAt || m.date > a.lastAt)) a.lastAt = m.date;
      if (inPeriod) add(a.period, id, -q);
      continue;
    }
    if (!inPeriod || m.type === "TRANSFER") continue; // ombordan omborga — jami o'zgarmaydi
    if (m.type === "RECEIPT") { add(came, id, q); continue; }
    if (m.type === "ADJUSTMENT" && q > 0) { add(otherIn, id, q); continue; }
    const u = m.type === "PRODUCTION_CONSUME" ? "prod" : m.type === "WRITE_OFF" ? "writeoff" : "other";
    const bag = used.get(u) ?? new Map<string, number>();
    add(bag, id, -q);
    used.set(u, bag);
  }
  // Brigada: sarfi yoziladi, shuning uchun qo'lidagi haqiqiy qoldiq
  for (const [k, a] of to) if (k.startsWith("b:")) a.now = new Map();
  const over = new Map<string, Bag>();
  for (const h of hand) {
    const k = `b:${h.brigadeId}`, q = Number(h._sum.qty ?? 0);
    if (q >= 0) { add(acc(to, k).now, h.materialId, q); continue; }
    acc(to, k);
    over.set(k, (over.get(k) ?? new Map<string, number>()).set(h.materialId, -q));
  }

  const idsOf = (k: string) => [...to.keys()].filter((x) => x.startsWith(`${k}:`)).map((x) => x.slice(2));
  const [warehouses, names] = await Promise.all([
    db.warehouse.findMany({ where: { id: { in: [...wh.keys()] } }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true } }),
    placeNames({ b: idsOf("b"), e: idsOf("e"), r: idsOf("r"), v: idsOf("v") }),
  ]);
  const places: MaterialPlace[] = [];
  // Hamma BRU — bitta joy: berilganlari yig'iladi, betonga ketgani ayiriladi
  const bruKeys = [...to.keys()].filter((k) => names.get(k)?.kind === "bru");
  let bru: MaterialPlace["bru"];
  const counts = ids.flatMap((id) => { const c = balance.of(id).count; return c ? [[id, c] as const] : []; });
  if (bruKeys.length || counts.length) {
    const all = bruKeys.map((k) => ({ k, a: to.get(k)! }));
    const bag = (f: "given" | "used" | "now"): Bag => new Map(ids.map((id) => [id, balance.of(id)[f]]));
    const given = bag("given");
    const members = all.map(({ k, a }) => ({ name: names.get(k)!.name, q: qtyOf(a.period) })).filter((x) => !x.q.zero).map((x) => ({ name: x.name, text: x.q.text }));
    bru = {
      counted: counts.length ? { text: qtyOf(new Map(counts.map(([id, c]) => [id, c.qty]))).text, asOf: counts.map(([, c]) => c.asOf).sort((x, y) => y.getTime() - x.getTime())[0]! } : null,
      given: qtyOf(given), used: qtyOf(bag("used")), members, noNorm: ids.filter((id) => !balance.usage.normed.has(id) && Math.abs(given.get(id) ?? 0) > EPS).map((id) => mat.get(id)!.name),
    };
    for (const k of bruKeys) to.delete(k);
    to.set(BRU_KEY, {
      period: sumBags(all.map((x) => x.a.period)), now: bag("now"),
      lastAt: all.reduce<Date | null>((m, x) => (x.a.lastAt && (!m || x.a.lastAt > m) ? x.a.lastAt : m), null),
    });
    names.set(BRU_KEY, { name: "BRU", kind: "bru" });
  }
  for (const [key, a] of to) {
    const n = names.get(key);
    const period = qtyOf(a.period), now = qtyOf(a.now);
    const more = over.has(key) ? qtyOf(over.get(key)!) : null;
    if (!n || (period.zero && now.zero && (!more || more.zero))) continue;
    places.push({ key, kind: n.kind, name: n.name, period, now, tracked: n.kind === "brigade" || n.kind === "bru", lastAt: a.lastAt, ...(more && !more.zero ? { over: more } : {}), ...(key === BRU_KEY ? { bru } : {}) });
  }
  const size = (k: string, f: "period" | "now") => [...to.get(k)![f]].reduce((s, [id, q]) => s + Number(unitRow(mat.get(id)!.unit, q).qty), 0);
  places.sort((a, b) => size(b.key, "period") - size(a.key, "period") || size(b.key, "now") - size(a.key, "now") || a.name.localeCompare(b.name));
  const sklad = warehouses.map((w): MaterialPlace => {
    const a = wh.get(w.id)!;
    return { key: `w:${w.id}`, kind: "sklad", name: w.name, period: qtyOf(a.period), now: qtyOf(a.now), tracked: true, lastAt: null };
  }).filter((x, i) => i === 0 || !x.period.zero || !x.now.zero);

  const USED: Record<string, string> = { prod: "Ishlab chiqarish (zames)", writeoff: "Hisobdan chiqarish", other: "Boshqa chiqim (inventarizatsiya, sotuv)" };
  return {
    label: base.label, found: ids.length > 0,
    opening: qtyOf(opening), came: qtyOf(came), otherIn: qtyOf(otherIn), total: qtyOf(sumBags([opening, came, otherIn])),
    issued: qtyOf(sumBags([...to.values()].map((a) => a.period))), closing: qtyOf(sumBags([...wh.values()].map((a) => a.period))),
    nowAll: qtyOf(sumBags([...wh.values(), ...to.values()].map((a) => a.now))),
    places: [...sklad, ...places],
    used: ["prod", "writeoff", "other"].filter((k) => used.has(k)).map((k) => ({ key: k, name: USED[k]!, drill: k !== "other", qty: qtyOf(used.get(k)!) })).filter((x) => !x.qty.zero),
  };
}

type PlaceName = { name: string; kind: Exclude<MaterialPlace["kind"], "sklad"> };
async function placeNames(ids: { b: string[]; e: string[]; r: string[]; v: string[] }): Promise<Map<string, PlaceName>> {
  const [brigades, employees, recipients, vehicles] = await Promise.all([
    db.brigade.findMany({ where: { id: { in: ids.b } }, select: { id: true, name: true, isBru: true, leader: { select: { fullName: true } } } }),
    db.employee.findMany({ where: { id: { in: ids.e } }, select: { id: true, fullName: true } }),
    db.stockRecipient.findMany({ where: { id: { in: ids.r } }, select: { id: true, name: true } }),
    db.vehicle.findMany({ where: { id: { in: ids.v } }, select: { id: true, plate: true } }),
  ]);
  return new Map<string, PlaceName>([
    ...brigades.map((b) => [`b:${b.id}`, { name: brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }), kind: b.isBru ? "bru" : "brigade" }] as const),
    ...employees.map((e) => [`e:${e.id}`, { name: e.fullName, kind: "employee" }] as const),
    ...recipients.map((r) => [`r:${r.id}`, { name: r.name, kind: isBruName(r.name) ? "bru" : "recipient" }] as const),
    ...vehicles.map((v) => [`v:${v.id}`, { name: v.plate, kind: "vehicle" }] as const),
  ]);
}

export type PlaceDetail = {
  name: string; tracked: boolean; /** zames / hisobdan chiqarish — joy emas, «hozir turibdi» yo'q */ isPlace: boolean;
  /** `given`, `usedPeriod`, `usedAll`, `counted` — faqat BRU'da (`given`/`usedAll` — sanoqdan keyin, sanoq bo'lmasa boshidan): betonga ketgani (null — retseptda yo'q, sarfi noma'lum) */
  materials: { id: string; name: string; period: string; now: string; negative: boolean; given?: string; usedPeriod?: string | null; usedAll?: string | null; counted?: { text: string; asOf: Date } | null }[];
  rows: RasxodRow[];
  /** BRU: davrda sotilgan beton markalar bo'yicha */
  concrete?: { name: string; qty: number; hasRecipe: boolean }[];
};

/** Bitta joy: unga berilgan hamma narsa (`categories` — rol ko'radigan kategoriyalar) va davrdagi chiqimlar. Summa yo'q. */
export async function placeDetail(key: string, p: { from: Date; to: Date }, categories: MaterialCategory[]): Promise<PlaceDetail | null> {
  if (key === BRU_KEY) return bruDetail(p, categories);
  const m = /^([berv]):(.+)$/.exec(key);
  const isPlace = !!m;
  let name = key === "prod" ? "Ishlab chiqarish (zames)" : key === "writeoff" ? "Hisobdan chiqarish" : null, tracked = false;
  if (m) {
    const n = (await placeNames({ b: [], e: [], r: [], v: [], [m[1]!]: [m[2]!] })).get(key);
    if (!n) return null;
    name = n.name; tracked = n.kind === "brigade";
  }
  if (!name) return null;
  const id = m?.[2] ?? "";
  const sums = !m ? [] : m[1] === "b"
    ? (await db.brigadeMove.groupBy({ by: ["materialId"], where: { brigadeId: id }, _sum: { qty: true } })).map((s) => [s.materialId, Number(s._sum.qty ?? 0)] as const)
    : (await db.stockMove.groupBy({ by: ["materialId"], where: { type: "ISSUE", materialId: { not: null }, ...(m[1] === "v" ? { vehicleId: id } : m[1] === "e" ? { employeeId: id } : { recipientId: id }) }, _sum: { qty: true } }))
      .map((s) => [s.materialId!, -Number(s._sum.qty ?? 0)] as const);
  const all = await rasxodJournal({ from: p.from, to: p.to, to_: key });
  const now: Bag = new Map(sums), period: Bag = new Map();
  for (const r of all) add(period, r.materialId, r.qty);
  const mats = await db.material.findMany({ where: { id: { in: [...new Set([...now.keys(), ...period.keys()])] }, category: { in: categories } }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } });
  const seen = new Set(mats.map((x) => x.id));
  const text = (unit: string, v: number) => fmtUnitTotals([unitRow(unit, r3(v))]);
  return {
    name, tracked, isPlace,
    materials: mats.map((x) => ({ x, a: period.get(x.id) ?? 0, b: now.get(x.id) ?? 0 })).filter((r) => Math.abs(r.a) > EPS || Math.abs(r.b) > EPS)
      .map(({ x, a, b }) => ({ id: x.id, name: x.name, period: text(x.unit, a), now: text(x.unit, b), negative: b < -EPS })),
    rows: all.filter((r) => seen.has(r.materialId)).reverse(),
  };
}

/** Hamma BRU birga: sanalgan / berildi / betonga ketdi / qoldi va davrda sotilgan beton. */
async function bruDetail(p: { from: Date; to: Date }, categories: MaterialCategory[]): Promise<PlaceDetail> {
  const [brigades, recipients, balance] = await Promise.all([
    db.brigade.findMany({ where: { isBru: true }, select: { id: true } }),
    db.stockRecipient.findMany({ select: { id: true, name: true } }),
    bruBalance(),
  ]);
  // Jurnal faqat davrda chiqimi borlariga so'raladi
  const active = await db.stockMove.groupBy({
    by: ["brigadeId", "recipientId"], _count: true,
    where: { date: { gte: p.from, lt: p.to }, materialId: { not: null }, type: { in: ["ISSUE", "BRIGADE_ISSUE", "BRIGADE_RETURN"] }, OR: [{ brigadeId: { in: brigades.map((x) => x.id) } }, { recipientId: { in: recipients.filter((x) => isBruName(x.name)).map((x) => x.id) } }] },
  });
  const keys = [...new Set(active.map((x) => (x.brigadeId ? `b:${x.brigadeId}` : `r:${x.recipientId}`)))];
  const rows = (await Promise.all(keys.map((k) => rasxodJournal({ from: p.from, to: p.to, to_: k })))).flat();
  const period: Bag = new Map();
  for (const x of rows) add(period, x.materialId, x.qty);
  const inPeriod = balance.usage.sum(p.from, p.to);
  const mats = await db.material.findMany({ where: { id: { in: [...new Set([...balance.ids, ...period.keys()])] }, category: { in: categories } }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } });
  const seen = new Set(mats.map((x) => x.id));
  return {
    name: "BRU", tracked: true, isPlace: true,
    materials: mats.map((x) => {
      const text = (v: number) => fmtUnitTotals([unitRow(x.unit, r3(v))]);
      const b = balance.of(x.id), norm = balance.usage.normed.has(x.id);
      return {
        id: x.id, name: x.name, period: text(period.get(x.id) ?? 0), given: text(b.given), usedPeriod: norm ? text(inPeriod.used.get(x.id) ?? 0) : null, usedAll: norm ? text(b.used) : null,
        counted: b.count ? { text: text(b.count.qty), asOf: b.count.asOf } : null, now: text(b.now), negative: b.now < -EPS,
      };
    }),
    rows: rows.filter((x) => seen.has(x.materialId)).sort((x, y) => y.date.getTime() - x.date.getTime()),
    concrete: inPeriod.concrete,
  };
}
