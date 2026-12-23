import { db } from "@/lib/db";
import type { DriverPayType, LedgerRevenueType } from "@/generated/prisma";
import { PAY_SINCE, payTrips, tripFuelNorm } from "@/lib/driver-trip-pay";
import { date, dateTime, fmtNum, noSerial, opAt } from "@/lib/format";
import { EXPENSE_KIND, FUEL_TYPE } from "@/lib/logistics";
import { fuelUse, ledgerTotals, type FuelNorm } from "@/lib/ledger-totals";
import { CASH_LINK_REF, transportCashNames } from "@/lib/logistics-finance";
import { EXTRA_INCOME } from "@/lib/ledger-extras";

// Jami va haydovchi jamlanmasi — bazasiz faylda (varaq filtrlari brauzerda qayta hisoblaydi)
export { driverPaySums, ledgerTotals, type DriverPaySum } from "@/lib/ledger-totals";

/**
 * Haydovchi tabelining «hisob varag'i» (dispetcher Excel'i ko'rinishida, mashina bo'yicha varaq): har qator —
 * qayerdan/qayerga, yuk, probeg, baraban soati, gaz (qoldiq → zapravka → sarf → qoldiq), yoqilg'i summasi,
 * haydovchi haqi, ta'mir/zapchast/vulkanizator/boshqa xarajat, jami xarajat, bajarilgan ish (dostavka va usluga — naqd / perech., «Obyekt» — zavodning o'zi uchun ish) va foyda.
 *
 * Qator uch xil:
 *  - `trip` — yetkazilgan reys, o'zi tushadi: km — ECO/ERP GPS izi (bo'lmasa zayavka masofasi), baraban soati —
 *    haydovchi yoki reys vaqtlari (`autoDrumHours`); ECO bermagan bo'lsa dispetcher tuzatadi (`fixTripKmHours`);
 *  - `entry` — dispetcherning qo'lda qatori (`LogisticsEntry`): ECO'ga tushmagan reys, o'z zapravka va xarajati bilan;
 *  - `cost` — reysi ham, qo'lda qatori ham yo'q mashinaning shu kungi zapravka/xarajati (yo'qolib qolmasin).
 * Sarf — transport kartasidagi norma × km + soat (`tripFuelNorm`). Pul ko'rsatkichlari `avtoReport` bilan bir xil:
 * daromad — zayavka dastavka haqi reyslarga hajm ulushida.
 *
 * Qator xarajati — faqat shu qatorda ko'rinib turgani (foydalanuvchi qarori, 2026-12-23): 100 l × 14 000 zapravka yozilgan
 * qatorda yoqilg'i xarajati 1 400 000, kassada qancha to'langanidan qat'i nazar.
 *  - `fuelCost` (Yoqilg'i puli) — qatordagi zapravkalar puli (litr × narx), dispetcher omboridan berilgani ham;
 *  - `extCost` (Kassa / jurnal) — kassadagi «Transport» chiqimi va Logistika moliyadagi mashina xarajati yaratilmagan chiqim.
 *    Yoqilg'i to'lovi bu yerga faqat zapravka qilib yozilmagan qismi bilan tushadi (`fuelOpen`, `openFuelPays`): to'lov —
 *    zapravkaning puli, ikkalasi qo'shilsa bitta yoqilg'i ikki marta xarajat bo'lardi;
 *  - jurnaldagi «Transport xizmati» / «Boshqa kirim» — Usluga ustuniga (hisob turi bo'yicha naqd / perech.).
 * Mashinasi bor yozuv (kassada «Mashina» tanlangan — `CashTransaction.vehicleId`) — o'sha mashina qatoriga, mashinasizi —
 * «Mashina yo'q» varag'ida kunlik qatorga (2026-11-28: «Foyda» ustunining jami = logistika Qoldig'i). `extCost` varaqda
 * tahrirlanmaydi (o'z joyida: kassa yoki Logistika moliya); yoqilg'i normasi (`fuelSum`) faqat nazorat.
 *
 * Gaz qoldig'i — transport bo'yicha (bir mashinada bir necha haydovchi): `PAY_SINCE` dan beri zapravkalar − norma sarfi.
 * Qo'lda qator bilan yozilgan zapravka/xarajat — o'sha qatorga, reysga bog'langani — o'sha reysga, qolgani shu
 * mashinaning keyingi qatoriga tushadi (davrda keyingisi bo'lmasa — oxirgisiga).
 */

/** Qoldiq yuritiladigan yoqilg'i: metan (m³) yoki dizel (l). «Dizel + metan» da — metan; dizel sarfi faqat summaga. */
type Tracked = "gas" | "dt";
const trackedOf = (fuelType: string | null | undefined): Tracked => (fuelType === "METHANE" || fuelType === "DIESEL_METHANE" ? "gas" : "dt");
const kindOfLog = (fuelType: string): Tracked => (fuelType === "METHANE" || fuelType === "PROPANE" ? "gas" : "dt");
/** Vulkanizatsiya alohida tur emas (`OTHER`) — mexanik so'rovi va qo'lda qator izohida shu so'z bo'ladi. */
const isVulc = (note: string | null) => !!note && /vulkaniz/i.test(note);

export type LedgerKind = "trip" | "entry" | "cost";

/**
 * Mashinasi yozilmagan qo'lda qator (Realizatsiyadan tushgan yoki mashinasiz yozilgan) — alohida «Mashina yo'q» varag'ida;
 * mashina tanlanguncha «Qisman». Yoqilg'i normasi yo'q (sarf 0).
 */
export const NO_VEHICLE = "-";
export const NO_VEHICLE_PLATE = "Mashina yo'q";

/** Qatorga tushgan zapravka va xarajat yozuvlari (id) — tahrirda shular o'zgaradi (`lib/ledger-edit.ts`). */
export type LedgerRefs = { fuel: string[]; repair: string[]; parts: string[]; vulc: string[]; other: string[] };

