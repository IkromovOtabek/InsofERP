import { db } from "@/lib/db";
import type { FuelType, StockMoveType } from "@/generated/prisma";
import { DISPATCH_WH_NAME, fuelOf, isAutoStock } from "@/lib/dispatcher-stock";
import { cashDayHref, sortDrill, type Drill, type DrillItem } from "@/lib/drill";
import { driverLedger, fuelBalanceAt, fuelNormOf, type LedgerCost } from "@/lib/driver-ledger";
import { fuelUnit, PAY_SINCE } from "@/lib/driver-trip-pay";
import { fmtNum, noSerial } from "@/lib/format";
import { EXPENSE_KIND, FUEL_TYPE, NO_COST_CAT, ROAD_COST } from "@/lib/logistics";
import { guessLogiCategory } from "@/lib/logistics-finance";
import { lineTotal } from "@/lib/receipt-vat";
import { issuePrices } from "@/lib/stock-price";
import { unitShort } from "@/lib/unit";

/**
 * Logistika moliya → «Xarajat nimaga ketdi» (foydalanuvchi qarori, 2026-12-23).
 *
 * Xarajat — kassadan chiqqan pul (Hisob varag'i bilan bitta hisob, `driverLedger().costs`). Skladdan berilgan yoqilg'i va
 * zapchast xarajatga QO'SHILMAYDI: u o'sha pulga olingan mol. Bu yerda pul nimaga aylangani ko'rinadi — nimaga to'landi,
 * qancha olindi, kimga berildi, kim qancha ishlatdi, kimda va skladda qancha turibdi.
 *
 * Yoqilg'i tengligi — litrda ham, so'mda ham (hamma miqdor kirim narxida, ya'ni to'langan pul):
 *   davr boshida (skladda + qo'lda) + olindi = ishlatildi + qo'lda + skladda.
 *
 *  · Kim oldi — sklad chiqimidan (Sklad → Chiqim, dispetcher ombori). Haydovchiga berilgani shu kuni haydagan mashinasiga,
 *    «Mashina 996 — HOWO» kabi oluvchi raqami bo'yicha o'sha mashinaga yoziladi. Sklad kimligini yozib berishni boshlagan
 *    kungacha (undan oldin hammasi «shafyorlar», «Zavod umumiy» nomida) va skladda yuritilmaydigan yoqilg'ida (metan) —
 *    varaqdagi zapravkadan;
 *  · Kim ishlatdi — varaqdagi norma (km va soat). Normasi yo'q texnika va boshqa oluvchi olganini ishlatgan deb olinadi;
 *  · Qo'lida — davr boshidagi + olgani − ishlatgani. Hisob varag'idagi qoldiqdan farqi — skladdan berilgan, lekin varaqqa
 *    zapravka qilib yozilmagan (yoki ortiq yozilgan) qismi, `unwritten`.
 */

// ───────────────────────── Nimaga ─────────────────────────

export type PurposeKey = "yoqilgi" | "moy" | "qism" | "balon" | "yol" | "yollanma" | "yozilmagan";
export const PURPOSE_LABEL: Record<PurposeKey, string> = {
  yoqilgi: "Yoqilg'i", moy: "Moy", qism: "Ehtiyot qism va ta'mir", balon: "Balon, vulkanizator", yol: "Yo'l kira, shtraf, sug'urta", yollanma: "Yollanma texnika", yozilmagan: NO_COST_CAT,
};
const BY_KIND: Record<string, PurposeKey> = {
  [EXPENSE_KIND.PARTS]: "qism", [EXPENSE_KIND.REPAIR]: "qism", [EXPENSE_KIND.ROAD]: "yol", [EXPENSE_KIND.PARKING]: "yol", [EXPENSE_KIND.FINE]: "yol",
  [EXPENSE_KIND.WASH]: "yol", [ROAD_COST]: "yol",
};
const BY_LOGI: Record<string, PurposeKey> = { "Ta'mir": "qism", "Ehtiyot qism": "qism", Vulkanizator: "balon", "Yo'l kira, shtraf": "yol", "Yollanma texnika": "yollanma" };
const OIL = /(^|[^a-z])(moy|moyi|moylar|antifriz|tosol|litol|solidol)(?![a-z])|масло|антифриз|(^|[^а-яё])мой(?![а-яё])/i;
/** Umumiy toifa — nimaga ketgani faqat izohdan bilinadi. */
const VAGUE = /^(transport|logistika xarajatlari|boshqa.*|toifasi yozilmagan)$/i;

