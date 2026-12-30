import { db } from "@/lib/db";
import { txSign } from "@/lib/cash-tx";
import { goLiveDate } from "@/lib/bi/core";
import { PAID_IMPORT_TOKEN, payablesSince, unpaidReceipts } from "@/lib/receipt-payables";
import { receiptTotal } from "@/lib/receipt-vat";
import { supplierOpeningDues } from "@/lib/opening-balances";
import type { PnlLine } from "@/generated/prisma";
import { loadCategories, makeResolver } from "./categories";
import { pnlReport } from "./pnl";
import { supplierPositions } from "./balance";
import { sheetLine } from "./sheet-lines";
import { addMonths, monthKeyOf, monthLabel } from "./period";
import { r2 } from "./rows";
import { monthTitle } from "@/lib/davomat";
import { withPlanLeft } from "@/lib/debt-promises";
import { fmtNum } from "@/lib/format";

/**
 * To'lov kalendari — bugundan 30 kun oldinga har kun pul qoldig'i prognozi («Insof 2026» → «To'lov kalendari»):
 *
 *   KIRIM   odatiy tushum = oxirgi 30 kun (yoki tizimga o'tgandan beri) o'rtacha kunlik tushum × reja koeffitsiyenti
 *           (mijoz to'lovlari + joriy faoliyat kirimlari; kredit olish kabi moliyaviy kirim kirmaydi)
 *           va'da qilingan = zayavka bosh to'lovi so'rovlari (PaymentRequest, muddati bo'yicha) + qo'lda kiritilgan kirimlar
 *   CHIQIM  ta'minotchilar = to'lanmagan kirim hujjati (kirim sanasi + to'lov muddati), boshlang'ich qarz,
 *           moliya tasdig'ini kutayotgan ta'minot zayavkalari (kerak bo'lgan sana)
 *           majburiy = doimiy oylik to'lovlar (o'z kunida) + qo'lda kiritilgan bir martalik chiqimlar
 *           kundalik = oxirgi 30 kun o'rtacha kunlik xarajat (zavod, transport, ofis…): xom-ashyo, soliq, kredit,
 *           divident, loyiha va doimiy to'lovlar kategoriyalari kirmaydi (ular yuqorida alohida). Har qatorni
 *           «hisobga olinmasin» yoki «rejaga qarab o'zgaradi» (× reja koeffitsiyenti) qilish mumkin (`cashDailyFlags`)
 *           yangi xom-ashyo = oxirgi 30 kun kelgan mol (kirim hujjatlari, QQS bilan) o'rtachasi × reja koeffitsiyenti —
 *           bugun kelgan mol to'lov muddatidan keyin to'lanadi, shuning uchun muddat o'tgan kundan boshlab
 *           divident = shu oy limiti qoldig'i oy oxirigacha teng bo'lib; keyingi oydan — oylik limit ÷ oy kunlari
 *           ta'minotchi bilan sana kelishilsa — shu summa uning hujjat qarzidan ayiriladi (`coverByPromises`), ikki marta sanalmaydi
 * Mijoz / ta'minotchi rejasi unga kelgan to'lovga kamayadi, qayerdan kiritilganidan qat'i nazar (`lib/debt-promises.ts` → `coverPlans`).
 * Muddati o'tgan narsa bugungi kunga tushadi. Bugungi kun prognozidan bugun allaqachon tushgan/chiqqani ayiriladi.
 */
export const CAL_DAYS = 30;
const DAY = 86_400_000;

/** `DEBT_IN` / `DEBT_OUT` — debitorka / kreditorkada (akt sverka yonida) kiritilgan to'lov sanasi; hisobda PLANNED_IN / PLANNED_OUT bilan bir xil. */
export type CalKind = "SUPPLIER" | "SUPPLY" | "RECURRING" | "PLANNED_OUT" | "PLANNED_IN" | "PREPAY" | "DEBT_IN" | "DEBT_OUT";
export const CAL_KIND_LABEL: Record<CalKind, string> = {
  SUPPLIER: "Ta'minotchi", SUPPLY: "Ta'minot zayavkasi", RECURRING: "Majburiy", PLANNED_OUT: "Rejalashtirilgan", PLANNED_IN: "Va'da qilingan", PREPAY: "Zayavka avansi",
  DEBT_IN: "Debitorka", DEBT_OUT: "Kreditorka",
};
const OUT_KINDS: CalKind[] = ["SUPPLIER", "SUPPLY", "RECURRING", "PLANNED_OUT", "DEBT_OUT"];
/** Debitorka / kreditorkada sana bilan kiritilgan ochiq to'lov (30 kundan keyingisi ham). `late` — necha kun o'tdi (musbat — muddati o'tgan). */
export type DebtDate = { id: string; who: "customer" | "supplier"; partyId: string; name: string; date: Date; amount: number; note: string | null; late: number; href: string };