export type LedgerRow = {
  kind: LedgerKind;
  /** Reys yoki qo'lda yozuv id; `cost` — `<mashina>:<kun>` */
  id: string;
  at: Date;
  /** Ko'rsatiladigan sana va vaqt (hujjat raqami o'rnida): reys — topshirilgan vaqti, qo'lda qator — shu kuni yozilgan bo'lsa soati bilan */
  when: string;
  /** Qo'lda qator qachon yozilgan (orqa sanali qatorda ish soati noma'lum — oynada shu ko'rinadi) */
  createdAt: Date | null;
  driverId: string | null; driver: string | null;
  vehicleId: string; plate: string;
  pickup: string; dropoff: string; address: string | null; cargo: string;
  trips: number; km: number; workHours: number | null;
  /** «Excel orqali qo'shish» qatori: km va baraban soatining gazda qismi (qolgani — DT); boshqa qatorda null */
  kmGas: number | null; hoursGas: number | null;
  /** Kuzatiladigan yoqilg'i birligi (m³ yoki l) */
  unit: string;
  balBefore: number; refuel: number; use: number | null;
  /** Sarfning baraban (turib ishlash) qismi: soat × soat normasi — Excel'dagi «час + 4 м³» */
  drumUse: number | null;
  balAfter: number;
  /** Ikkinchi yoqilg'i («Dizel + metan» dagi dizel), l — faqat summada */
  useExtra: number | null;
  fuelSum: number; fuelPriceMissing: boolean;
  /** Haydovchi haqi: narxlangan / qo'lda yozilgan, bo'lmasa taklif */
  pay: number; amount: number | null; suggestText: string | null; payType: DriverPayType | null; approvedAt: Date | null;
  repair: number; parts: number; vulc: number; other: number;
  /** Qatordagi zapravkalar puli (litr × narx) va kassa/jurnaldan tushgan chiqim (faqat o'qish) */
  fuelCost: number; extCost: number;
  /** `extCost` ichidan: yoqilg'i to'lovining zapravka qilib yozilmagan qismi */
  fuelOpen: number;
  total: number;
  /**
   * Bajarilgan ish (summada): dostavka — perechisleniye (`revBank`), naqd (`revCash`), qarzga (`revDebt`: zayavkada to'lov turi
   * yo'q — mijoz keyin to'laydi); usluga prixodi — perechisleniye / naqd (`svcBank`, `svcCash`); «Obyekt» — zavodning o'zi uchun
   * ish (`revOther`, zavodga olib kelingan narsa). Hammasi logistika daromadi — foydaga kiradi.
   */
  revBank: number; revCash: number; revDebt: number; svcBank: number; svcCash: number; revOther: number; revenue: number; profit: number;
  remarks: string[];
  /** Tahrir oynasi uchun xom qiymatlar (ko'rinishdagi «—» va yig'ma izohsiz) */
  src: { pickup: string | null; dropoff: string | null; cargo: string | null; note: string | null; revenueType: LedgerRevenueType | null; priced: boolean; suggested: number | null };
  refs: LedgerRefs;
  /** Zapravka narxi (qatordagi zapravkalar o'rtachasi) */
  refuelPrice: number | null;
  /** Qo'lda qatorning o'zi bilan yozilgan zapravka/xarajat bor — transporti o'zgarmaydi */
  ownCosts: boolean;
  /** Realizatsiyadagi qo'lda qatordan tushgan (`RealizationEntry.id`) */
  realId: string | null;
  /** To'ldirilmagan asosiy kataklar: mashina, haydovchi, km, haq — bo'lsa qator «Qisman» */
  partial: string[];
  /** Ehtimoliy takror: Realizatsiya qatori va shu kun, shu mashinadagi boshqa qator («reys 14:32», «qo'lda qator 09:15») */
  dup: string | null;
};

/**
 * Xarajatga tushgan bitta yozuv: `cost` lar yig'indisi = varaqdagi xarajat ustunlari jami (Xarajat). «Xarajat nimaga ketdi»
 * (`lib/logi-spend.ts`) shundan yig'iladi — alohida so'rov yo'q, son farq qilmaydi.
 */
export type LedgerCost = {
  /** F — zapravka, C — kassa, L — Logistika moliya jurnali, X — transport xarajati; keyin yozuv id'si */
  key: string;
  date: Date; vehicleId: string | null;
  /** Sana, shu kuni yozilgan bo'lsa — soati bilan (`opAt`) */
  when: string;
  /** Xarajatga kirgan qismi (zapravkalar bilan yopilgan yoqilg'i to'lovida 0) va yozuvning to'liq summasi */
  cost: number; amount: number;
  fuel: boolean;
  /** Toifa: kassada sub manba (bo'lmasa manba), transport xarajatida — turi */
  cat: string; who: string | null; note: string | null;
};

export type LedgerTotals = Pick<LedgerRow, "km" | "refuel" | "fuelSum" | "pay" | "repair" | "parts" | "vulc" | "other" | "fuelCost" | "extCost" | "fuelOpen" | "total" | "revBank" | "revCash" | "revDebt" | "svcBank" | "svcCash" | "revOther" | "revenue" | "profit"> & {
  rows: number; trips: number; hours: number; useGas: number; useDt: number; drumUse: number;
};

const r1 = (v: number) => Math.round(v * 10) / 10 || 0;
const r2 = (v: number) => Math.round(v * 100) / 100 || 0;
const DAY = 86_400_000;
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const dayEnd = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + DAY - 1000;

/** Narx sana bo'yicha: shu sanagacha bo'lgan oxirgi zapravka narxi (bo'lmasa — keyingi birinchisi). */
function priceAt(list: { at: number; p: number }[], at: number): number | null {
  if (!list.length) return null;
  let best: number | null = null;
  for (const x of list) { if (x.at <= at) best = x.p; else break; }
  return best ?? list[0]!.p;
}

type Norms = { fuelType: string | null; fuelNormL100: unknown; idleNormPerHour: unknown; gasNormPer100: unknown; gasIdlePerHour: unknown };
/** Kuzatiladigan yoqilg'i normasi (metan yoki dizel) va «Dizel + metan» dagi dizel normasi. */
const mainNorm = (v: Norms) => (v.fuelType === "DIESEL_METHANE" ? { fuelNormL100: v.gasNormPer100, idleNormPerHour: v.gasIdlePerHour } : v);
const idleOf = (v: Norms) => Number(mainNorm(v).idleNormPerHour ?? 0);
/** Kuzatiladigan yoqilg'i normasi `fuelUse` uchun (varaq, qator qo'shish va tahrir oynasi). */
export const fuelNormOf = (v: Norms): FuelNorm => {
  const n = mainNorm(v), km = Number(n.fuelNormL100 ?? 0), hour = Number(n.idleNormPerHour ?? 0);
  return km || hour ? [km, hour] : null;
};

const isFuel = (text: string) => /yoqil|benzin|solyar|salyar|dizel|metan|propan|zapravk|ёқил|бензин|соляр|дизел|метан|пропан|заправк/i.test(text);
/**
 * Yoqilg'i to'lovimi — toifa (sub manba) nomidan; toifa umumiy bo'lsa («Transport», «Boshqa chiqim») — izohdan. Aniq toifali
 * yozuv («Yo'l kira, shtraf» — izohi «shtraf va zapravka») o'z toifasida qoladi: puli zapravkaga yopilib, yo'qolib qolmasin.
 */
const isFuelPay = (category: string, note: string | null) =>
  isFuel(category) || (/^(transport|logistika xarajatlari|boshqa.*)$/i.test(category.trim()) && isFuel(note ?? ""));

export type FuelPay = { id: string; at: Date; vehicleId: string | null; amount: number };
export type FuelFill = { at: Date; vehicleId: string; amount: number };