/** Xarajat yozuvi nimaga ketgan. Aniq toifa — kassada qanday tanlangan bo'lsa shunday; umumiysida izoh va «kimga» dan. */
export function purposeOf(c: Pick<LedgerCost, "fuel" | "cat" | "note" | "who">): PurposeKey {
  if (c.fuel) return "yoqilgi";
  if (BY_KIND[c.cat]) return BY_KIND[c.cat]!;
  const text = VAGUE.test(c.cat.trim()) ? [c.cat, c.note, c.who].filter(Boolean).join(" ") : c.cat;
  if (OIL.test(text)) return "moy";
  return BY_LOGI[guessLogiCategory({ type: "EXPENSE", category: c.cat, subCategory: text, note: null, counterparty: null })] ?? "yozilmagan";
}

/** Toifasi nimaligini aytmaydigan yo'nalishlar: izohi ham bo'lmasa pul nimaga ketgani noma'lum. */
const NEEDS_NOTE: PurposeKey[] = ["qism", "yol", "yozilmagan"];
const noNote = (c: LedgerCost) => !c.note?.trim() && !c.who?.trim();

export type Purpose = { key: PurposeKey; label: string; sum: number; costs: LedgerCost[]; /** nimaga ketgani yozilmagan */ blank: { n: number; sum: number } };

/** Xarajat yo'nalishlari — kattasi tepada, toifasi yozilmagani oxirida; yig'indisi = Xarajat (`logiBalance().xarajat`). */
export function spendPurposes(costs: LedgerCost[]): Purpose[] {
  const by = new Map<PurposeKey, LedgerCost[]>();
  for (const c of costs) { const k = purposeOf(c); by.set(k, [...(by.get(k) ?? []), c]); }
  return [...by].map(([key, list]) => {
    const blank = NEEDS_NOTE.includes(key) ? list.filter((c) => c.cost > 0 && noNote(c)) : [];
    return { key, label: PURPOSE_LABEL[key], sum: r2(list.reduce((a, c) => a + c.cost, 0)), costs: list, blank: { n: blank.length, sum: r2(blank.reduce((a, c) => a + c.cost, 0)) } };
  }).filter((p) => Math.abs(p.sum) >= 0.01 || p.costs.length > 0)
    .sort((a, b) => Number(a.key === "yozilmagan") - Number(b.key === "yozilmagan") || b.sum - a.sum);
}

/** Yoqilg'i to'lovlari (kassa va jurnal, to'liq summada) — zapravka yozuvlarining o'zi emas. */
export const fuelPayments = (costs: LedgerCost[]) => costs.filter((c) => c.fuel && !c.key.startsWith("F"));

// ───────────────────────── Yoqilg'i: kim oldi, kim ishlatdi, kimda ─────────────────────────

const r2 = (v: number) => Math.round(v * 100) / 100 || 0;
const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0;
const EPS = 0.05;
type Amt = { q: number; sum: number };
const bump = (m: Map<FuelType, Amt>, k: FuelType, q: number, sum = 0) => { const a = m.get(k); if (a) { a.q += q; a.sum += sum; } else m.set(k, { q, sum }); };

/** Oluvchi: v:<transport>, e:<xodim>, r:<sklad oluvchisi>, b:<brigada>, -:<tur>. `blank` — kimligi yozilmagan («Zavod umumiy»). */
export type HolderRef = { key: string; name: string; blank?: boolean };
/** Sklad chiqimi: miqdor musbat (berildi), bekor qilingani manfiy. */
export type FuelIssue = { date: Date; kind: FuelType; q: number; to: HolderRef; note: string | null };
/** Varaqdagi zapravka; `outside` — zapravka stansiyasi yozilgan (skladdan emas). */
export type SheetFill = { vehicleId: string; date: Date; kind: FuelType; q: number; sum: number; outside: boolean };
/** Mashinaning varaqdagi holati: davr boshidagi qoldiq va davrdagi norma sarfi; `norm` yo'q — sarf hisoblanmaydi. */
export type SheetFuel = { vehicleId: string; plate: string; kind: FuelType; norm: boolean; opening: number; use: number };

/** Oluvchi yoqilg'isi, l / m³ (puli — miqdor × `FuelFlow.price`). */
export type FuelHolder = HolderRef & {
  kind: FuelType; opening: number; given: number; used: number; held: number;
  /** Sarf norma bo'yicha; yo'q — olganini ishlatgan */
  norm: boolean;
  /** Skladdan berilgan, varaqqa yozilmagan (+) yoki varaqda ortiq (−) */
  unwritten: number;
  /** Olgani: sklad chiqimlari va (sklad kimligini yozmagan davr / yoqilg'ida) varaqdagi zapravkalar */
  rows: { date: Date | null; q: number; note: string | null; src: "sklad" | "varaq" }[];
};
export type FuelHeld = { holders: FuelHolder[]; direct: Map<FuelType, Amt>; noStock: Map<FuelType, Amt> };

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * Yoqilg'i oluvchilari — bazasiz hisob. `issues` va `fills` — boshidan davr oxirigacha (oldingisi qo'ldagi qoldiq uchun).
 * `direct` — skladda yuritilmaydigan yoqilg'i va stansiyadan olingani; `noStock` — sklad kimligini yozmagan davrdagi zapravkaning
 * «umumiy» chiqimlardan ortig'i (skladdan chiqimi yozilmagan).
 */