/** Kalendardan «To'landi» bilan yopiladigan reja: doimiy to'lovning bir oyi (`refId` = `<id>:YYYY-MM`) yoki bir martalik reja. */
export type CalRef = { refType: "RecurringPayment" | "PlannedFlow"; refId: string; category: string | null; type: "INCOME" | "EXPENSE" };
/** `date` — kalendardagi kuni (muddati o'tgani bugunga qo'yiladi), `due` — asl muddati. */
export type CalItem = { day: number; date: Date; due: Date; kind: CalKind; who: string; what: string; amount: number; overdue: boolean; href?: string; ref?: CalRef;
  /** Mijoz / ta'minotchi (bor bo'lsa) va boshlang'ich qarz belgisi — To'lov grafigi (`payment-grid.ts`) qatorlarni shu bo'yicha yig'adi */
  partyId?: string; opening?: boolean;
  /** Reja: asl summasi va undan to'langani (`amount` — qolgani) */
  full?: number; paid?: number };
/** Oy reja ↔ fakt qatori: `plan` — oyga reja, `fact` — oy boshidan bugungacha, `left` — qolgani (manfiy emas). */
export type PlanFactRow = { key: string; label: string; flow: "in" | "out"; plan: number; fact: number; left: number; hint?: string };
export const recurringRef = (id: string, d: Date) => `${id}:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export type CalDay = { date: Date; inForecast: number; inPromised: number; outSupplier: number; outMandatory: number; outDaily: number; outMaterials: number; outDividend: number; net: number; balance: number };
export type SupplierDue = { supplierId: string; name: string; termDays: number; debt: number; overdue: number; due30: number; later: number };
/** Kundalik xarajat qatori: `perDay` — kalendarga tushadigani (o'chirilgan bo'lsa 0, «rejaga qarab» bo'lsa × koeffitsiyent). */
export type DailyRow = { category: string; sum: number; avg: number; perDay: number; off: boolean; scaled: boolean };
export type DailyFlags = Record<string, { off?: boolean; scaled?: boolean }>;
/** «Rejaga qarab o'zgaradi» — sukut bo'yicha ishlab chiqarish hajmiga bog'liq qatorlar (jadvaldagidek). */
export const SCALED_BY_DEFAULT = new Set(["Zavod xarajatlari", "Avtotransport"]);
/** Ta'minotchi shu oy: oy boshidagi qarz, to'langani, kelgan mol, hozirgi qarz (manfiy — avans), muddati o'tgan. */
export type SupplierMonthRow = { supplierId: string; name: string; open: number; paid: number; arrived: number; now: number; overdue: number };

export type CashCalendar = {
  today: Date; start: number; days: CalDay[]; items: CalItem[];
  /** `journal` — kassa va bank jurnali bo'yicha; `start` undan farq qilsa — foydalanuvchi haqiqiy qoldiqni yozgan */
  journal: number;
  min: { balance: number; date: Date }; totals: { inForecast: number; inPromised: number; outSupplier: number; outMandatory: number; outDaily: number; outMaterials: number; outDividend: number; net: number };
  perDayIn: number; perDayOut: number; perDayMaterials: number; histDays: number; factor: number; termDays: number; dailyRows: DailyRow[]; suppliers: SupplierDue[];
  /** Muddati o'tgan to'lovlarimiz va yaqin 7 kunda to'lanadigani (ta'minotchi + majburiy) */
  overdueOut: number; next7Out: number;
  dividend: { month: string; profit: number; pct: number; limit: number; taken: number; left: number; prevTaken: number };
  /** Eng kam qoldiq chegarasi (0 — yo'q) va prognoz birinchi marta undan pastga tushadigan kun */
  minBalance: number; belowMin: { date: Date; balance: number } | null;
  /** Joriy oy: reja ↔ fakt (oy boshidan bugungacha) */
  planFact: { month: string; dayShare: number; rows: PlanFactRow[] };
  /** Debitorka / kreditorkada sana kiritilgan ochiq to'lovlar (sana bo'yicha) */
  debtDates: DebtDate[];
};

export const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

/** Doimiy to'lov sanalari [from, to) oralig'ida: kun oyning oxiridan katta bo'lsa — oyning oxirgi kuni. */
export function recurringDates(dayOfMonth: number, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let y = from.getFullYear(), m = from.getMonth(); new Date(y, m, 1) < to; m++) {
    if (m > 11) { m = 0; y++; }
    const d = new Date(y, m, Math.min(Math.max(1, dayOfMonth), daysInMonth(y, m)));
    if (d >= from && d < to) out.push(d);
  }
  return out;
}

/** Kundalik xarajatga kiradigan PNL qatorlari — qolganlari (xom-ashyo, soliq, kredit, divident, loyiha) alohida yoki prognozga kirmaydi. */
const DAILY_LINES = new Set<PnlLine>(["PRODUCTION", "PAYROLL", "TRANSPORT", "ADMIN", "COMMERCIAL"]);

/** `days` — necha kun oldinga (sukut `CAL_DAYS`); `beyond` — oraliqdan keyingi to'lovlar ham ro'yxatda (`day` = `days`), kunlar hisobiga kirmaydi. */
export async function cashCalendar(now: Date = new Date(), opts: { start?: number; days?: number; beyond?: boolean } = {}): Promise<CashCalendar> {
  const today = startOfDay(now), calDays = opts.days ?? CAL_DAYS, end = addDays(today, calDays), tomorrow = addDays(today, 1);
  const live = await goLiveDate();
  const histFrom = live && live > addDays(today, -30) ? live : addDays(today, -30);
  const histDays = Math.max(1, Math.round((today.getTime() - histFrom.getTime()) / DAY));
  const curMonth = monthKeyOf(today), prevMonth = addMonths(curMonth, -1);

  const [settings, nodes, txBal, payBal, histTx, histPay, todayTx, todayPay, recurring, plannedAll, prepay, unpaidDocs, openingDocs, supply, suppliers, prevPnl, divTx, histRec, positions] = await Promise.all([
    db.companySettings.findUnique({ where: { id: "main" }, select: { supplierPaymentDays: true, cashPlanFactor: true, dividendPct: true, cashDailyFlags: true, cashMinBalance: true } }),
    loadCategories(),
    db.cashTransaction.groupBy({ by: ["cashAccountId", "type"], where: { cancelledAt: null }, _sum: { amount: true } }),
    db.payment.aggregate({ _sum: { amount: true } }),
    db.cashTransaction.findMany({ where: { cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: histFrom, lt: today } }, select: { type: true, amount: true, category: true, subCategory: true, refType: true } }),
    db.payment.aggregate({ where: { date: { gte: histFrom, lt: today } }, _sum: { amount: true } }),
    db.cashTransaction.findMany({ where: { cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: today, lt: tomorrow } }, select: { type: true, amount: true, category: true, subCategory: true, refType: true } }),
    db.payment.aggregate({ where: { date: { gte: today, lt: tomorrow } }, _sum: { amount: true } }),
    db.recurringPayment.findMany({ where: { isActive: true, cancelledAt: null }, orderBy: { dayOfMonth: "asc" } }),
    db.plannedFlow.findMany({ where: { status: "PLANNED" }, orderBy: { date: "asc" }, include: { customer: { select: { name: true } }, supplier: { select: { name: true } } } }),
    db.paymentRequest.findMany({ where: { status: { in: ["PENDING", "PARTIAL"] }, ...(opts.beyond ? {} : { dueDate: { lt: end } }) }, select: { id: true, docNo: true, amount: true, received: true, dueDate: true, customerId: true, customer: { select: { name: true } } } }),
    unpaidReceipts(),
    supplierOpeningDues(),
    db.supplyRequest.findMany({ where: { status: "APPROVED" }, select: { id: true, docNo: true, needBy: true, deliveryCost: true, supplierId: true, supplier: { select: { name: true } }, items: { select: { qty: true, price: true } } } }),
    db.supplier.findMany({ select: { id: true, name: true, paymentTermDays: true } }),
    pnlReport([prevMonth], "accrual"),
    db.cashTransaction.findMany({ where: { type: { in: ["INCOME", "EXPENSE"] }, cancelledAt: null, date: { gte: new Date(today.getFullYear(), today.getMonth() - 1, 1), lt: tomorrow } }, select: { type: true, date: true, amount: true, category: true, subCategory: true } }),
    db.goodsReceiptItem.findMany({ where: { receipt: { cancelledAt: null, date: { gte: histFrom, lt: today } } }, select: { qty: true, price: true, vatAmount: true, deliveryCost: true } }),
    supplierPositions(tomorrow),
  ]);
  const planned = await withPlanLeft(plannedAll);
  const resolve = makeResolver(nodes);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const [monthTx, monthPay, monthPlanned] = await Promise.all([
    db.cashTransaction.findMany({ where: { cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: monthStart, lt: tomorrow } }, select: { type: true, amount: true, category: true, subCategory: true, refType: true, refId: true, supplierId: true } }),
    db.payment.aggregate({ where: { date: { gte: monthStart, lt: tomorrow } }, _sum: { amount: true } }),
    db.plannedFlow.findMany({ where: { status: { in: ["PLANNED", "DONE"] }, date: { gte: monthStart, lt: new Date(today.getFullYear(), today.getMonth() + 1, 1) } }, select: { id: true, type: true, amount: true, status: true } }),
  ]);
  // Doimiy to'lovning qaysi oylari kalendardan «To'landi» bilan yopilgan
  const recPaid = new Set(monthTx.filter((t) => t.refType === "RecurringPayment" && t.refId).map((t) => t.refId!));
  const later = await db.cashTransaction.findMany({ where: { cancelledAt: null, refType: "RecurringPayment", date: { gte: tomorrow } }, select: { refId: true } });
  for (const t of later) if (t.refId) recPaid.add(t.refId);
  // Ta'minotchi qarzi — Balans bilan bir ta'rif: hujjatlar (boshlang'ich qarz + to'lanmagan kirimlar) yig'indisi sof qoldiqdan
  // (`supplierPositions`) oshmaydi. Kirimga bog'lanmagan to'lov / avans eng eski hujjatlardan (FIFO) yopiladi.
  const { unpaid, openings } = capByPosition(unpaidDocs, openingDocs, positions);
  const defTerm = settings?.supplierPaymentDays ?? 7;
  const factor = Number(settings?.cashPlanFactor ?? 1);
  const recurringCats = new Set(recurring.map((r) => resolve(r.category)?.top.id).filter(Boolean));
  const flags = (settings?.cashDailyFlags ?? {}) as DailyFlags;

  // ── Hozirgi pul (barcha hisoblar); foydalanuvchi haqiqiy qoldiqni yozsa — o'sha ──
  const journal = r2(txBal.reduce((s, g) => s + txSign(g.type) * Number(g._sum.amount ?? 0), 0) + Number(payBal._sum.amount ?? 0));
  const start = opts.start !== undefined && Number.isFinite(opts.start) ? r2(opts.start) : journal;

  // ── O'rtacha kunlik tushum va kundalik xarajat ──
  const isOperatingIn = (t: { category: string; subCategory: string | null }) => { const r = resolve(t.category, t.subCategory); return !r || r.top.flow === "OPERATING"; };
  const dailyCat = (t: { category: string; subCategory: string | null; refType: string | null }) => {
    if (t.refType === "GoodsReceipt" || t.refType === "SupplyRequest") return null; // ta'minotchi to'lovi — alohida qator
    const r = resolve(t.category, t.subCategory);
    if (!r) return t.category; // aniqlanmagan — ehtiyot uchun kundalikka
    if (!DAILY_LINES.has(r.top.pnlLine) || recurringCats.has(r.top.id)) return null;
    return sheetLine(r.top.name, r.sub?.name);
  };
  const sumIn = (rows: typeof histTx) => rows.filter((t) => t.type === "INCOME" && isOperatingIn(t)).reduce((s, t) => s + Number(t.amount), 0);
  const perDayIn = r2(((Number(histPay._sum.amount ?? 0) + sumIn(histTx)) / histDays) * factor);
  const dailyMap = new Map<string, number>();
  for (const t of histTx) { if (t.type !== "EXPENSE") continue; const c = dailyCat(t); if (c) dailyMap.set(c, (dailyMap.get(c) ?? 0) + Number(t.amount)); }
  const dailyRows: DailyRow[] = [...dailyMap.entries()].map(([category, s]) => {
    const f = flags[category] ?? {};
    const off = !!f.off, scaled = f.scaled ?? SCALED_BY_DEFAULT.has(category), avg = r2(s / histDays);
    return { category, sum: r2(s), avg, perDay: off ? 0 : r2(scaled ? avg * factor : avg), off, scaled };
  }).sort((a, b) => b.sum - a.sum);
  const perDayOut = r2(dailyRows.reduce((s, r) => s + r.perDay, 0));
  const offDaily = new Set(dailyRows.filter((r) => r.off).map((r) => r.category));
  const inToday = Number(todayPay._sum.amount ?? 0) + sumIn(todayTx);
  const outTodayDaily = todayTx.filter((t) => { if (t.type !== "EXPENSE") return false; const c = dailyCat(t); return !!c && !offDaily.has(c); }).reduce((s, t) => s + Number(t.amount), 0);
  const perDayMaterials = r2((receiptTotal(histRec) / histDays) * factor);

  // ── Ro'yxat: kunlarga taqsimlanadigan aniq summalar ──
  const items: CalItem[] = [];
  const dayIdx = (d: Date) => Math.max(0, Math.floor((startOfDay(d).getTime() - today.getTime()) / DAY));
  const push = (date: Date, kind: CalKind, who: string, what: string, amount: number, href?: string, ref?: CalRef, extra?: Pick<CalItem, "partyId" | "opening" | "full" | "paid">) => {
    if (!(amount > 0.004)) return;
    const overdue = startOfDay(date) < today;
    const d = overdue ? today : startOfDay(date);
    if (d >= end && !opts.beyond) return;
    items.push({ day: d >= end ? calDays : dayIdx(d), date: d, due: startOfDay(date), kind, who, what, amount: r2(amount), overdue, href, ref, ...extra });
  };
  const termOf = new Map(suppliers.map((s) => [s.id, s.paymentTermDays ?? defTerm]));
  const supName = new Map(suppliers.map((s) => [s.id, s.name]));
  const supDue = new Map<string, SupplierDue>();
  const sd = (id: string) => {
    let x = supDue.get(id);
    if (!x) supDue.set(id, (x = { supplierId: id, name: supName.get(id) ?? "—", termDays: termOf.get(id) ?? defTerm, debt: 0, overdue: 0, due30: 0, later: 0 }));
    return x;
  };
  // Sanasi kelishilgan to'lov (`DEBT_OUT`, oraliqdan keyingisi ham) hujjat qarzini yopadi — shu summa faqat kelishilgan kunida turadi
  const promises = new Map<string, { date: Date; amount: number }[]>();
  for (const p of planned) if (p.supplierId && !p.customerId) promises.set(p.supplierId, [...(promises.get(p.supplierId) ?? []), { date: startOfDay(p.date), amount: p.amount }]);
  const debtDocs = new Map<string, { day: number; amount: number; due: Date; put: (amount: number) => void }[]>();
  const doc = (id: string, due: Date, amount: number, put: (amount: number) => void) => { if (amount > 0.004) debtDocs.set(id, [...(debtDocs.get(id) ?? []), { day: due.getTime(), amount, due, put }]); };
  for (const r of unpaid) {
    const due = addDays(startOfDay(r.date), termOf.get(r.supplierId) ?? defTerm);
    doc(r.supplierId, due, r.left, (a) => push(due, "SUPPLIER", r.supplier, `${r.docNo} · ${String(r.date.getDate()).padStart(2, "0")}.${String(r.date.getMonth() + 1).padStart(2, "0")} kelgan mol`, a, `/receipts/${r.id}`, undefined, { partyId: r.supplierId }));
  }
  for (const o of openings) {
    // Boshlang'ich qarzning muddati yo'q — to'lash kerak bo'lgani (kechagi) hisoblanadi
    doc(o.supplierId, addDays(today, -1), o.left, (a) => push(today, "SUPPLIER", supName.get(o.supplierId) ?? "—", "Boshlang'ich qarz (tizimga o'tishdagi)", a, `/suppliers/${o.supplierId}`, undefined, { partyId: o.supplierId, opening: true }));
  }
  for (const [id, docs] of debtDocs) {
    const x = sd(id), dates = (promises.get(id) ?? []).sort((a, b) => a.date.getTime() - b.date.getTime());
    const spread = (due: Date, amount: number) => { x.debt += amount; if (due < today) x.overdue += amount; else if (due < end) x.due30 += amount; else x.later += amount; };
    for (const d of coverByPromises(docs, r2(dates.reduce((s, p) => s + p.amount, 0)))) { d.put(d.amount); spread(d.due, d.amount); }
    let room = docs.reduce((s, d) => s + d.amount, 0); // va'da qarzdan ortiq bo'lsa ortig'i qarz emas (avans)
    for (const p of dates) { const t = Math.min(room, p.amount); room = r2(room - t); if (t > 0.004) spread(p.date, t); }
  }
  for (const s of supply) {
    const amount = s.items.reduce((a, i) => a + Number(i.qty) * Number(i.price), 0) + Number(s.deliveryCost);
    push(s.needBy ?? today, "SUPPLY", s.supplier?.name ?? "—", `${s.docNo} · moliya tasdig'ini kutmoqda`, amount, `/taminot/${s.id}`, undefined, { partyId: s.supplierId ?? undefined });
  }
  // Doimiy to'lov: shu oyi kalendardan «To'landi» bilan yopilgan bo'lsa — o'sha oy chiqmaydi (muddatidan oldin to'langani ham)
  for (const r of recurring) for (const d of recurringDates(r.dayOfMonth, today, end)) {
    const refId = recurringRef(r.id, d);
    if (!recPaid.has(refId)) push(d, "RECURRING", r.name, r.category, Number(r.amount), undefined, { refType: "RecurringPayment", refId, category: r.category, type: "EXPENSE" });
  }
  const debtDates: DebtDate[] = [];
  for (const p of planned) {
    const partyId = p.customerId ?? p.supplierId;
    const part = p.paid > 0.004 ? ` · ${fmtNum(p.full)} dan ${fmtNum(p.paid)} to'langan` : "", sums = { full: p.full, paid: p.paid };
    const ref: CalRef = { refType: "PlannedFlow", refId: p.id, category: p.category, type: p.type === "INCOME" ? "INCOME" : "EXPENSE" };
    if (partyId) {
      // Debitorka / kreditorkada kiritilgan sana — akt sverkaga havola bilan
      const who = p.customerId ? "customer" : "supplier";
      const name = p.customer?.name ?? p.supplier?.name ?? p.counterparty;
      const href = `/bi-tahlil/mijozlar/${who === "customer" ? "xaridorlar" : "taminotchilar"}/${partyId}`;
      debtDates.push({ id: p.id, who, partyId, name, date: startOfDay(p.date), amount: p.amount, note: p.note, late: Math.round((today.getTime() - startOfDay(p.date).getTime()) / DAY), href });
      push(p.date, who === "customer" ? "DEBT_IN" : "DEBT_OUT", name, who === "customer" ? `Qarzini to'lash va'dasi${p.note ? ` · ${p.note}` : ""}${part}` : `Qarzimizni to'lash sanasi${p.note ? ` · ${p.note}` : ""}${part}`, p.amount, href, ref, { partyId, ...sums });
      continue;
    }
    push(p.date, p.type === "INCOME" ? "PLANNED_IN" : "PLANNED_OUT", p.counterparty, p.note ?? p.category ?? (p.type === "INCOME" ? "Kutilayotgan tushum" : "Rejalashtirilgan to'lov"), p.amount, undefined, ref, sums);
  }
  for (const q of prepay) push(q.dueDate, "PREPAY", q.customer.name, `${q.docNo} · zayavka bosh to'lovi`, Number(q.amount) - Number(q.received), "/pul-qabul", undefined, { partyId: q.customerId });
  items.sort((a, b) => a.day - b.day || b.amount - a.amount);

  // ── Divident limiti: o'tgan oy zavod sof foydasi × foiz − shu oy olingan divident ──
  const profit = prevPnl.rows.find((r) => r.key === "net")?.values[0] ?? 0;
  const pct = Number(settings?.dividendPct ?? 100);
  const limit = r2(Math.max(0, profit) * pct / 100);
  const isDiv = (t: { category: string; subCategory: string | null }) => resolve(t.category, t.subCategory)?.top.pnlLine === "DIVIDEND";
  const curStart = new Date(today.getFullYear(), today.getMonth(), 1);
  // Sof: egasi qaytargan pul (shu manbadagi kirim) olinganidan ayiriladi
  const netDiv = (rows: typeof divTx) => r2(rows.filter(isDiv).reduce((s, t) => s + (t.type === "INCOME" ? -1 : 1) * Number(t.amount), 0));
  const taken = netDiv(divTx.filter((t) => t.date >= curStart));
  const prevTaken = netDiv(divTx.filter((t) => t.date < curStart));
  const daysLeft = daysInMonth(today.getFullYear(), today.getMonth()) - today.getDate() + 1;
  const dividendOn = (d: Date) => (d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear()
    ? Math.max(0, limit - taken) / daysLeft
    : limit / daysInMonth(d.getFullYear(), d.getMonth()));
  const termDays = defTerm;

  // ── Kunlar ──
  const days: CalDay[] = [];
  let bal = start;
  for (let i = 0; i < calDays; i++) {
    const its = items.filter((x) => x.day === i);
    const sumK = (ks: CalKind[]) => its.filter((x) => ks.includes(x.kind)).reduce((s, x) => s + x.amount, 0);
    const inForecast = i === 0 ? Math.max(0, perDayIn - inToday) : perDayIn;
    const outDaily = i === 0 ? Math.max(0, perDayOut - outTodayDaily) : perDayOut;
    const inPromised = sumK(["PLANNED_IN", "PREPAY", "DEBT_IN"]), outSupplier = sumK(["SUPPLIER", "SUPPLY"]), outMandatory = sumK(["RECURRING", "PLANNED_OUT", "DEBT_OUT"]);
    const date = addDays(today, i);
    const outMaterials = i >= termDays ? perDayMaterials : 0;
    const outDividend = dividendOn(date);
    const net = inForecast + inPromised - outSupplier - outMandatory - outDaily - outMaterials - outDividend;
    bal += net;
    days.push({ date, inForecast: r2(inForecast), inPromised: r2(inPromised), outSupplier: r2(outSupplier), outMandatory: r2(outMandatory), outDaily: r2(outDaily), outMaterials: r2(outMaterials), outDividend: r2(outDividend), net: r2(net), balance: r2(bal) });
  }
  const minDay = days.reduce((m, d) => (d.balance < m.balance ? d : m), days[0]!);
  const tot = (f: (d: CalDay) => number) => r2(days.reduce((s, d) => s + f(d), 0));

  const outItems = items.filter((x) => isOutKind(x.kind));

  // ── Eng kam qoldiq chegarasi ──
  const minBalance = r2(Number(settings?.cashMinBalance ?? 0));
  const below = minBalance > 0 ? days.find((d) => d.balance < minBalance) : undefined;

  // ── Joriy oy: reja ↔ fakt ──
  const dim = daysInMonth(today.getFullYear(), today.getMonth());
  const monthEndIdx = dim - today.getDate(); // bugundan oy oxirigacha kunlar indeksi (0 — bugun)
  const restOfMonth = (f: (d: CalDay) => number) => days.slice(0, monthEndIdx + 1).reduce((s, d) => s + f(d), 0);
  const factIn = Number(monthPay._sum.amount ?? 0) + sumIn(monthTx);
  const isSupplierTx = (t: (typeof monthTx)[number]) => !!t.supplierId || t.refType === "GoodsReceipt" || t.refType === "SupplyRequest";
  const exp = monthTx.filter((t) => t.type === "EXPENSE");
  const factSup = exp.filter(isSupplierTx).reduce((s, t) => s + Number(t.amount), 0);
  const factDaily = exp.filter((t) => !isSupplierTx(t) && !!dailyCat(t)).reduce((s, t) => s + Number(t.amount), 0);
  const plannedOut = monthPlanned.filter((p) => p.type !== "INCOME"), plannedIn = monthPlanned.filter((p) => p.type === "INCOME");
  const leftOf = new Map(planned.map((p) => [p.id, p.amount])); // ochiq rejaning qolgani; to'liq to'langani ro'yxatda yo'q
  const sumP = (ps: typeof monthPlanned) => ps.reduce((s, p) => s + Number(p.amount), 0);
  const rows: PlanFactRow[] = [
    { key: "in", label: "Tushum (mijozlar to'lovi va savdo kirimi)", flow: "in", plan: perDayIn * dim + sumP(plannedIn), fact: factIn, left: 0, hint: "reja: o'rtacha kunlik tushum × oy kunlari + va'da qilingan" },
    { key: "sup", label: "Ta'minotchilar (xom-ashyo)", flow: "out", plan: factSup + restOfMonth((d) => d.outSupplier + d.outMaterials), fact: factSup, left: 0, hint: "reja: to'langani + oy oxirigacha kalendar bo'yicha" },
  ];
  // Doimiy to'lovlar — kategoriya bo'yicha: reja = shu oy summasi, fakt = shu kategoriyadagi chiqimlar
  const recByCat = new Map<string, number>();
  for (const r of recurring) recByCat.set(r.category, (recByCat.get(r.category) ?? 0) + Number(r.amount));
  for (const [cat, plan] of recByCat) {
    const fact = exp.filter((t) => !isSupplierTx(t) && (resolve(t.category, t.subCategory)?.top.name ?? t.category) === cat).reduce((s, t) => s + Number(t.amount), 0);
    rows.push({ key: `rec:${cat}`, label: cat, flow: "out", plan, fact, left: 0, hint: "doimiy to'lov" });
  }
  rows.push({ key: "daily", label: "Kundalik xarajatlar", flow: "out", plan: perDayOut * dim, fact: factDaily, left: 0, hint: "reja: kunlik o'rtacha × oy kunlari" });
  if (plannedOut.length) rows.push({ key: "once", label: "Bir martalik to'lovlar", flow: "out", plan: sumP(plannedOut), fact: plannedOut.reduce((s, p) => s + (p.status === "DONE" ? Number(p.amount) : Number(p.amount) - (leftOf.get(p.id) ?? 0)), 0), left: 0, hint: "To'lov rejasidagi bir martalik to'lovlar" });
  const planFact = { month: monthTitle(curMonth), dayShare: today.getDate() / dim, rows: rows.map((x) => ({ ...x, plan: r2(x.plan), fact: r2(x.fact), left: r2(Math.max(0, x.plan - x.fact)) })) };

  return {
    today, start, journal, days, items,
    min: { balance: minDay.balance, date: minDay.date },
    totals: { inForecast: tot((d) => d.inForecast), inPromised: tot((d) => d.inPromised), outSupplier: tot((d) => d.outSupplier), outMandatory: tot((d) => d.outMandatory), outDaily: tot((d) => d.outDaily), outMaterials: tot((d) => d.outMaterials), outDividend: tot((d) => d.outDividend), net: tot((d) => d.net) },
    perDayIn, perDayOut, perDayMaterials, histDays, factor, termDays, dailyRows,
    overdueOut: r2(outItems.filter((x) => x.overdue).reduce((s, x) => s + x.amount, 0)),
    next7Out: r2(outItems.filter((x) => !x.overdue && x.day < 7).reduce((s, x) => s + x.amount, 0)),
    suppliers: [...supDue.values()].map((x) => ({ ...x, debt: r2(x.debt), overdue: r2(x.overdue), due30: r2(x.due30), later: r2(x.later) })).sort((a, b) => b.overdue + b.due30 - (a.overdue + a.due30)),
    dividend: { month: monthLabel(prevMonth), profit: r2(profit), pct, limit, taken, left: r2(limit - taken), prevTaken },
    minBalance, belowMin: below ? { date: below.date, balance: below.balance } : null,
    planFact, debtDates,
  };
}