/**
 * Yoqilg'i to'lovlarining zapravka qilib yozilmagan qismi: to'lov id → so'm (to'liq yopilgani ro'yxatda yo'q).
 * Xarajat — zapravkaning o'zi, to'lov — uning puli, shuning uchun to'lovdan faqat zapravkalardan ortig'i xarajat bo'lib qoladi.
 *
 * To'lov avval o'z oyining zapravkalarini yopadi (mashinaga yozilgani — shu mashinanikini, mashinasizi — qolganlarini; eski
 * to'lov oldin). Ortib qolgani — `PAY_SINCE` dan beri boshqa oylarnikini, eng yaqin oydan boshlab: avval quyilib keyin
 * to'langan (qarz), so'ng oldindan to'langan. Natija so'ralgan davr yoki mashinaga bog'liq emas — varaq qayerda ochilmasin bir xil.
 */
export function openFuelPays(pays: FuelPay[], fills: FuelFill[]): Map<string, number> {
  const mk = (d: Date) => d.getFullYear() * 12 + d.getMonth();
  const left = new Map(pays.map((p) => [p.id, p.amount]));
  const byMonth = new Map<number, FuelPay[]>();
  for (const p of [...pays].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id))) byMonth.set(mk(p.at), [...(byMonth.get(mk(p.at)) ?? []), p]);
  // Oy → mashina → hali to'lov bilan yopilmagan zapravka puli
  const need = new Map<number, Map<string, number>>();
  for (const f of fills) {
    const m = need.get(mk(f.at)) ?? new Map<string, number>();
    m.set(f.vehicleId, (m.get(f.vehicleId) ?? 0) + f.amount);
    need.set(mk(f.at), m);
  }
  const cover = (payMonth: number, fillMonth: number) => {
    const list = byMonth.get(payMonth), n = need.get(fillMonth);
    if (!list || !n) return;
    for (const p of list) {
      if (!p.vehicleId) continue;
      const a = Math.min(left.get(p.id)!, n.get(p.vehicleId) ?? 0);
      if (a > 0) { left.set(p.id, left.get(p.id)! - a); n.set(p.vehicleId, n.get(p.vehicleId)! - a); }
    }
    const was = [...n.values()].reduce((sum, x) => sum + x, 0);
    let rest = was;
    for (const p of list) {
      if (p.vehicleId || rest <= 0) continue;
      const a = Math.min(left.get(p.id)!, rest);
      left.set(p.id, left.get(p.id)! - a); rest -= a;
    }
    if (rest < was) for (const [v, x] of n) n.set(v, (x * rest) / was);
  };
  const since = mk(PAY_SINCE), months = [...byMonth.keys()].sort((a, b) => a - b), later = months.filter((m) => m >= since);
  for (const m of months) cover(m, m);
  const fillMonths = [...need.keys()].filter((m) => m >= since);
  const span = later.length && fillMonths.length ? Math.max(Math.max(...later) - Math.min(...fillMonths), Math.max(...fillMonths) - Math.min(...later)) : 0;
  for (let d = 1; d <= span; d++) {
    for (const m of later) if (m - d >= since) cover(m, m - d);
    for (const m of later) cover(m, m + d);
  }
  const out = new Map<string, number>();
  for (const [id, a] of left) if (a >= 0.01) out.set(id, r2(a));
  return out;
}

/** Kassada to'g'ridan yozilgan transport chiqimi (hujjatga bog'lanmagan; mexanik so'rovi, logistika yozuvi — o'z joyida). */
const cashOutWhere = (names: string[]) => ({ cancelledAt: null, type: "EXPENSE" as const, refType: null, OR: [{ category: { in: names } }, { subCategory: { in: names } }] });
/** Logistika moliyadagi mashina xarajati yaratilmagan chiqim (haq to'lovi — Oylikda, mexanik so'rovi — o'z xarajatida). */
const LOGI_OUT = { type: "EXPENSE" as const, transportExpenseId: null, category: { not: "Haydovchi haqi" }, OR: [{ refType: null }, { refType: { notIn: ["MechanicRequest", "DriverMonthPay"] } }] };

/** `openFuelPays` bazadan: kassa yozuvi — `C<id>`, Logistika moliya yozuvi — `L<id>`. Hamma mashina va oylar bo'yicha. */
async function unloggedFuelPays(from: Date, names: string[]): Promise<Map<string, number>> {
  const date = { gte: from < PAY_SINCE ? new Date(from.getFullYear(), from.getMonth(), 1) : PAY_SINCE };
  const [cash, logi, fills] = await Promise.all([
    db.cashTransaction.findMany({ where: { ...cashOutWhere(names), date }, select: { id: true, date: true, vehicleId: true, amount: true, category: true, subCategory: true, note: true } }),
    db.logisticsTx.findMany({ where: { ...LOGI_OUT, cancelledAt: null, date }, select: { id: true, date: true, vehicleId: true, amount: true, category: true, note: true } }),
    db.fuelLog.findMany({ where: { cancelledAt: null, date }, select: { date: true, vehicleId: true, amount: true } }),
  ]);
  return openFuelPays([
    ...cash.filter((c) => isFuelPay(c.subCategory ?? c.category, c.note)).map((c) => ({ id: `C${c.id}`, at: c.date, vehicleId: c.vehicleId, amount: Number(c.amount) })),
    ...logi.filter((t) => isFuelPay(t.category, t.note)).map((t) => ({ id: `L${t.id}`, at: t.date, vehicleId: t.vehicleId, amount: Number(t.amount) })),
  ], fills.map((f) => ({ at: f.date, vehicleId: f.vehicleId, amount: Number(f.amount) })));
}

/**
 * Mashinalar yoqilg'i qoldig'i `until` gacha (kirmaydi): `PAY_SINCE` dan beri zapravka − norma sarfi (norma chiziqli: Σkm va
 * Σsoat yetadi). Varaqda — davr boshidagi qoldiq, «Qator qo'shish» da — hozirgi qoldiq. Qaytgani — mashina kartasi bo'yicha
 * hisoblaydigan funksiya (so'rovlar kartalarni o'qish bilan bir vaqtda ketsin).
 */