export function fuelHolders(p: { from: Date; sheet: SheetFuel[]; fills: SheetFill[]; issues: FuelIssue[]; stockKinds: Set<FuelType> }): FuelHeld {
  const from = p.from.getTime();
  // Sklad kimga berganini (mashina yoki haydovchi) yozishni boshlagan kun — shundan keyin «kim oldi» sklad chiqimidan
  const namedSince = new Map<FuelType, number>();
  for (const i of p.issues) if (i.q > 0 && /^[ve]:/.test(i.to.key)) namedSince.set(i.kind, Math.min(namedSince.get(i.kind) ?? Infinity, dayStart(i.date)));

  type Acc = { ref: HolderRef; kind: FuelType; issues: FuelIssue[]; fills: SheetFill[]; sheet?: SheetFuel };
  const accs = new Map<string, Acc>();
  const acc = (ref: HolderRef, kind: FuelType) => { const k = `${ref.key}|${kind}`; let a = accs.get(k); if (!a) accs.set(k, (a = { ref, kind, issues: [], fills: [] })); return a; };
  const plate = new Map(p.sheet.map((s) => [s.vehicleId, s.plate]));
  for (const s of p.sheet) if (s.norm) acc({ key: `v:${s.vehicleId}`, name: s.plate }, s.kind).sheet = s;
  for (const f of p.fills) acc({ key: `v:${f.vehicleId}`, name: plate.get(f.vehicleId) ?? "?" }, f.kind).fills.push(f);
  for (const i of p.issues) acc(i.to, i.kind).issues.push(i);

  const direct = new Map<FuelType, Amt>(), early = new Map<FuelType, Amt>(), blank = new Map<FuelType, Amt>(), noStock = new Map<FuelType, Amt>();
  const list = [...accs.values()].map((a) => {
    const since = namedSince.get(a.kind) ?? Infinity, rows: FuelHolder["rows"] = [];
    let given = 0, unw0 = 0, unw = 0;
    for (const f of a.fills) {
      const own = f.outside || f.date.getTime() < since;
      if (!own) unw -= f.q;
      if (f.date.getTime() < from) { if (!own) unw0 -= f.q; continue; }
      if (!own) continue;
      given += f.q; rows.push({ date: f.date, q: f.q, note: null, src: "varaq" });
      bump(f.outside || !p.stockKinds.has(a.kind) ? direct : early, a.kind, f.q, f.sum);
    }
    for (const i of a.issues) {
      unw += i.q;
      if (i.date.getTime() < from) { unw0 += i.q; continue; }
      given += i.q; rows.push({ date: i.date, q: i.q, note: i.note, src: "sklad" });
      if (a.ref.blank) bump(blank, a.kind, i.q);
    }
    return { ...a, given, rows, unw0, unw };
  });

  // «Umumiy» yozilgan chiqimning varaqda mashinalarga yozilgan qismi — o'sha mashinalarda, ikki marta sanalmasin
  for (const [kind, e] of early) {
    const out = blank.get(kind)?.q ?? 0, covered = Math.min(Math.max(out, 0), e.q);
    if (e.q - covered > EPS) bump(noStock, kind, e.q - covered);
    if (covered > 0) for (const a of list) {
      if (!a.ref.blank || a.kind !== kind || a.given <= 0) continue;
      const q = -covered * (a.given / out);
      a.given += q; a.rows.push({ date: null, q, note: "Varaqda mashinalarga yozilgan zapravka — o'sha mashinalar qatorida", src: "varaq" });
    }
  }

  const holders = list.map((a): FuelHolder => {
    const norm = !!a.sheet, opening = norm ? a.sheet!.opening + a.unw0 : 0, used = norm ? a.sheet!.use : a.given;
    return {
      ...a.ref, kind: a.kind, norm, opening: r3(opening), given: r3(a.given), used: r3(used), held: r3(opening + a.given - used),
      unwritten: norm ? r3(a.unw) : 0, rows: a.rows,
    };
  }).filter((h) => [h.opening, h.given, h.used, h.held, h.unwritten].some((q) => Math.abs(q) > EPS));
  return { holders, direct, noStock };
}