export const isOutKind = (k: CalKind) => OUT_KINDS.includes(k);

/** Ta'minotchiga kelishilgan to'lovlar hujjat bo'yicha qarzini yopadi: avval muddatsiz / muddati o'tgani, keyin eng yaqini. */
export function coverByPromises<T extends { amount: number; day: number }>(docs: T[], promised: number): T[] {
  let left = promised;
  return [...docs].sort((a, b) => a.day - b.day).map((d) => {
    const take = Math.min(left, d.amount);
    left = r2(left - take);
    return { ...d, amount: r2(d.amount - take) };
  }).filter((d) => d.amount > 0.004);
}

/** Hujjat bo'yicha qoldiqlarni ta'minotchining sof qarzigacha kamaytiradi (eng eskisidan). Avansdagi ta'minotchida qarz qolmaydi. */
function capByPosition<R extends { supplierId: string; date: Date; left: number }, O extends { supplierId: string; date: Date; left: number }>(
  receipts: R[], openings: O[], positions: Map<string, number>,
): { unpaid: R[]; openings: O[] } {
  const docs = new Map<string, { date: Date; ref: { left: number } }[]>();
  const add = (d: { supplierId: string; date: Date; left: number }) => { if (d.left > 0.004) { const l = docs.get(d.supplierId) ?? []; l.push({ date: d.date, ref: d }); docs.set(d.supplierId, l); } };
  const unpaid = receipts.map((r) => ({ ...r })), ops = openings.map((o) => ({ ...o }));
  ops.forEach(add); unpaid.forEach(add);
  for (const [id, list] of docs) {
    let extra = r2(list.reduce((s, d) => s + d.ref.left, 0) - Math.max(0, positions.get(id) ?? 0));
    if (extra <= 0.004) continue;
    list.sort((a, b) => a.date.getTime() - b.date.getTime());
    for (const d of list) { if (extra <= 0.004) break; const take = Math.min(d.ref.left, extra); d.ref.left = r2(d.ref.left - take); extra = r2(extra - take); }
  }
  return { unpaid: unpaid.filter((r) => r.left > 0.004), openings: ops };
}