export async function fuelBalanceAt(vehicleIds: string[], until: Date): Promise<(v: Norms & { id: string }) => number> {
  if (until <= PAY_SINCE || !vehicleIds.length) return () => 0;
  const vehicleId = { in: vehicleIds }, since = { gte: PAY_SINCE, lt: until };
  const entry = { cancelledAt: null, vehicleId, date: since };
  const [fuel, trips, entries, split] = await Promise.all([
    db.fuelLog.groupBy({ by: ["vehicleId", "fuelType"], where: { cancelledAt: null, vehicleId, date: since }, _sum: { liters: true } }),
    db.trip.groupBy({ by: ["vehicleId"], where: { status: "DELIVERED", vehicleId, deliveredAt: since }, _sum: { payKm: true, workHours: true } }),
    db.logisticsEntry.groupBy({ by: ["vehicleId"], where: entry, _sum: { km: true, drumHours: true } }),
    // DT / gazga bo'lingan qatorlar (Excel importi): kuzatiladigan yoqilg'i faqat o'z qismidan sarflanadi
    db.logisticsEntry.groupBy({
      by: ["vehicleId"], where: { ...entry, OR: [{ kmGas: { not: null } }, { drumHoursGas: { not: null } }] },
      _sum: { km: true, drumHours: true, kmGas: true, drumHoursGas: true },
    }),
  ]);
  return (v) => {
    const tr = trackedOf(v.fuelType);
    const given = fuel.filter((f) => f.vehicleId === v.id && kindOfLog(f.fuelType) === tr).reduce((a, f) => a + Number(f._sum.liters ?? 0), 0);
    const t = trips.find((x) => x.vehicleId === v.id), e = entries.find((x) => x.vehicleId === v.id), s = split.find((x) => x.vehicleId === v.id);
    let km = Number(t?._sum.payKm ?? 0) + Number(e?._sum.km ?? 0), h = Number(t?._sum.workHours ?? 0) + Number(e?._sum.drumHours ?? 0);
    // Bo'lingan qatorlarda kuzatiladigan yoqilg'iga faqat o'z qismi: gaz — gazda km/soat, dizel — qolgani (DT)
    if (s) {
      const sKm = Number(s._sum.km ?? 0), sH = Number(s._sum.drumHours ?? 0), gKm = Number(s._sum.kmGas ?? 0), gH = Number(s._sum.drumHoursGas ?? 0);
      if (tr === "gas") { km -= sKm - gKm; h -= sH - gH; } else { km -= gKm; h -= gH; }
    }
    const n = fuelNormOf(v) ?? [0, 0];
    return given - ((km * n[0]) / 100 + h * n[1]);
  };
}

/** Qatorni yig'ish uchun «o'rin»: vaqt bo'yicha tartib, zapravka va xarajat shunga biriktiriladi. */
type Slot = { kind: LedgerKind; id: string; vehicleId: string; sortAt: number };