/**
 * Yoqilg'i turi bo'yicha tenglik, l / m³: boshida + olindi (+ chiqimi yozilmagan + inventarizatsiya) = ishlatildi + qo'lda + skladda.
 * `price` — davrdagi kirim o'rtachasi (hujjat bo'yicha, QQS va dostavka bilan — ya'ni to'lanadigan narx), kirim bo'lmasa oxirgi
 * kirimlarniki: hamma miqdor shu narxda, shuning uchun so'mda ham olingani = ishlatilgani + turgani.
 */
export type FuelFlow = {
  kind: FuelType; price: number;
  stock0: number; held0: number; bought: number; noStock: number; adjust: number;
  used: number; held: number; stock: number;
};
export type StockFuel = { kind: FuelType; stock0: number; received: Amt; adjust: number; stock: number };

export function fuelFlows(stock: StockFuel[], h: FuelHeld, lastPrice: (kind: FuelType) => number): FuelFlow[] {
  return [...new Set([...stock.map((s) => s.kind), ...h.holders.map((x) => x.kind)])].map((kind): FuelFlow => {
    const s = stock.find((x) => x.kind === kind), d = h.direct.get(kind), mine = h.holders.filter((x) => x.kind === kind);
    const sum = (k: "opening" | "used" | "held") => r3(mine.reduce((a, x) => a + x[k], 0));
    const bought = (s?.received.q ?? 0) + (d?.q ?? 0), paid = (s?.received.sum ?? 0) + (d?.sum ?? 0);
    return {
      kind, price: bought > EPS && paid > 0 ? paid / bought : lastPrice(kind),
      stock0: r3(s?.stock0 ?? 0), held0: sum("opening"), bought: r3(bought), noStock: r3(h.noStock.get(kind)?.q ?? 0), adjust: r3(s?.adjust ?? 0),
      used: sum("used"), held: sum("held"), stock: r3(s?.stock ?? 0),
    };
  }).filter((f) => [f.stock0, f.held0, f.bought, f.noStock, f.adjust, f.used, f.held, f.stock].some((q) => Math.abs(q) > EPS))
    .sort((a, b) => b.used * b.price - a.used * a.price);
}

// ───────────────────────── Moy va ehtiyot qism ─────────────────────────

export type PartRow = { date: Date; name: string; unit: string; q: number; sum: number; ref: string | null; note: string | null };
export type PartHolder = HolderRef & { sum: number; items: { name: string; unit: string; q: number; sum: number }[]; rows: PartRow[] };

function partHolders(rows: (PartRow & { to: HolderRef })[]): PartHolder[] {
  const by = new Map<string, PartHolder>();
  for (const { to, ...r } of rows) {
    let h = by.get(to.key); if (!h) by.set(to.key, (h = { ...to, sum: 0, items: [], rows: [] }));
    h.sum = r2(h.sum + r.sum); h.rows.push(r);
    const it = h.items.find((x) => x.name === r.name);
    if (it) { it.q = r3(it.q + r.q); it.sum = r2(it.sum + r.sum); } else h.items.push({ name: r.name, unit: r.unit, q: r.q, sum: r.sum });
  }
  return [...by.values()].map((h) => ({ ...h, items: h.items.filter((x) => Math.abs(x.q) > 0.0005).sort((a, b) => b.sum - a.sum) }))
    .filter((h) => h.items.length > 0).sort((a, b) => b.sum - a.sum || a.name.localeCompare(b.name));
}

// ───────────────────────── Bazadan ─────────────────────────

/** Kimligi yozilmagan oluvchi: «Zavod umumiy (aniq joyi yo'q)», «shafyorlar», «Haydovchilar», «Boshqa». */
const BLANK_NAME = /aniq joyi|zavod umumiy|^\s*(sh[ao]f[iy]?[yo]?[eo]?r(lar)?|haydovchi(lar)?|boshqa)\s*$/i;
/** Matndagi mashina raqamlari: «Mashina 996 — HOWO» → 996, «Miksir 10 135 SBA» → 135, «10996VAA» → 996. */
const plateNums = (s: string) =>
  (s.toUpperCase().replace(/(\d)\s+(?=\d)/g, "$1").match(/\d+/g) ?? []).filter((x) => x.length === 3 || x.length === 5).map((x) => x.slice(-3));
const OUT_LABEL: Partial<Record<StockMoveType, string>> = { WRITE_OFF: "Hisobdan chiqarildi (brak, yo'qotish)", PRODUCTION_CONSUME: "Ishlab chiqarishga", SHIPMENT: "Sotildi" };
const NOT_OUT: StockMoveType[] = ["RECEIPT", "ADJUSTMENT", "TRANSFER", "OWNER_TRANSFER"];
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const isGas = (k: FuelType) => k === "METHANE" || k === "PROPANE";