/**
 * «TA'MINOTCHILAR — shu oy: qarz, to'langan, kelgan»: oy boshidagi va hozirgi qarzimiz (Balans bilan bir manbadan),
 * shu oy to'langan (kassa, ta'minotchiga bog'langan) va kelgan mol (kirim hujjati, QQS bilan) — hozirgi = oy boshi + kelgan − to'langan.
 * Shu oy sanasi bilan kiritilgan boshlang'ich qarz ham «kelgan»ga qo'shiladi: u hozirgi qarzda bor, oy boshida esa yo'q.
 * Muddati o'tgani — kalendardan.
 */
export async function supplierMonth(cal: Pick<CashCalendar, "today" | "suppliers">): Promise<SupplierMonthRow[]> {
  const today = cal.today, mStart = new Date(today.getFullYear(), today.getMonth(), 1), tomorrow = addDays(today, 1);
  const since = await payablesSince();
  const [open, now, paid, rec, ops] = await Promise.all([
    supplierPositions(mStart),
    supplierPositions(tomorrow),
    db.cashTransaction.groupBy({ by: ["supplierId", "type"], where: { supplierId: { not: null }, cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: mStart, lt: tomorrow } }, _sum: { amount: true } }),
    // Qarz bilan bir xil filtr: to'langan holda import qilingan va hisob boshlanishidan oldingi kirimlar kirmaydi
    db.goodsReceiptItem.findMany({
      where: { receipt: { cancelledAt: null, date: { gte: mStart, lt: tomorrow }, createdAt: { gte: since }, OR: [{ clientToken: null }, { NOT: { clientToken: { startsWith: PAID_IMPORT_TOKEN } } }] } },
      select: { qty: true, price: true, vatAmount: true, deliveryCost: true, receipt: { select: { supplierId: true } } },
    }),
    db.openingBalance.groupBy({ by: ["supplierId"], where: { kind: "SUPPLIER", cancelledAt: null, supplierId: { not: null }, date: { gte: mStart, lt: tomorrow } }, _sum: { amount: true } }),
  ]);
  const opBy = new Map(ops.map((o) => [o.supplierId!, Number(o._sum.amount ?? 0)]));
  const paidBy = new Map<string, number>();
  for (const p of paid) paidBy.set(p.supplierId!, (paidBy.get(p.supplierId!) ?? 0) + (p.type === "EXPENSE" ? 1 : -1) * Number(p._sum.amount ?? 0));
  const recBy = new Map<string, typeof rec>();
  for (const i of rec) { const k = i.receipt.supplierId; if (!recBy.has(k)) recBy.set(k, []); recBy.get(k)!.push(i); }
  const overdue = new Map(cal.suppliers.map((x) => [x.supplierId, x.overdue]));
  const ids = [...new Set([...open.keys(), ...now.keys(), ...paidBy.keys(), ...recBy.keys(), ...opBy.keys()])];
  const names = new Map((await db.supplier.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  return ids
    .map((id) => ({ supplierId: id, name: names.get(id) ?? "—", open: r2(open.get(id) ?? 0), paid: r2(paidBy.get(id) ?? 0), arrived: r2(receiptTotal(recBy.get(id) ?? []) + (opBy.get(id) ?? 0)), now: r2(now.get(id) ?? 0), overdue: r2(overdue.get(id) ?? 0) }))
    .filter((x) => [x.open, x.paid, x.arrived, x.now].some((v) => Math.abs(v) >= 1))
    .sort((a, b) => b.overdue - a.overdue || b.now - a.now);
}