export async function driverLedger(from: Date, to: Date, opts: { driverId?: string; vehicleId?: string } = {}): Promise<{ rows: LedgerRow[]; total: LedgerTotals; costs: LedgerCost[] }> {
  // Gaz qoldig'i mashina bo'yicha — davrdagi shu mashinalarning hamma qatori kerak (haydovchi filtri keyin)
  const period = { gte: from, lt: to };
  const vf = opts.vehicleId ? { vehicleId: opts.vehicleId } : {};
  // Kassa: mashinasi yozilgani — o'sha mashina varag'ida, mashinasizi — «Mashina yo'q»
  const cashVf = !opts.vehicleId ? {} : { vehicleId: opts.vehicleId === NO_VEHICLE ? null : opts.vehicleId };
  const names = await transportCashNames();
  const [base, entries, fuelLogs, expenses, cashOut, ltx, unlogged] = await Promise.all([
    payTrips({ status: "DELIVERED", deliveredAt: period, ...vf }, 5000),
    db.logisticsEntry.findMany({
      // Mashinasiz qatorlar ham (Realizatsiyadan tushgan, mashinasi hali yozilmagan) — «Mashina yo'q» varag'ida
      where: { cancelledAt: null, date: period, ...(opts.vehicleId ? { vehicleId: opts.vehicleId === NO_VEHICLE ? null : opts.vehicleId } : {}) },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      select: {
        realizationEntryId: true,
        id: true, date: true, createdAt: true, driverId: true, vehicleId: true, trips: true, km: true, drumHours: true, payAmount: true, payType: true, payApprovedAt: true,
        revenue: true, revenueType: true, pickup: true, dropoff: true, cargo: true, note: true, kmGas: true, drumHoursGas: true, driver: { select: { fullName: true } },
      },
    }),
    db.fuelLog.findMany({ where: { cancelledAt: null, date: period, ...vf }, orderBy: { date: "asc" }, select: { id: true, vehicleId: true, tripId: true, entryId: true, date: true, createdAt: true, fuelType: true, liters: true, pricePerL: true, amount: true } }),
    db.transportExpense.findMany({
      where: { cancelledAt: null, kind: { not: "DRIVER_PAY" }, date: period, ...(opts.vehicleId ? { OR: [{ vehicleId: opts.vehicleId }, { trip: { vehicleId: opts.vehicleId } }] } : {}) },
      orderBy: { date: "asc" }, select: { id: true, vehicleId: true, tripId: true, entryId: true, date: true, createdAt: true, kind: true, amount: true, note: true, trip: { select: { vehicleId: true } } },
    }),
    db.cashTransaction.findMany({
      where: { ...cashOutWhere(names), date: period, ...cashVf },
      orderBy: { date: "asc" }, select: { id: true, date: true, createdAt: true, amount: true, category: true, subCategory: true, counterparty: true, note: true, vehicleId: true },
    }),
    // Logistika moliya: mashina xarajati yaratilmagan chiqim (haq to'lovi — Oylikda) va varaqqa tushmaydigan kirim
    db.logisticsTx.findMany({
      where: {
        cancelledAt: null, date: period, ...(opts.vehicleId ? { vehicleId: opts.vehicleId === NO_VEHICLE ? null : opts.vehicleId } : {}),
        OR: [
          LOGI_OUT,
          { type: "INCOME", category: { in: [...EXTRA_INCOME] }, OR: [{ refType: null }, { refType: CASH_LINK_REF }] },
        ],
      },
      orderBy: { date: "asc" },
      select: { id: true, date: true, createdAt: true, type: true, amount: true, category: true, counterparty: true, note: true, vehicleId: true, account: { select: { type: true } } },
    }),
    unloggedFuelPays(from, names),
  ]);
  // Kassa va jurnal yozuvlari: `cost` — xarajatga tushadigan qismi (yoqilg'i to'lovida — faqat zapravka qilib yozilmagani)
  const moneyRows = [
    ...cashOut.map((c) => ({ key: `C${c.id}`, date: c.date, when: opAt(c.date, c.createdAt), vehicleId: c.vehicleId, amount: Number(c.amount), cat: c.subCategory ?? c.category, who: c.counterparty, note: noSerial(c.note) || null, cash: true, income: false, bank: false })),
    ...ltx.map((t) => ({ key: `L${t.id}`, date: t.date, when: opAt(t.date, t.createdAt), vehicleId: t.vehicleId, amount: Number(t.amount), cat: t.category, who: t.counterparty, note: noSerial(t.note) || null, cash: false, income: t.type === "INCOME", bank: t.account?.type === "BANK" })),
  ].map((x) => {
    const fuel = !x.income && isFuelPay(x.cat, x.note);
    return { ...x, fuel, cost: x.income ? 0 : fuel ? unlogged.get(x.key) ?? 0 : x.amount };
  });
  /** Qatorga ta'sir qiladi (zapravkalar bilan to'liq yopilgan yoqilg'i to'lovi — yo'q, uning puli zapravkada) */
  const counts = (x: (typeof moneyRows)[number]) => x.income || x.cost > 0;
  const tripIds = base.map((r) => r.id);
  const extra = tripIds.length ? await db.trip.findMany({
    where: { id: { in: tripIds } },
    select: {
      id: true, vehicleId: true, orderId: true, qtyM3: true, pickupAddress: true, deliveryComment: true, ttn: true, deliveryNoteNo: true,
      order: { select: { deliveryAddress: true, deliveryFee: true, payMethod: true, site: { select: { name: true } }, items: { select: { product: { select: { name: true, unit: true } } } } } },
    },
  }) : [];
  const ex = new Map(extra.map((t) => [t.id, t]));
  // Qator TTN'i (takrorni topish uchun): reys — TTN yoki nakladnoy №, Realizatsiyadan — realizatsiya qatori TTN'i, dispetcher qatori — izohdagi «TTN 744»
  const realIds = entries.flatMap((e) => (e.realizationEntryId ? [e.realizationEntryId] : []));
  const realTtn = new Map((realIds.length ? await db.realizationEntry.findMany({ where: { id: { in: realIds } }, select: { id: true, ttn: true } }) : []).map((x) => [x.id, x.ttn?.trim() || null]));
  const noteTtn = (s: string | null | undefined) => (s ?? "").match(/TTN[\s.:№#-]*(\d{2,})/i)?.[1] ?? null;
  const ttnOf = new Map<string, string>();
  for (const t of extra) { const k = t.ttn?.trim() || (t.deliveryNoteNo != null ? String(t.deliveryNoteNo) : ""); if (k) ttnOf.set(t.id, k); }
  for (const e of entries) { const k = e.realizationEntryId ? realTtn.get(e.realizationEntryId) : noteTtn(`${e.note ?? ""} ${e.dropoff ?? ""} ${e.cargo ?? ""}`); if (k) ttnOf.set(e.id, k); }
  const expVehicle = (e: (typeof expenses)[number]) => e.vehicleId ?? e.trip?.vehicleId ?? null;
  const vehicleIds = [...new Set([
    ...extra.map((t) => t.vehicleId), ...entries.flatMap((e) => (e.vehicleId ? [e.vehicleId] : [])), ...fuelLogs.map((f) => f.vehicleId),
    ...expenses.map(expVehicle).filter((x): x is string => !!x), ...moneyRows.flatMap((x) => (x.vehicleId ? [x.vehicleId] : [])),
  ])];

  const [vehicles, openingOf, prices] = await Promise.all([
    db.vehicle.findMany({ where: { id: { in: vehicleIds } }, select: { id: true, plate: true, fuelType: true, fuelNormL100: true, idleNormPerHour: true, gasNormPer100: true, gasIdlePerHour: true } }),
    fuelBalanceAt(vehicleIds, from),
    // Narx: zapravkalardan (hamma mashina), davr oxirigacha — oxirgi yozuvlar
    db.fuelLog.findMany({ where: { cancelledAt: null, date: { lt: to }, pricePerL: { gt: 0 } }, orderBy: { date: "desc" }, select: { date: true, fuelType: true, pricePerL: true }, take: 5000 }),
  ]);

  // Mashinasiz xarajat (qatori yo'q): kassa, jurnal, transport xarajati
  const looseExp = (e: (typeof expenses)[number]) => !expVehicle(e) && !(e.entryId && entries.some((x) => x.id === e.entryId)) && !(e.tripId && extra.some((t) => t.id === e.tripId));
  if (entries.some((e) => !e.vehicleId) || moneyRows.some((x) => !x.vehicleId && counts(x)) || expenses.some(looseExp)) {
    vehicles.push({ id: NO_VEHICLE, plate: NO_VEHICLE_PLATE, fuelType: null, fuelNormL100: null, idleNormPerHour: null, gasNormPer100: null, gasIdlePerHour: null });
  }
  // Kartada yoqilg'i turi yo'q — qoldiq shu mashina zapravkalari turida (ko'prog'i)
  for (const v of vehicles) {
    if (v.fuelType) continue;
    const gas = fuelLogs.filter((f) => f.vehicleId === v.id && kindOfLog(f.fuelType) === "gas").length;
    if (gas * 2 > fuelLogs.filter((f) => f.vehicleId === v.id).length) v.fuelType = "METHANE";
  }
  const vById = new Map(vehicles.map((v) => [v.id, v]));
  const priceList: Record<Tracked, { at: number; p: number }[]> = { gas: [], dt: [] };
  for (const p of prices.reverse()) priceList[kindOfLog(p.fuelType)].push({ at: p.date.getTime(), p: Number(p.pricePerL) });

  // Dastavka haqi zayavkaning barcha reyslariga hajm ulushida (avtoReport'dagidek)
  const orderIds = [...new Set(extra.map((t) => t.orderId))];
  const orderQty = new Map((orderIds.length
    ? await db.trip.groupBy({ by: ["orderId"], where: { orderId: { in: orderIds }, status: { not: "CANCELLED" } }, _sum: { qtyM3: true }, _count: true })
    : []).map((g) => [g.orderId, { qty: Number(g._sum.qtyM3 ?? 0), n: g._count }]));

  // Davr boshidagi qoldiq
  const balance = new Map(vehicles.map((v) => [v.id, openingOf(v)]));

  // O'rinlar: reyslar va qo'lda qatorlar (qo'lda qator — kun oxirida); qatori yo'q mashinaga — xarajat kunlari
  const slots: Slot[] = [];
  for (const r of base) { const t = ex.get(r.id); if (t) slots.push({ kind: "trip", id: r.id, vehicleId: t.vehicleId, sortAt: r.deliveredAt.getTime() }); }
  for (const e of entries) slots.push({ kind: "entry", id: e.id, vehicleId: e.vehicleId ?? NO_VEHICLE, sortAt: dayEnd(e.date) });
  const hasRows = new Set(slots.map((s) => s.vehicleId));
  const costSlot = (vehicleId: string, at: Date) => {
    const id = `${vehicleId}:${dayKey(at)}`;
    if (!slots.some((s) => s.id === id)) slots.push({ kind: "cost", id, vehicleId, sortAt: dayEnd(at) });
    return id;
  };
  for (const f of fuelLogs) if (!hasRows.has(f.vehicleId)) costSlot(f.vehicleId, f.date);
  for (const e of expenses) { const vid = expVehicle(e); if (vid && !hasRows.has(vid)) costSlot(vid, e.date); }
  // Mashinasiz pul — har doim alohida kunlik «Mashinasiz xarajat» qatori (Realizatsiya/qo'lda qatorga aralashmasin)
  for (const e of expenses) if (looseExp(e)) costSlot(NO_VEHICLE, e.date);
  for (const x of moneyRows) if (counts(x) && !(x.vehicleId && hasRows.has(x.vehicleId))) costSlot(x.vehicleId ?? NO_VEHICLE, x.date);
  slots.sort((a, b) => a.sortAt - b.sortAt);
  const slotIds = new Set(slots.map((s) => s.id));
  const byVehicle = new Map<string, Slot[]>();
  for (const s of slots) { const list = byVehicle.get(s.vehicleId) ?? []; list.push(s); byVehicle.set(s.vehicleId, list); }

  /** Yozuv qaysi qatorga: qo'lda qatori → reysi → shu mashinaning shu vaqtdan keyingi birinchi qatori (bo'lmasa oxirgisi). */
  const target = (vehicleId: string | null, tripId: string | null, entryId: string | null, at: Date): string | null => {
    if (entryId && slotIds.has(entryId)) return entryId;
    if (tripId && slotIds.has(tripId)) return tripId;
    const list = vehicleId ? byVehicle.get(vehicleId) : undefined;
    if (!list?.length) return null;
    return (list.find((s) => s.sortAt >= at.getTime()) ?? list[list.length - 1]!).id;
  };
  const refuelOf = new Map<string, number>();
  const refuelSumOf = new Map<string, number>();
  const refsOf = new Map<string, LedgerRefs>();
  const refs = (id: string) => { let x = refsOf.get(id); if (!x) refsOf.set(id, (x = { fuel: [], repair: [], parts: [], vulc: [], other: [] })); return x; };
  // Qo'lda qatorning o'z zapravka/xarajati (entryId bilan) — tahrirda transporti o'zgarmaydi
  const ownCosts = new Set<string>();
  /** Kassa/jurnal: qatorga tushgan chiqim (`open` — shundan yozilmagan yoqilg'i), usluga kirimi va izohi */
  const outOf = new Map<string, { ext: number; open: number; svcCash: number; svcBank: number; notes: string[] }>();
  const out = (id: string) => { let x = outOf.get(id); if (!x) outOf.set(id, (x = { ext: 0, open: 0, svcCash: 0, svcBank: 0, notes: [] })); return x; };
  // Yoqilg'i puli — qatordagi hamma zapravka (litr × narx); Zapravka ustuni va qoldiq — faqat kuzatiladigan turi
  const fuelCostOf = new Map<string, number>();
  const costs: LedgerCost[] = [];
  for (const f of fuelLogs) {
    const id = target(f.vehicleId, f.tripId, f.entryId, f.date); if (!id) continue;
    fuelCostOf.set(id, (fuelCostOf.get(id) ?? 0) + Number(f.amount));
    costs.push({ key: `F${f.id}`, date: f.date, when: opAt(f.date, f.createdAt), vehicleId: f.vehicleId, cost: Number(f.amount), amount: Number(f.amount), fuel: true, cat: FUEL_TYPE[f.fuelType], who: null, note: null });
    const v = vById.get(f.vehicleId);
    if (!v || kindOfLog(f.fuelType) !== trackedOf(v.fuelType)) {
      // Boshqa turdagi yoqilg'i (masalan metan mashinaga dizel) Zapravka ustunida yo'q — puli qayerdanligi izohda ko'rinsin
      out(id).notes.push(`${FUEL_TYPE[f.fuelType]} ${fmtNum(Number(f.liters), 1)} ${kindOfLog(f.fuelType) === "gas" ? "m³" : "l"} × ${fmtNum(Number(f.pricePerL), 0)} = ${fmtNum(Number(f.amount), 0)}`);
      continue;
    }
    refuelOf.set(id, (refuelOf.get(id) ?? 0) + Number(f.liters));
    refuelSumOf.set(id, (refuelSumOf.get(id) ?? 0) + Number(f.amount));
    refs(id).fuel.push(f.id);
    if (f.entryId === id) ownCosts.add(id);
  }
  const looseId = (at: Date) => `${NO_VEHICLE}:${dayKey(at)}`;
  for (const m of moneyRows) {
    if (!m.income) costs.push({ key: m.key, date: m.date, when: m.when, vehicleId: m.vehicleId, cost: m.cost, amount: m.amount, fuel: m.fuel, cat: m.cat, who: m.who, note: m.note });
    const id = m.vehicleId ? target(m.vehicleId, null, null, m.date) : counts(m) ? looseId(m.date) : null; if (!id) continue;
    const x = out(id);
    if (m.income) { if (m.bank) x.svcBank += m.amount; else x.svcCash += m.amount; }
    else { x.ext += m.cost; if (m.fuel) x.open += m.cost; }
    const label = [m.cat, m.who, m.cash ? m.note : null].filter(Boolean).join(", ");
    const part = !m.fuel ? "" : m.cost <= 0 ? " — zapravka puliga kiradi" : m.cost < m.amount ? ` — zapravka qilib yozilmagani ${fmtNum(m.cost, 0)}` : " — zapravka yozilmagan";
    x.notes.push(`${m.cash ? "Kassa" : `Jurnal ${m.when}`}: ${label} ${m.income ? "+" : ""}${fmtNum(m.amount, 0)}${part}`);
  }

  const expOf = new Map<string, { repair: number; parts: number; vulc: number; other: number; notes: string[] }>();
  for (const e of expenses) {
    const id = looseExp(e) ? looseId(e.date) : target(expVehicle(e), e.tripId, e.entryId, e.date); if (!id) continue;
    const x = expOf.get(id) ?? { repair: 0, parts: 0, vulc: 0, other: 0, notes: [] };
    const a = Number(e.amount);
    const cat = isVulc(e.note) ? "vulc" : e.kind === "REPAIR" ? "repair" : e.kind === "PARTS" ? "parts" : "other";
    x[cat] += a;
    costs.push({ key: `X${e.id}`, date: e.date, when: opAt(e.date, e.createdAt), vehicleId: expVehicle(e), cost: a, amount: a, fuel: false, cat: cat === "vulc" ? "Vulkanizator" : EXPENSE_KIND[e.kind], who: null, note: noSerial(e.note) || null });
    refs(id)[cat].push(e.id);
    if (e.entryId === id) ownCosts.add(id);
    // Qo'lda qatorning o'z xarajati izohi qatorning o'zida bor — takrorlanmasin
    if (e.note && !e.entryId) x.notes.push(e.note);
    expOf.set(id, x);
  }

  const tripRow = new Map(base.map((r) => [r.id, r]));
  const entryRow = new Map(entries.map((e) => [e.id, e]));
  const all: LedgerRow[] = [];
  for (const s of slots) {
    const v = vById.get(s.vehicleId); if (!v) continue;
    const tracked = trackedOf(v.fuelType);
    const dual = v.fuelType === "DIESEL_METHANE";
    const e = expOf.get(s.id) ?? { repair: 0, parts: 0, vulc: 0, other: 0, notes: [] };

    // Qator turiga qarab: km, soat, haq, daromad va matnlar
    let row: Omit<LedgerRow, "unit" | "balBefore" | "refuel" | "use" | "drumUse" | "balAfter" | "useExtra" | "fuelSum" | "fuelPriceMissing" | "repair" | "parts" | "vulc" | "other" | "fuelCost" | "extCost" | "fuelOpen" | "total" | "profit" | "refs" | "refuelPrice" | "ownCosts" | "partial" | "dup">;
    let use: number | null, useExtra: number | null;
    /** Baraban sarfi uchun soat: kuzatiladigan yoqilg'ida ishlagan qismi (bo'lingan qatorda) */
    let drumH: number | null | undefined;
    if (s.kind === "trip") {
      const r = tripRow.get(s.id)!, t = ex.get(s.id)!;
      // payTrips: fuelNorm — asosiy norma (metan m³ yoki dizel l), gasNorm — «Dizel + metan» dagi metan
      use = dual ? r.gasNorm : r.fuelNorm;
      useExtra = dual ? r.fuelNorm : null;
      const oq = orderQty.get(t.orderId);
      const fee = Number(t.order.deliveryFee ?? 0);
      const revenue = fee > 0 && oq ? (oq.qty > 0 ? (fee * Number(t.qtyM3)) / oq.qty : fee / oq.n) : 0;
      const pm = t.order.payMethod;
      const names = [...new Set(t.order.items.map((i) => i.product.name))];
      const unit = t.order.items[0]?.product.unit === "m3" ? "m³" : t.order.items[0]?.product.unit ?? "";
      const hr = r.deliveredAt.getHours();
      row = {
        kind: "trip", id: r.id, at: r.deliveredAt, when: dateTime(r.deliveredAt), createdAt: null, driverId: r.driverId, driver: r.driver, vehicleId: t.vehicleId, plate: r.plate,
        pickup: t.pickupAddress?.trim() || "Zavod", dropoff: t.order.site?.name ?? r.customer, address: t.order.deliveryAddress || null,
        cargo: `${names.join(", ") || "—"} · ${fmtNum(Number(t.qtyM3), 2)} ${unit}`.trim(),
        trips: 1, km: r.km, workHours: r.workHours, kmGas: null, hoursGas: null,
        pay: r.amount ?? r.suggested, amount: r.amount, suggestText: r.suggestText, payType: r.payType, approvedAt: r.approvedAt,
        revBank: pm === "BANK" ? revenue : 0, revCash: pm === "CASH" ? revenue : 0, revDebt: pm ? 0 : revenue, svcBank: 0, svcCash: 0, revOther: 0, revenue: r2(revenue),
        remarks: [hr >= 20 || hr < 6 ? `Tun ${String(hr).padStart(2, "0")}:${String(r.deliveredAt.getMinutes()).padStart(2, "0")}` : null, r.note, t.deliveryComment, ...e.notes].filter((x): x is string => !!x),
        src: { pickup: t.pickupAddress?.trim() || null, dropoff: null, cargo: null, note: t.deliveryComment, revenueType: null, priced: !!r.pricedAt, suggested: r.suggested },
        realId: null,
      };
    } else if (s.kind === "entry") {
      const q = entryRow.get(s.id)!;
      const km = Number(q.km ?? 0), hours = q.drumHours != null ? Number(q.drumHours) : null;
      const split = q.kmGas != null || q.drumHoursGas != null;
      const gKm = split ? Math.min(km, Number(q.kmGas ?? 0)) : 0, gH = split ? Math.min(hours ?? 0, Number(q.drumHoursGas ?? 0)) : 0;
      // Bo'lingan qatorda (Excel importi — DT / gaz alohida) kuzatiladigan yoqilg'idan faqat o'z qismi ketadi
      use = fuelUse(fuelNormOf(v), tracked === "gas", { km, hours, kmGas: split ? gKm : null, hoursGas: split ? gH : null });
      if (split) drumH = hours == null ? null : tracked === "gas" ? gH : hours - gH;
      // «Dizel + metan» dagi dizel — faqat summaga: bo'linmaganda butun yo'l, bo'linganda DT qismi (bor bo'lsa)
      const dKm = km - gKm, dH = (hours ?? 0) - gH;
      useExtra = dual && (!split || dKm > 0 || dH > 0) ? tripFuelNorm(v, dKm, dH) : null;
      const rev = Number(q.revenue ?? 0), pay = Number(q.payAmount ?? 0);
      row = {
        kind: "entry", id: q.id, at: q.date, when: opAt(q.date, q.createdAt), createdAt: q.createdAt, driverId: q.driverId, driver: q.driver?.fullName ?? null, vehicleId: v.id, plate: v.plate,
        pickup: q.pickup || "—", dropoff: q.dropoff || q.note, address: null, cargo: q.cargo || "—",
        trips: q.trips, km, workHours: hours, kmGas: split ? gKm : null, hoursGas: split && hours != null ? gH : null,
        pay, amount: pay > 0 ? pay : null, suggestText: null, payType: q.payType, approvedAt: q.payApprovedAt,
        // Turi yozilmagan eski qator — «Obyekt» (avvalgi qoida)
        revBank: q.revenueType === "BANK" ? rev : 0, revCash: q.revenueType === "CASH" ? rev : 0, revDebt: 0,
        svcBank: q.revenueType === "SERVICE_BANK" ? rev : 0, svcCash: q.revenueType === "SERVICE_CASH" ? rev : 0,
        revOther: q.revenueType === "OBJECT" || !q.revenueType ? rev : 0, revenue: rev,
        // Izoh yozilmagan qatorda `note` = «yuklash → tushirish» (logistics-entry) — takrorlanmasin
        remarks: [q.dropoff && q.note !== [q.pickup, q.dropoff].filter(Boolean).join(" → ") ? q.note : null, ...e.notes].filter((x): x is string => !!x),
        src: { pickup: q.pickup, dropoff: q.dropoff, cargo: q.cargo, note: q.note, revenueType: q.revenueType, priced: pay > 0, suggested: null },
        realId: q.realizationEntryId,
      };
    } else {
      const at = new Date(s.sortAt - DAY + 1000);
      use = null; useExtra = null;
      row = {
        kind: "cost", id: s.id, at, when: date(at), createdAt: null, driverId: null, driver: null, vehicleId: v.id, plate: v.plate,
        pickup: "—", dropoff: v.id === NO_VEHICLE ? "Mashinasiz xarajat" : "Reyssiz kun", address: null, cargo: "—", trips: 0, km: 0, workHours: null, kmGas: null, hoursGas: null,
        pay: 0, amount: null, suggestText: null, payType: null, approvedAt: null,
        revBank: 0, revCash: 0, revDebt: 0, svcBank: 0, svcCash: 0, revOther: 0, revenue: 0, remarks: e.notes,
        src: { pickup: null, dropoff: null, cargo: null, note: null, revenueType: null, priced: false, suggested: null },
        realId: null,
      };
    }

    const at = row.at.getTime();
    const pMain = priceAt(priceList[tracked], at), pDt = dual ? priceAt(priceList.dt, at) : null;
    const fuelSum = (use != null && pMain != null ? use * pMain : 0) + (useExtra != null && pDt != null ? useExtra * pDt : 0);
    const idle = idleOf(v);
    const dh = drumH === undefined ? row.workHours : drumH;
    const drumUse = dh != null && idle > 0 ? dh * idle : null;
    const balBefore = balance.get(v.id) ?? 0;
    const refuel = refuelOf.get(s.id) ?? 0;
    const balAfter = balBefore + refuel - (use ?? 0);
    balance.set(v.id, balAfter);
    // Yoqilg'i normasi (fuelSum) xarajat emas — faqat nazorat ustuni (2026-11-26); yoqilg'i puli — qatordagi zapravkalar (`fuelCost`)
    const o = outOf.get(s.id);
    if (o) {
      row.svcCash = r2(row.svcCash + o.svcCash); row.svcBank = r2(row.svcBank + o.svcBank); row.revenue = r2(row.revenue + o.svcCash + o.svcBank);
      row.remarks.push(...o.notes);
    }
    const fuelCost = r2(fuelCostOf.get(s.id) ?? 0), extCost = r2(o?.ext ?? 0);
    const total = row.pay + e.repair + e.parts + e.vulc + e.other + fuelCost + extCost;

    all.push({
      ...row,
      // Avto izohlardagi hujjat raqamlari («MX-… · Ta'mir») ko'rsatilmaydi — qatorda sana va vaqt bor
      remarks: row.remarks.map(noSerial).filter(Boolean),
      unit: tracked === "gas" ? "m³" : "l",
      balBefore: r1(balBefore), refuel: r1(refuel), use: use != null ? r1(use) : null, drumUse: drumUse != null ? r1(drumUse) : null, balAfter: r1(balAfter),
      useExtra: useExtra != null ? r1(useExtra) : null,
      fuelSum: r2(fuelSum), fuelPriceMissing: (use != null && pMain == null) || (useExtra != null && pDt == null),
      repair: e.repair, parts: e.parts, vulc: e.vulc, other: e.other, fuelCost, extCost, fuelOpen: r2(o?.open ?? 0), total: r2(total), profit: r2(row.revenue - total),
      refs: refsOf.get(s.id) ?? { fuel: [], repair: [], parts: [], vulc: [], other: [] },
      refuelPrice: refuel > 0 ? r2((refuelSumOf.get(s.id) ?? 0) / refuel) : null, ownCosts: ownCosts.has(s.id),
      partial: row.kind === "cost" ? [] : [
        row.vehicleId === NO_VEHICLE ? "mashina" : null, !row.driverId ? "haydovchi" : null, !(row.km > 0) ? "km" : null, !(row.pay > 0) ? "haq" : null,
      ].filter((x): x is string => !!x),
      dup: null,
    });
  }
  // Ehtimoliy takror: Realizatsiyadan tushgan qator va shu kun, shu mashinadagi boshqa ish (reys yoki qo'lda qator) — bir ish
  // ikki joyda yozilgan bo'lishi mumkin. Ikkalasiga ham belgi; dispetcher keraksizini bekor qiladi.
  // Belgida ikkinchi qator nima va soati («reys 14:32»); boshqa mashinaniki bo'lsa — davlat raqami ham
  const twin = (o: LedgerRow, r: LedgerRow) => [o.kind === "trip" ? "reys" : "qo'lda qator", o.when.split(" ")[1], o.vehicleId !== r.vehicleId ? `(${o.plate})` : null].filter(Boolean).join(" ");
  const byDay = new Map<string, LedgerRow[]>();
  for (const r of all) {
    if (r.kind === "cost" || r.vehicleId === NO_VEHICLE) continue;
    const k = `${r.vehicleId}|${dayKey(r.at)}`;
    byDay.set(k, [...(byDay.get(k) ?? []), r]);
  }
  for (const list of byDay.values()) {
    const real = list.filter((r) => r.realId), other = list.filter((r) => !r.realId);
    if (!real.length || !other.length) continue;
    for (const r of real) r.dup = other.map((o) => twin(o, r)).join(", ");
    for (const o of other) o.dup = real.map((r) => twin(r, o)).join(", ");
  }
  // Bitta TTN (shu kun) ikki faol qatorda — bitta reys ikki marta yozilgan: ikkalasiga «Dublikat» (mashinasi yozilmagani ham)
  const byTtn = new Map<string, LedgerRow[]>();
  for (const r of all) {
    const t = r.kind === "cost" ? undefined : ttnOf.get(r.id);
    if (!t) continue;
    const k = `${dayKey(r.at)}|${t}`;
    byTtn.set(k, [...(byTtn.get(k) ?? []), r]);
  }
  for (const list of byTtn.values()) {
    if (list.length < 2) continue;
    for (const r of list) r.dup = [...new Set([...(r.dup ? r.dup.split(", ") : []), ...list.filter((o) => o !== r).map((o) => twin(o, r))])].join(", ");
  }

  const rows = opts.driverId ? all.filter((r) => r.driverId === opts.driverId) : all;
  return { rows, total: ledgerTotals(rows), costs };
}

/** Transport bo'yicha yoqilg'i qoldig'i davrda: oy boshidagi, zapravka, norma sarfi, oxirgi qatordan keyingi. */
export type FuelBalance = { vehicleId: string; plate: string; unit: string; drivers: string[]; trips: number; opening: number; refuel: number; use: number; closing: number };

/** `driverLedger` qatorlaridan (filtrsiz — qoldiq butun mashina bo'yicha) transport kesimi. */
export function fuelBalances(rows: LedgerRow[]): FuelBalance[] {
  const out = new Map<string, FuelBalance>();
  for (const r of rows) {
    let b = out.get(r.vehicleId);
    if (!b) { b = { vehicleId: r.vehicleId, plate: r.plate, unit: r.unit, drivers: [], trips: 0, opening: r.balBefore, refuel: 0, use: 0, closing: r.balBefore }; out.set(r.vehicleId, b); }
    b.trips += r.trips; b.refuel = r1(b.refuel + r.refuel); b.use = r1(b.use + (r.use ?? 0)); b.closing = r.balAfter;
    if (r.driver && !b.drivers.includes(r.driver)) b.drivers.push(r.driver);
  }
  return [...out.values()].sort((a, b) => a.plate.localeCompare(b.plate));
}