export type LogiSpend = {
  /** Xarajat va yo'nalishlari (`logiBalance().xarajat` ga teng); `cash` — davrda kassadan to'langani (yoqilg'i xarajati quyilgan kunga yoziladi) */
  total: number; cash: number; purposes: Purpose[];
  /** `paid` — davrda yoqilg'iga to'langan pul */
  fuel: { paid: number; holders: FuelHolder[]; flows: FuelFlow[] };
  /** Moy va ehtiyot qism: to'langan, skladga kirgan (hujjat summasi), berilgan (sklad chiqim narxida), davr oxirida skladda */
  parts: { paid: number; received: number; given: number; stock: number; holders: PartHolder[] };
  /** Mashina haydovchilari (qator ostida) — kalit `v:<id>`; davlat raqamlari — transport id bo'yicha */
  drivers: Map<string, string[]>; plates: Map<string, string>;
};

export async function logiSpend(from: Date, to: Date): Promise<LogiSpend> {
  const [ledger, materials, vehicles, logs] = await Promise.all([
    driverLedger(from, to),
    db.material.findMany({ select: { id: true, name: true, unit: true, category: true } }),
    db.vehicle.findMany({
      select: {
        id: true, plate: true, isActive: true, mainDriverId: true, fuelType: true, fuelNormL100: true, idleNormPerHour: true, gasNormPer100: true, gasIdlePerHour: true,
        drivers: { where: { isActive: true }, select: { fullName: true } },
      },
    }),
    db.fuelLog.findMany({ where: { cancelledAt: null, date: { gte: PAY_SINCE, lt: to } }, orderBy: { date: "asc" }, select: { vehicleId: true, date: true, fuelType: true, liters: true, amount: true, station: true } }),
  ]);
  const mat = new Map(materials.filter(isAutoStock).map((m) => [m.id, { ...m, fuel: fuelOf(m.name) }]));
  const fuelIds = [...mat.values()].filter((m) => m.fuel).map((m) => m.id), partIds = [...mat.values()].filter((m) => !m.fuel).map((m) => m.id);
  const [moves, partStock, openingOf, prices] = await Promise.all([
    // Yoqilg'i — boshidan (qoldiq va kimligi yozila boshlagan kun uchun), qism — faqat davrdagi
    db.stockMove.findMany({
      where: { OR: [{ materialId: { in: fuelIds }, date: { lt: to } }, { materialId: { in: partIds }, date: { gte: from, lt: to } }] },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      select: {
        date: true, type: true, qty: true, unitCost: true, materialId: true, employeeId: true, vehicleId: true, recipientId: true, brigadeId: true, refType: true, refId: true, note: true,
        employee: { select: { fullName: true, vehicleId: true } }, recipient: { select: { name: true } }, brigade: { select: { name: true } },
      },
    }),
    db.stockMove.groupBy({ by: ["materialId"], where: { materialId: { in: partIds }, date: { lt: to } }, _sum: { qty: true } }),
    fuelBalanceAt(vehicles.map((v) => v.id), from),
    issuePrices([...mat.keys()]),
  ]);
  type Move = (typeof moves)[number];

  // Kirim — hujjatdagi summada (QQS va dostavka bilan): shuncha to'lanadi. Haydovchi qaysi kuni qaysi mashinani haydagani — reys va qatorlardan
  const recIds = [...new Set(moves.flatMap((m) => (m.type === "RECEIPT" && m.refType === "GoodsReceipt" && m.refId ? [m.refId] : [])))];
  const empIds = [...new Set(moves.flatMap((m) => (m.employeeId ? [m.employeeId] : [])))];
  const [recItems, trips, entries] = await Promise.all([
    recIds.length ? db.goodsReceiptItem.findMany({ where: { receiptId: { in: recIds }, materialId: { in: [...mat.keys()] } }, select: { receiptId: true, materialId: true, qty: true, price: true, vatAmount: true, deliveryCost: true } }) : [],
    empIds.length ? db.trip.findMany({ where: { status: "DELIVERED", driverId: { in: empIds }, deliveredAt: { gte: PAY_SINCE, lt: to } }, select: { driverId: true, vehicleId: true, deliveredAt: true } }) : [],
    empIds.length ? db.logisticsEntry.findMany({ where: { cancelledAt: null, driverId: { in: empIds }, vehicleId: { not: null }, date: { gte: PAY_SINCE, lt: to } }, select: { driverId: true, vehicleId: true, date: true } }) : [],
  ]);
  const invoice = new Map<string, Amt>();
  for (const i of recItems) {
    const k = `${i.receiptId}|${i.materialId}`, a = invoice.get(k) ?? { q: 0, sum: 0 };
    a.q += Number(i.qty); a.sum += lineTotal(i); invoice.set(k, a);
  }
  const buyPrice = (m: Move) => { const a = invoice.get(`${m.refId}|${m.materialId}`); return a && a.q > 0 ? a.sum / a.q : Number(m.unitCost ?? 0); };

  const byId = new Map(vehicles.map((v) => [v.id, v]));
  // Varaqda qoldig'i yuritiladigan yoqilg'i («Dizel + metan» — metan)
  const mainKind = (id: string): FuelType => { const t = byId.get(id)?.fuelType; return t === "DIESEL_METHANE" ? "METHANE" : t ?? "DIESEL"; };
  const byNum = new Map<string, string | null>();
  for (const v of vehicles) for (const n of new Set(plateNums(v.plate))) byNum.set(n, byNum.has(n) ? null : v.id);
  const drove = new Map<string, { t: number; day: string; v: string }[]>();
  for (const x of [...trips.map((t) => ({ d: t.driverId, v: t.vehicleId, at: t.deliveredAt! })), ...entries.map((e) => ({ d: e.driverId!, v: e.vehicleId!, at: e.date }))]) {
    drove.set(x.d, [...(drove.get(x.d) ?? []), { t: x.at.getTime(), day: dayKey(x.at), v: x.v }]);
  }
  const mainOf = new Map(vehicles.filter((v) => v.mainDriverId && v.isActive).map((v) => [v.mainDriverId!, v.id]));
  /** Haydovchining mashinasi: shu kuni haydagani → biriktirilgani → yaqin kunlarda (yoki shu oyda yagona) haydagani; yoqilg'ida — shu turdagi mashina avval. */
  const vehicleOf = (m: Move, kind: FuelType | null): string | null => {
    const l = drove.get(m.employeeId!) ?? [], day = l.filter((x) => x.day === dayKey(m.date)).map((x) => x.v);
    const own = [m.employee?.vehicleId, mainOf.get(m.employeeId!)].filter((x): x is string => !!x && byId.has(x));
    if (!kind) return own[0] ?? day[0] ?? null;
    const within = (days: number) => [...new Set(l.filter((x) => Math.abs(x.t - m.date.getTime()) <= days * 86_400_000).map((x) => x.v))], month = within(31);
    return [...day, ...own, ...within(3), ...(month.length === 1 ? month : [])].find((v) => mainKind(v) === kind) ?? day[0] ?? own[0] ?? null;
  };
  const drivers = new Map<string, string[]>();
  const addDriver = (key: string, name: string | null | undefined) => { const l = drivers.get(key) ?? []; if (name && !l.includes(name)) drivers.set(key, [...l, name]); };
  for (const r of ledger.rows) addDriver(`v:${r.vehicleId}`, r.driver);
  const holder = (m: Move, kind: FuelType | null): HolderRef => {
    const veh = (id: string): HolderRef => ({ key: `v:${id}`, name: byId.get(id)?.plate ?? "?" });
    if (m.vehicleId) return veh(m.vehicleId);
    if (m.employeeId) {
      const v = vehicleOf(m, kind); if (!v) return { key: `e:${m.employeeId}`, name: m.employee?.fullName ?? "?" };
      if (m.date >= from) addDriver(`v:${v}`, m.employee?.fullName);
      return veh(v);
    }
    if (m.recipientId) {
      const name = m.recipient?.name ?? "?", v = plateNums(name).map((n) => byNum.get(n)).find((x) => !!x);
      return v ? veh(v) : { key: `r:${m.recipientId}`, name, blank: BLANK_NAME.test(name) };
    }
    if (m.brigadeId) return { key: `b:${m.brigadeId}`, name: m.brigade?.name ?? "Brigada" };
    return { key: `-:${m.type}`, name: OUT_LABEL[m.type] ?? "Kimga berilgani yozilmagan", blank: !OUT_LABEL[m.type] };
  };

  const fuelMoves = moves.filter((m) => mat.get(m.materialId!)?.fuel).map((m) => ({ ...m, kind: mat.get(m.materialId!)!.fuel! }));
  const issues = fuelMoves.filter((m) => !NOT_OUT.includes(m.type)).map((m): FuelIssue => ({ date: m.date, kind: m.kind, q: -Number(m.qty), to: holder(m, m.kind), note: m.note }));
  const fills = logs.map((f): SheetFill => {
    const main = mainKind(f.vehicleId), st = f.station?.trim();
    return { vehicleId: f.vehicleId, date: f.date, kind: isGas(f.fuelType) === isGas(main) ? main : f.fuelType, q: Number(f.liters), sum: Number(f.amount), outside: !!st && st !== DISPATCH_WH_NAME };
  });
  // Davrda qatori bor mashina — qoldiq va sarf aynan varaqdagidek (birinchi va oxirgi qator), qolgani — hisoblangan qoldiq
  const sheet = vehicles.map((v): SheetFuel => {
    const rows = ledger.rows.filter((r) => r.vehicleId === v.id), opening = rows[0]?.balBefore ?? openingOf(v);
    return {
      vehicleId: v.id, plate: v.plate, kind: mainKind(v.id), norm: !!fuelNormOf(v), opening,
      use: rows.length ? opening + rows.reduce((a, r) => a + r.refuel, 0) - rows[rows.length - 1]!.balAfter : 0,
    };
  });
  const held = fuelHolders({ from, sheet, fills, issues, stockKinds: new Set(fuelMoves.map((m) => m.kind)) });

  const stock = new Map<FuelType, StockFuel>();
  for (const m of fuelMoves) {
    let s = stock.get(m.kind); if (!s) stock.set(m.kind, (s = { kind: m.kind, stock0: 0, received: { q: 0, sum: 0 }, adjust: 0, stock: 0 }));
    const q = Number(m.qty); s.stock += q;
    if (m.date < from) s.stock0 += q;
    else if (m.type === "RECEIPT") { s.received.q += q; s.received.sum += q * buyPrice(m); }
    else if (NOT_OUT.includes(m.type)) s.adjust += q;
  }
  /** Davrda kirim bo'lmasa — oxirgi 30 kunlik kirimlar o'rtachasi (skladda yuritilmaydiganida — zapravkalar), u ham bo'lmasa skladdagi narx. */
  const lastPrice = (kind: FuelType) => {
    const buys = new Map<string, Amt & { t: number }>(); // hujjat bo'yicha: bekor qilingan kirim o'zini yopadi
    for (const m of fuelMoves) if (m.kind === kind && m.type === "RECEIPT") {
      const k = m.refId ?? String(m.date.getTime()), q = Number(m.qty), b = buys.get(k) ?? { q: 0, sum: 0, t: m.date.getTime() };
      b.q += q; b.sum += q * buyPrice(m); buys.set(k, b);
    }
    if (!buys.size) for (const [i, f] of fills.entries()) if (f.kind === kind) buys.set(String(i), { q: f.q, sum: f.sum, t: f.date.getTime() });
    const list = [...buys.values()].filter((b) => b.q > EPS && b.sum > 0), end = Math.max(...list.map((b) => b.t)), near = list.filter((b) => b.t >= end - 30 * 86_400_000);
    if (near.length) return near.reduce((a, b) => a + b.sum, 0) / near.reduce((a, b) => a + b.q, 0);
    return fuelIds.filter((id) => mat.get(id)!.fuel === kind).map((id) => prices.get(id) ?? 0).find((p) => p > 0) ?? 0;
  };
  const flows = fuelFlows([...stock.values()], held, lastPrice), priceOf = new Map(flows.map((f) => [f.kind, f.price]));
  const holders = held.holders.sort((a, b) => (b.given * (priceOf.get(b.kind) ?? 0)) - (a.given * (priceOf.get(a.kind) ?? 0)) || b.held - a.held || a.name.localeCompare(b.name));

  const partMoves = moves.filter((m) => !mat.get(m.materialId!)?.fuel);
  const parts = partHolders(partMoves.filter((m) => !NOT_OUT.includes(m.type)).map((m) => {
    const x = mat.get(m.materialId!)!, q = -Number(m.qty);
    return { to: holder(m, null), date: m.date, name: x.name, unit: x.unit, q: r3(q), sum: r2(q * Number(m.unitCost ?? 0)), ref: m.refType === "Issue" ? m.refId : null, note: m.note };
  }));
  // Davrda varaqda ko'rinmagan mashina — biriktirilgan haydovchilari
  for (const h of [...holders, ...parts]) if (h.key.startsWith("v:") && !drivers.has(h.key)) for (const d of byId.get(h.key.slice(2))?.drivers ?? []) addDriver(h.key, d.fullName);

  const purposes = spendPurposes(ledger.costs), of = (k: PurposeKey) => purposes.find((x) => x.key === k)?.sum ?? 0;
  const total = r2(ledger.costs.reduce((a, c) => a + c.cost, 0)), paid = r2(fuelPayments(ledger.costs).reduce((a, c) => a + c.amount, 0));
  return {
    total, cash: r2(total - of("yoqilgi") + paid), purposes, drivers, plates: new Map(vehicles.map((v) => [v.id, v.plate])),
    fuel: { paid, holders, flows },
    parts: {
      paid: r2(of("moy") + of("qism")),
      received: r2(partMoves.filter((m) => m.type === "RECEIPT").reduce((a, m) => a + Number(m.qty) * buyPrice(m), 0)),
      given: r2(parts.reduce((a, h) => a + h.sum, 0)),
      stock: r2(partStock.reduce((a, s) => a + Number(s._sum.qty ?? 0) * (prices.get(s.materialId!) ?? 0), 0)),
      holders: parts,
    },
  };
}

// ───────────────────────── Panel (son bosilganda) ─────────────────────────

/** Yo'nalish: qaysi to'lovlardan yig'ilgan. Yoqilg'ida — to'lovlar to'liq summada, xarajatdan farqi (bo'lsa) alohida qatorda. */
export function purposeDrill(p: Purpose, period: string, o: { plateOf: (vehicleId: string) => string | null; cashHref: boolean }): Drill {
  const fuel = p.key === "yoqilgi", list = fuel ? fuelPayments(p.costs) : p.costs;
  const items = sortDrill(list.map((c): DrillItem => {
    const cash = c.key.startsWith("C"), note = c.note?.trim(), who = c.who?.trim();
    return {
      date: c.date, when: c.when, amount: fuel ? c.amount : c.cost, title: note || who || (NEEDS_NOTE.includes(p.key) ? "Nimaga ketgani yozilmagan" : c.cat),
      sub: [c.cat, note ? who : null, c.vehicleId ? o.plateOf(c.vehicleId) : null, cash ? "Kassa" : c.key.startsWith("L") ? "Jurnal" : null].filter(Boolean).join(" · "),
      href: cash && o.cashHref ? cashDayHref(c.date) : undefined,
    };
  }));
  const rest = fuel ? r2(p.sum - items.reduce((a, i) => a + i.amount, 0)) : 0;
  if (Math.abs(rest) >= 1) items.push({
    date: null, amount: rest, title: rest > 0 ? "Zapravkasi varaqda, puli bu davrda to'lanmagan" : "Boshqa davr zapravkalarining puli", sub: rest > 0 ? "oldin to'langan yoki qarz" : "o'sha davr xarajatida turibdi",
  });
  return { title: p.label, period, value: p.sum, parts: [], items };
}

/** Oluvchi yoqilg'isi: boshida + oldi − ishlatdi = qo'lida va olgan qatorlari, l / m³; `price` — kirim narxi (`FuelFlow.price`), so'mdagi qiymati izohda. */
export function fuelHolderDrill(h: FuelHolder, period: string, who: string | null, price: number): Drill {
  const u = fuelUnit(h.kind), sheet = `${fmtNum(h.held - h.unwritten, 1)} ${u}`, som = (q: number) => fmtNum(q * price, 0);
  return {
    title: [h.name, who].filter(Boolean).join(" · "), period: `${FUEL_TYPE[h.kind]} · ${period}`, value: h.held, isQty: true, unit: `${u} qo'lida`,
    parts: [
      { key: "boshida", label: "Davr boshida qo'lida", value: h.opening }, { key: "oldi", label: "Oldi", value: h.given },
      { key: "ishlatdi", label: h.norm ? "Ishlatdi (norma: km va soat)" : "Ishlatdi", value: -h.used || 0 },
    ],
    items: sortDrill(h.rows.filter((r) => Math.abs(r.q) > 0.0005).map((r) => ({ date: r.date, amount: r3(r.q), title: r.src === "sklad" ? "Skladdan" : "Varaqdagi zapravka", sub: noSerial(r.note) || undefined }))),
    note: [
      `${fmtNum(price, 0)} so'mdan: oldi ${som(h.given)}, ishlatdi ${som(h.used)}, qo'lida ${som(h.held)} so'mlik.`,
      h.unwritten > 1 ? `Skladdan berilgan ${fmtNum(h.unwritten, 0)} ${u} Hisob varag'iga zapravka qilib yozilmagan — varaqdagi qoldiq ${sheet}.`
        : h.unwritten < -1 ? `Hisob varag'ida skladdan berilganidan ${fmtNum(-h.unwritten, 0)} ${u} ortiq zapravka yozilgan — varaqdagi qoldiq ${sheet}.`
        : h.norm ? "" : "Normasi yo'q — olgani ishlatilgan deb hisoblanadi.",
    ].filter(Boolean).join(" "),
  };
}

/** Oluvchi zapchasti: har berilgan qator, sklad chiqim narxida; `issueHref` — chiqim hujjati paneli. */
export function partHolderDrill(h: PartHolder, period: string, who: string | null, issueHref: (ref: string) => string): Drill {
  return {
    title: [h.name, who].filter(Boolean).join(" · "), period: `Moy va ehtiyot qism · ${period}`, value: h.sum, parts: [],
    items: sortDrill(h.rows.map((r) => ({ date: r.date, amount: r.sum, title: `${r.name} — ${fmtNum(r.q, 3)} ${unitShort(r.unit)}`, sub: noSerial(r.note) || undefined, href: r.ref ? issueHref(r.ref) : undefined }))),
  };
}
