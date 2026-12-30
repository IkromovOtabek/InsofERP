import type { PayAdjKind, PayRule, PayType, PayrollKind, PayrollSettings, PayrollStatus, Prisma, Role } from "@/generated/prisma";
import { db } from "@/lib/db";
import type { Perms } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { audit, auditMany } from "@/lib/audit";
import { money } from "@/lib/format";
import { dayUtc, isoDay, monthDays, monthTitle, shiftMonth, today } from "@/lib/davomat";
import { earlyBy, lateBy } from "@/lib/attendance-time";
import { employeesInWindow } from "@/lib/attendance-report";
import { cashOutflowError } from "@/lib/payments";
import { cancelCashTxIn } from "@/lib/cash-entry";
import { notifyAfter, notifyEmployees, notifyRoles } from "@/lib/notify";
import { normDaysOf, plansInRange } from "./shifts";
import { excusedDays } from "./excused";
import { dayFactor } from "./tabel-value";
import { paidMinutes } from "./attendance-hours";
import { kpiMonth } from "./kpi";
import { tripPayByDriver } from "@/lib/driver-trip-pay";
import { PAYROLL_KIND_LABEL } from "./labels";
import { brigadeDefectSums, brigadeOutput, dayEnd, dayStart, type PieceUnit } from "@/lib/brigade-pay";
import { debtsDue } from "./employee-debt";
import { brigadeSheetPay, type SheetPayItem } from "./brigade-sheet";
import { allocate, ledgersFor, staffCashFor, type StaffCash } from "./deductions";

/**
 * Ish haqi — vedomost (`PayrollRun`) va qatorlar (`PayrollLine`).
 *
 * Oqim (2026-12-08 dan direktor tasdig'isiz): otdel kadr hisoblaydi (DRAFT, istalgancha qayta hisoblanadi) → «Tasdiqlash» → darhol APPROVED.
 * Eski oqim: direktor tasdig'iga yuboradi (SUBMITTED) →
 * direktor tasdiqlaydi (APPROVED) yoki qaytaradi → kassa to'laydi (qator yoki hammasi; har to'lov — Kirim-Chiqimda
 * "Ish haqi" chiqimi, refType "Payroll") → hamma qator to'langach PAID. Hech narsa o'chirilmaydi: bekor qilish —
 * holat (faqat hali to'lanmagan vedomost), auditda qoladi. Noto'g'ri to'lov — direktor «To'lovni bekor qilish» (`unpayRun`):
 * chiqim kassada bekor qilinadi, qatorlar yana to'lanmagan, vedomost APPROVED.
 *
 * Hisob (oy yakuni, bir xodim):
 *   asosiy = oklad: stavka × kelgan kun / oy normasi · kunbay: stavka × kelgan kun · soatbay: stavka × soat ·
 *            sdelka: brigada mahsuloti × sdelka narxi, sdelkadagi a'zolarga ishlagan soati bo'yicha
 *   + ta'til puli (kunlik o'rtacha × haq to'lanadigan ta'til kuni) + kasallik (kunlik o'rtacha × foiz, staj bo'yicha)
 *   + bonus (qoidalar + qo'lda) = hisoblangan (gross)
 *   − JShDS (gross × %) − jarima (qoidalar + qo'lda + brigada braki ulushi + o'tgan oydan qarz) − shu oy to'langan avanslar = qo'lga
 *   O'tgan oydan qarz: xodimning eng so'nggi tasdiqlangan (APPROVED / PAID) oy yakuni vedomostida qo'lga manfiy bo'lsa —
 *   shu summa ushlanadi; yana yetmasa qolgani keyingi oyga o'tadi (zanjir, xodim bir oy ishlamasa ham yo'qolmaydi).
 *   Kassasiz berilgani tahrirlangan bo'lsa (berilgan ≠ qo'lga) — farqi ham shunday: ko'pi ushlanadi, kami soliqsiz qo'shiladi.
 *   Oy yakuni yopilgandan keyin avans summasi tuzatilsa — shu oyning o'z yakuni tuzatiladi (`applyAdvanceToFinal`), keyingi oyga o'tmaydi.
 *   INPS (gross × 0,1%) — JShDS ichidan o'tkaziladi, qo'lga summaga ta'sir qilmaydi; ijtimoiy soliq — ish beruvchi.
 */

export const PAYROLL_REF = "Payroll";
export const PAYROLL_CATEGORY = "Ish haqi";
/** Ish haqi bo'limini ko'radigan rollar (veb menyu va mobil ro'yxat). */
export const PAYROLL_VIEW_ROLES: Role[] = ["HR", "ACCOUNTING", "FINANCE", "CASHIER"];
/** Kim nima qiladi — `lib/permissions.ts` → "payroll" (direktor ruxsati bilan); veb va mobil bir xil. */
export type PayrollWho = { userId: string; role: Role; perms?: Perms };
export const canPayroll = (who: Pick<PayrollWho, "role" | "perms">, what: "calc" | "approve" | "pay" | "pay_nocash" | "settings" | "debts" | "sheets" | "rate" | "tabel" | "deductions" | "advance" | "advance_delete") => canDo(who, "payroll", what);
/** Kassasiz «berildi» belgisi: direktor yoki «pay_nocash» huquqi (sukut — kassir). */
export const canPayNoCash = (who: Pick<PayrollWho, "role" | "perms">) => canPayroll(who, "approve") || canPayroll(who, "pay_nocash");
/** Ish haqi bo'yicha mas'ul rollar — vedomostlarni har doim ko'radi. */
const RUN_ROLES = ["HR", "ACCOUNTING", "FINANCE", "CASHIER", "DIRECTOR", "SUPERADMIN"];
/**
 * Vedomostlarni (ro'yxat, `/ish-haqi/<id>`, Excel, chop) ko'rish: mas'ul rol, hisoblash yoki sozlama huquqi bor —
 * ko'radi; faqat tabel / ushlanma / varaq / qarzlar / avans varaqasi bilan ishlaydigan (Sekretar) — ko'rmaydi.
 */
export function canSeeRuns(who: Pick<PayrollWho, "role" | "perms">) {
  if (RUN_ROLES.includes(who.role) || canPayroll(who, "calc") || canPayroll(who, "settings")) return true;
  return !(["debts", "sheets", "tabel", "deductions", "advance"] as const).some((w) => canPayroll(who, w));
}

export class PayrollError extends Error {}
const STALE = "Vedomost boshqa joyda o'zgartirildi — sahifani yangilang";
const r0 = (n: number) => Math.round(n);
const thousand = (n: number) => Math.round(n / 1000) * 1000;
const num = (v: unknown) => Number(v ?? 0);

export async function payrollSettings(tx: Prisma.TransactionClient = db): Promise<PayrollSettings> {
  const s = await tx.payrollSettings.findUnique({ where: { id: "main" } });
  if (s) return s;
  // Yangi bazada bir sahifa bir vaqtda bir necha joydan so'raydi (`erpWorkbook` + `tabelMonth`…) — ikkinchi yaratish
  // P2002 bilan yiqilmasin (ON CONFLICT DO NOTHING; tranzaksiya ichida ham buzilmaydi)
  await tx.payrollSettings.createMany({ data: [{ id: "main" }], skipDuplicates: true });
  return tx.payrollSettings.findUniqueOrThrow({ where: { id: "main" } });
}

// ───────────────────────── Hisob ─────────────────────────

export type RuleHit = { rule: string; kind: PayAdjKind; amount: number; days: number; detail: string };
export type LineBreakdown = {
  period: { from: string; to: string };
  normDays: number; presentDays: number; paidLeaveDays: number; unpaidLeaveDays: number; sickDays: number; absentDays: number; dayoffDays: number;
  minutes: number; dailyAvg: number; sickPct: number;
  /** Tabel soati yozilgan kunlar bo'lsa — ishlagan kun = Σ(soat ÷ kunlik soat), yozilmaganlari 1 kun (Excel tabeli kabi). */
  dayUnits?: number; tabelDays?: number;
  /** Bayram kuni ishlagan kun (×2 hisoblangan): kun soni va qo'shimcha kun birligi */
  holidayDays?: number; holidayExtra?: number;
  /** Faqat 2026-12-30 da hisoblangan vedomostlarda bo'lishi mumkin: dam olish kuni ×2 (qoida shu kuni bekor qilingan) */
  offWorkDays?: number; offWorkExtra?: number;
  /** Brigada varag'i bo'yicha sdelka (Excel usuli: kunlik fond kun soatiga, 10 000 ga yaxlitlab) — har brigada alohida. */
  sheets?: SheetPayItem[];
  piece?: { brigade: string; pool: number; share: number; units: Pick<PieceUnit, "product" | "qty" | "rate" | "sum">[] };
  /** Haydovchi: dispetcher narxlagan reyslar (oy yakuni, `lib/driver-trip-pay.ts`); narxsizlari kirmaydi. */
  trips?: { count: number; km: number; sum: number; unpriced: number };
  rules: RuleHit[];
  manual: { id: string; kind: PayAdjKind; amount: number; reason: string; category?: string | null }[];
  /** Qarz (nasiya) ushlanmasining qarzlar bo'yicha taqsimoti — «Xodim qarzlari» qoldig'i shundan (`lib/hr/employee-debt.ts`). */
  debts?: { id: string; amount: number }[];
  /** Ijro/aliment ushlanmasining yozuvlar bo'yicha taqsimoti (`Withholding`). */
  withholds?: { id: string; amount: number }[];
  advances: { docNo: string; amount: number }[];
  advanceFormula?: string;
  warnings: string[];
};

type CalcLine = {
  employeeId: string; fullName: string; position: string; payType: PayType; rate: number;
  normDays: number; workedDays: number; workedMinutes: number; units: number;
  base: number; leavePay: number; sickPay: number; bonus: number; penalty: number; gross: number;
  incomeTax: number; inps: number; advanceDeducted: number; net: number; employerTax: number;
  /** Qo'lga tegadiganning plastik kartaga qismi (xodim kartasidagi summa, qo'lgadan oshmaydi) */
  cardAmount: number;
  /** Faqat hujjat uchun (`Employee.docOnly`) — pul berilmaydi: tasdiqda o'zi kassasiz «berildi», PNL'da alohida */
  docOnly: boolean;
  /** Avans: davr boshidan `to` gacha ishlagani (avans qoidasi qo'llanmagan) — Ish haqi → Avans varaqasi uchun */
  earned?: number;
  breakdown: LineBreakdown;
};

type Emp = { id: string; fullName: string; position: string; payType: PayType; tariffRate: unknown; hiredAt: Date | null; firedAt: Date | null; workSchedule: string | null; brigadeId: string | null; advanceAmount: unknown; cardAmount: unknown; docOnly: boolean };

const ruleFits = (r: PayRule, position: string) => !r.position || r.position.trim().toLowerCase() === position.trim().toLowerCase();

/**
 * Oy (yoki avans davri) bo'yicha hisob. Bazaga yozmaydi — vedomost yaratish/qayta hisoblash shu natijani saqlaydi,
 * xodim kartasidagi "Bu oy" ko'rinishi ham shundan. `upTo` (faqat avans) — davr oxiri sozlamadagi kun o'rniga shu sana
 * (Avans varaqasi: oy boshidan bugungacha).
 */
export async function calculate(month: string, kind: Exclude<PayrollKind, "EXTRA">, opts: { employeeIds?: string[]; upTo?: string } = {}): Promise<CalcLine[]> {
  const st = await payrollSettings();
  const days = monthDays(month);
  const from = days[0]!.iso;
  const monthEnd = days[days.length - 1]!.iso;
  const advDay = Math.min(Math.max(st.advanceDay, 1), days.length);
  const upTo = kind === "ADVANCE" && opts.upTo ? (opts.upTo < from ? from : opts.upTo > monthEnd ? monthEnd : opts.upTo) : null;
  const to = upTo ?? (kind === "ADVANCE" ? days[advDay - 1]!.iso : monthEnd);
  const fromD = dayUtc(from), toD = dayUtc(to);

  const emps: Emp[] = await db.employee.findMany({
    // Faqat hujjat uchun ishlaydigan xodimga avans hisoblanmaydi (pul olmaydi) — oy yakunida qatori bor, lekin kassasiz
    where: { AND: [employeesInWindow(fromD, toD), { OR: [{ userId: null }, { user: { role: { notIn: ["SUPERADMIN"] } } }] }, ...(kind === "ADVANCE" ? [{ docOnly: false }] : []), ...(opts.employeeIds ? [{ id: { in: opts.employeeIds } }] : [])] },
    orderBy: [{ position: "asc" }, { fullName: "asc" }],
    select: { id: true, fullName: true, position: true, payType: true, tariffRate: true, hiredAt: true, firedAt: true, workSchedule: true, brigadeId: true, advanceAmount: true, cardAmount: true, docOnly: true },
  });
  if (!emps.length) return [];
  const ids = emps.map((e) => e.id);
  const [y, m] = month.split("-").map(Number);
  // Brigada varag'i to'ldirilgan brigadalar — sdelka va brak shu varaqdan (`lib/hr/brigade-sheet.ts`), qolganlari avvalgidek
  const sheet = await brigadeSheetPay(month, to, { final: kind === "FINAL" });
  const legacyPiece = pieceBrigades(emps).filter((b) => !sheet.brigades.has(b));
  const [att, plans, excused, rules, manual, advances, piece, kpi, tripPay, sheetAdv] = await Promise.all([
    db.attendance.findMany({ where: { employeeId: { in: ids }, date: { gte: fromD, lte: toD } }, select: { employeeId: true, date: true, status: true, checkIn: true, checkOut: true, lateMinutes: true, hours: true } }),
    plansInRange(emps, from, monthEnd),
    excusedDays(ids, from, to),
    kind === "FINAL" ? db.payRule.findMany({ where: { isActive: true } }) : Promise.resolve([] as PayRule[]),
    kind === "FINAL" ? db.payAdjustment.findMany({ where: { month, employeeId: { in: ids }, cancelledAt: null } }) : Promise.resolve([]),
    // Shu oy uchun allaqachon to'langan avans / alohida to'lovlar — yakunda ushlanadi, avansda takror berilmaydi
    db.payrollLine.findMany({
      where: { employeeId: { in: ids }, paid: { gt: 0 }, run: { month, kind: kind === "FINAL" ? { in: ["ADVANCE", "EXTRA"] } : "EXTRA", status: { in: ["APPROVED", "PAID"] } } },
      select: { employeeId: true, paid: true, run: { select: { docNo: true } } },
    }),
    // Sdelka fondi va brigada braki (`lib/brigade-pay.ts` — brigadalar sahifasidagi «Oylik» bilan bir xil hisob)
    brigadeOutput(dayStart(from), dayEnd(to), legacyPiece),
    // KPI mukofoti — oy yakunida bonus (`lib/hr/kpi.ts`)
    kind === "FINAL" ? kpiMonth(month, { employeeIds: ids }) : Promise.resolve([]),
    // Haydovchi reys haqi — oy yakunida asosiyga qo'shiladi (avansda emas)
    kind === "FINAL" ? tripPayByDriver(new Date(y!, m! - 1, 1), new Date(y!, m!, 1), ids) : Promise.resolve(new Map<string, { trips: number; km: number; sum: number; unpriced: number }>()),
    // Ish haqi → Avans varaqasida berilgan avans (kassadan) — yakunda ushlanadi, avans vedomostida takror berilmaydi
    db.advanceLine.findMany({
      where: { employeeId: { in: ids }, givenAt: { not: null }, amount: { gt: 0 }, sheet: { month, status: { not: "CANCELLED" } } },
      select: { employeeId: true, amount: true, sheet: { select: { docNo: true } } },
    }),
  ]);
  const brak = kind === "FINAL" ? await brigadeDefectSums(dayStart(from), dayEnd(to), legacyPiece) : new Map<string, { qty: number; sum: number; count: number }>();
  // O'tgan oy yakunidan o'tgan qoldiq: ushlanmay qolgan qarz yoki kassasiz kam / ko'p berilgan farq
  const carryOf = kind === "FINAL" ? await prevCarry(month, ids) : new Map<string, Carry>();
  // Xodim qarzi (nasiya) — shu oy ulushi (`lib/hr/employee-debt.ts`)
  const nasiya = kind === "FINAL" ? await debtsDue(month, ids) : [];
  // Qarz qoldiqlari va ijro/aliment yozuvlari — Ushlanmalar jadvalidagi qo'lda summa taqsimoti va avtomatik aliment uchun
  const led = kind === "FINAL" ? await ledgersFor(ids, month) : { debts: [], withholds: [] };
  // Kirim-Chiqimda xodimga berilgan pul («Hodimlar bilan hisob-kitob», nasiyasiz) — «Oylikdan qarz» (`lib/hr/deductions.ts`)
  const staffCash = kind === "FINAL" ? await staffCashFor(month, ids) : new Map<string, StaffCash[]>();
  const attBy = new Map<string, typeof att>();
  for (const a of att) attBy.set(a.employeeId, [...(attBy.get(a.employeeId) ?? []), a]);
  const nowIso = today();
  // Tabel soati (qo'lda yozilgan) bo'lsa — kun = soat ÷ kunlik soat; yo'q bo'lsa kelgan kun 1 kun (avvalgidek)
  const shiftHours = Number(st.hoursPerDay) || 8;
  const dayUnit = (a: { hours: Prisma.Decimal | null }) => (a.hours != null ? Number(a.hours) / shiftHours : 1);
  const zeroed = (a: { hours: Prisma.Decimal | null }) => a.hours != null && Number(a.hours) === 0;

  // Sdelka: brigada fondi a'zolarga ishlagan daqiqasi bo'yicha (daqiqa yo'q bo'lsa — kelgan kuni bo'yicha)
  const minutesOf = (id: string) => (attBy.get(id) ?? []).reduce((s, a) => s + (a.status === "PRESENT" ? paidMinutes(a, plans.get(id)?.get(isoDay(a.date))?.end, nowIso) : 0), 0);
  const presentOf = (id: string) => (attBy.get(id) ?? []).filter((a) => a.status === "PRESENT" && !zeroed(a)).length;
  const shareOf = new Map<string, number>();
  for (const bid of new Set([...piece.keys(), ...brak.keys()])) {
    const members = emps.filter((e) => e.payType === "PIECE" && e.brigadeId === bid);
    const w = members.map((m) => ({ id: m.id, w: minutesOf(m.id) || presentOf(m.id) * 480 }));
    const total = w.reduce((s, x) => s + x.w, 0);
    for (const x of w) shareOf.set(x.id, total > 0 ? x.w / total : 0);
  }

  const out: CalcLine[] = [];
  for (const e of emps) {
    const plan = plans.get(e.id)!;
    // Faqat reys haqi: oylik yo'q (kartadagi stavka hisobga olinmaydi), davomat jarima/bonusi ham yo'q
    const tripOnly = e.payType === "TRIP";
    const rate = tripOnly ? 0 : num(e.tariffRate);
    const warnings: string[] = [];
    const lo = e.hiredAt && isoDay(e.hiredAt) > from ? isoDay(e.hiredAt) : from;
    const hi = e.firedAt && isoDay(e.firedAt) < to ? isoDay(e.firedAt) : to;
    const inJob = (iso: string) => iso >= lo && iso <= hi;
    const normMonth = normDaysOf(plan, month);
    const periodDays = days.filter((d) => d.iso <= to);
    const normPeriod = periodDays.filter((d) => !(plan.get(d.iso)?.off ?? d.weekend)).length;
    const normInJob = periodDays.filter((d) => inJob(d.iso) && !(plan.get(d.iso)?.off ?? d.weekend)).length;
    const ex = excused.get(e.id);
    const rows = (attBy.get(e.id) ?? []).filter((a) => inJob(isoDay(a.date)));

    let present = 0, minutes = 0, paidLeave = 0, unpaidLeave = 0, sick = 0, absent = 0, dayoff = 0, dayUnits = 0, tabelDays = 0;
    // Bayram kuni ishlagan: shu kun birligi/daqiqasi yana bir marta — jami 2 kunlik (`dayFactor`, Tabel sahifasi kabi)
    let holDays = 0, holUnits = 0, extraMinutes = 0;
    const lateDays: { iso: string; min: number }[] = [];
    const earlyDays: { iso: string; min: number }[] = [];
    for (const a of rows) {
      const iso = isoDay(a.date);
      const p = plan.get(iso);
      if (a.status === "PRESENT") {
        // Tabelda «0» yozilgan — kelgan bo'lsa ham ish kuni emas: kun, soat, kechikish va davomat bonusiga kirmaydi
        if (zeroed(a)) { tabelDays++; continue; }
        present++;
        dayUnits += dayUnit(a);
        if (a.hours != null) tabelDays++;
        const mn = paidMinutes(a, p?.end, nowIso);
        minutes += mn;
        const extra = dayFactor(!!p?.holiday) - 1;
        if (extra > 0) {
          holDays++;
          holUnits += dayUnit(a) * extra;
          extraMinutes += mn * extra;
        }
        const late = a.lateMinutes != null ? a.lateMinutes : lateBy(a.checkIn, p?.start ?? "08:00") ?? 0;
        if (late > 0 && !ex?.late.has(iso)) lateDays.push({ iso, min: late });
        const early = a.checkOut && p ? earlyBy(a.checkOut, p.end) : null;
        if (early && early > 0) earlyDays.push({ iso, min: early });
      } else if (a.status === "LEAVE") { if (ex?.unpaid.has(iso)) unpaidLeave++; else paidLeave++; }
      else if (a.status === "SICK") sick++;
      else if (a.status === "ABSENT") { if (!ex?.absent.has(iso)) absent++; }
      else if (a.status === "DAYOFF") dayoff++;
    }
    const tp = tripPay.get(e.id);
    if (rate <= 0 && e.payType !== "PIECE" && !tripOnly && !tp?.trips) warnings.push("Tarif stavka kiritilmagan — kartada «Tarif stavka» ni to'ldiring");

    // Asosiy
    let base = 0, units = 0;
    let pieceInfo: LineBreakdown["piece"];
    if (e.payType === "SALARY") base = normMonth > 0 ? (rate * (dayUnits + holUnits)) / normMonth : 0;
    else if (e.payType === "DAILY") base = rate * (dayUnits + holUnits);
    else if (e.payType === "HOURLY") base = (rate * (minutes + extraMinutes)) / 60;
    else if (tripOnly) base = 0;
    else if (e.brigadeId && sheet.brigades.has(e.brigadeId)) {
      // Brigada varag'idan (pastda qo'shiladi)
      if (!sheet.byEmp.get(e.id)?.length) warnings.push("Sdelka: brigada varag'ida shu davrda soati yo'q");
    } else {
      const pool = e.brigadeId ? piece.get(e.brigadeId) : undefined;
      if (!e.brigadeId && !sheet.byEmp.get(e.id)?.length) warnings.push("Sdelka: xodim brigadaga biriktirilmagan");
      else if (!pool || pool.sum === 0) warnings.push("Sdelka: brigadada shu davrda bajarilgan ish yo'q yoki mahsulotlarga sdelka narxi qo'yilmagan");
      const share = shareOf.get(e.id) ?? 0;
      if (pool) {
        base = pool.sum * share;
        units = pool.units.reduce((s, u) => s + u.qty, 0) * share;
        pieceInfo = { brigade: pool.brigade, pool: r0(pool.sum), share: Math.round(share * 1000) / 10, units: pool.units };
      }
    }
    // Brigada varag'i puli: sdelkachida asosiy pulning o'zi (kunlik o'rtachaga kiradi), boshqalarda qo'shimcha (kirmaydi)
    const sheetItems = sheet.byEmp.get(e.id) ?? [];
    const sheetSum = sheetItems.reduce((s, x) => s + x.amount, 0);
    if (e.payType === "PIECE") base += sheetSum;
    for (const x of sheetItems) if (x.short) warnings.push(`${x.brigade}: ishlagan puli jamoadagi oylikchilar oyligiga ${money(x.short)} yetmadi — sdelka 0, yetmaganini zavod to'laydi`);
    const dailyAvg = e.payType === "SALARY" ? (normMonth > 0 ? rate / normMonth : 0)
      : e.payType === "DAILY" ? rate
      : e.payType === "HOURLY" ? rate * shiftHours
      : present > 0 ? base / present : 0;
    // Reys haqi vedomostga kirmaydi (2026-11-25): logistika daromadidan, faqat logistika hisobidan to'lanadi —
    // Logistika moliya → «Oylik reys haqi» (`lib/logistics-finance.ts` → `payDriverMonth`)
    if (e.payType !== "PIECE") base += sheetSum;

    const tenureYears = e.hiredAt ? (dayUtc(to).getTime() - e.hiredAt.getTime()) / (365.25 * 864e5) : 0;
    const sickPct = tenureYears >= 8 ? st.sickPctLong : st.sickPctShort;
    let leavePay = 0, sickPay = 0, bonus = 0, penalty = 0;
    const hits: RuleHit[] = [];
    const debtsAlloc: { id: string; amount: number }[] = [];
    const withholdsAlloc: { id: string; amount: number }[] = [];
    const manualList: LineBreakdown["manual"] = [];
    let advanceFormula: string | undefined;
    let earned: number | undefined;

    if (kind === "FINAL") {
      leavePay = st.vacationPaid ? paidLeave * dailyAvg : 0;
      sickPay = (sick * dailyAvg * sickPct) / 100;
      // Avtomatik qoidalar — hamma uchun bir xil
      for (const r of rules) {
        if (tripOnly || !ruleFits(r, e.position)) continue;
        const amt = num(r.amount);
        let total = 0, n = 0;
        let detail = "";
        if (r.trigger === "LATE" || r.trigger === "EARLY_LEAVE") {
          const list = (r.trigger === "LATE" ? lateDays : earlyDays).filter((d) => d.min > r.graceMinutes);
          n = list.length;
          const mins = list.reduce((s, d) => s + d.min - r.graceMinutes, 0);
          total = r.perMinute ? amt * mins : amt * n;
          detail = r.perMinute ? `${n} kun, ${mins} daqiqa × ${money(amt)}` : `${n} kun × ${money(amt)}`;
        } else if (r.trigger === "ABSENT") {
          n = absent; total = amt * n; detail = `${n} kun × ${money(amt)}`;
        } else if (r.trigger === "NO_LATE_MONTH") {
          if (present > 0 && absent === 0 && !lateDays.some((d) => d.min > r.graceMinutes)) { n = 1; total = amt; detail = "kechikishsiz oy"; }
        } else if (r.trigger === "FULL_MONTH") {
          if (normInJob > 0 && present >= normInJob) { n = 1; total = amt; detail = `${present}/${normInJob} kun`; }
        }
        if (r.maxPerMonth != null && total > num(r.maxPerMonth)) { total = num(r.maxPerMonth); detail += ` (oyiga ko'pi ${money(total)})`; }
        if (total > 0) {
          hits.push({ rule: r.name, kind: r.kind, amount: r0(total), days: n, detail });
          if (r.kind === "BONUS") bonus += total; else penalty += total;
        }
      }
      // Brigada braki — sdelkadagi a'zolardan fond ulushi bo'yicha ushlanadi (summa brigadalar sahifasida tahrirlanadi)
      const bk = e.payType === "PIECE" && e.brigadeId ? brak.get(e.brigadeId) : undefined;
      const bkShare = shareOf.get(e.id) ?? 0;
      if (bk && bk.sum > 0 && bkShare > 0) {
        const amt = bk.sum * bkShare;
        hits.push({ rule: "Brigada braki", kind: "PENALTY", amount: r0(amt), days: bk.count, detail: `${money(bk.sum)} × ${Math.round(bkShare * 1000) / 10}% (${bk.count} ta yozuv)` });
        penalty += amt;
      }
      for (const it of sheetItems) if (it.brak > 0) {
        hits.push({ rule: "Brigada braki", kind: "PENALTY", amount: it.brak, days: 0, detail: `${it.brigade}: brak × ${it.hours} soat ulushi` });
        penalty += it.brak;
      }
      const carry = carryOf.get(e.id);
      if (carry) {
        // Kam berilgani — manfiy ushlanma (bonus emas): soliq o'tgan oyda ushlangan, ikki marta olinmasin
        hits.push({ rule: carry.amount > 0 ? CARRY_DEBT_RULE : CARRY_UNDER_RULE, kind: "PENALTY", amount: carry.amount, days: 0, detail: `${carry.docNo} (${monthTitle(carry.month)}) — ${carry.why}` });
        penalty += carry.amount;
      }
      // Ushlanmalar jadvalida «Qarz to'lovi» yozilgan bo'lsa — jadval ulushi o'rniga o'sha summa (pastda, qo'lda yozuvlar bilan)
      const loanManual = manual.filter((x) => x.employeeId === e.id && x.category === "LOAN").reduce((sm, x) => sm + num(x.amount), 0);
      if (loanManual > 0) debtsAlloc.push(...allocate(led.debts.filter((d) => d.employeeId === e.id && d.left > 0).map((d) => ({ id: d.id, left: d.left })), loanManual));
      for (const d of loanManual > 0 ? [] : nasiya.filter((x) => x.employeeId === e.id)) {
        debtsAlloc.push({ id: d.id, amount: d.amount });
        hits.push({ rule: "Qarz (nasiya)", kind: "PENALTY", amount: d.amount, days: 0, detail: `${d.n}/${d.of}-oy${d.carried > 0 ? ` (o'tgan oylardan ${money(d.carried)})` : ""} · jami ${money(d.total)}${d.note ? ` · ${d.note}` : ""}` });
        penalty += d.amount;
      }
      for (const k of kpi.filter((x) => x.employeeId === e.id && x.reward > 0)) {
        hits.push({ rule: `KPI: ${k.name}`, kind: "BONUS", amount: k.reward, days: 1, detail: `fakt ${k.fact ?? "—"} / reja ${k.target} ${k.unit} = ${k.pct ?? 0}%` });
        bonus += k.reward;
      }
      // Oylikdan qarz: Ushlanmalar jadvalida yozilmagan bo'lsa — Kirim-Chiqimda shu xodimga berilgan pul (0 yozilgan — ushlanmaydi)
      const sdWritten = manual.some((x) => x.employeeId === e.id && x.category === "SALARY_DEBT");
      const given = sdWritten ? [] : staffCash.get(e.id) ?? [];
      const givenSum = r0(given.reduce((sm, c) => sm + c.amount, 0));
      if (givenSum > 0) {
        const dm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
        hits.push({ rule: STAFF_CASH_RULE, kind: "PENALTY", amount: givenSum, days: given.length, detail: `Kirim-Chiqim: ${given.slice(0, 6).map((c) => `${dm(c.date)} ${c.amount < 0 ? `qaytardi ${money(-c.amount)}` : money(c.amount)}${c.carried ? " (o'tgan oy)" : ""}`).join(", ")}${given.length > 6 ? ` va yana ${given.length - 6}` : ""}` });
        penalty += givenSum;
      }
      // To'y puli: Ushlanmalar jadvalida yozilmagan bo'lsa — sozlamadagi summa avtomatik (0 yozilgan — ushlanmaydi);
      // shu oy ish haqi hisoblangan xodimdan
      const fundWritten = manual.some((x) => x.employeeId === e.id && x.category === "FUND");
      const fundAuto = r0(num(st.fundAmount));
      if (!fundWritten && fundAuto > 0 && base > 0) {
        hits.push({ rule: FUND_RULE, kind: "PENALTY", amount: fundAuto, days: 0, detail: "sozlamadagi summa — avtomatik" });
        penalty += fundAuto;
      }
      for (const m of manual.filter((x) => x.employeeId === e.id && num(x.amount) !== 0)) {
        manualList.push({ id: m.id, kind: m.kind, amount: num(m.amount), reason: m.reason, category: m.category });
        if (m.kind === "BONUS") bonus += num(m.amount); else penalty += num(m.amount);
      }
    } else {
      // Avans: xodimga qo'lda belgilangan summa bo'lsa — o'sha (Excel «Аванс наличка» kabi, davrda ishda bo'lsa);
      // aks holda shu kungacha hisoblangan summadan oylik bashorat × foiz (oklad, to'liq kelgan — oylikning foizi)
      earned = r0(base);
      const fixedAdv = num(e.advanceAmount);
      if (fixedAdv > 0) {
        base = lo <= hi ? r0(fixedAdv) : 0;
        advanceFormula = lo <= hi ? `qo'lda belgilangan avans: ${money(r0(fixedAdv))}` : "avans davrida ishda emas";
      } else {
        const projected = normPeriod > 0 ? (base * normMonth) / normPeriod : base;
        advanceFormula = `${money(r0(base))} (1–${advDay} kun) → oyga ${money(r0(projected))} × ${st.advancePct}%`;
        base = thousand((projected * st.advancePct) / 100);
      }
    }

    const adv = [
      ...advances.filter((a) => a.employeeId === e.id).map((a) => ({ docNo: a.run.docNo, amount: num(a.paid) })),
      ...sheetAdv.filter((a) => a.employeeId === e.id).map((a) => ({ docNo: a.sheet.docNo, amount: num(a.amount) })),
    ];
    const advanceSum = adv.reduce((s, a) => s + a.amount, 0);
    const gross = r0(base) + r0(leavePay) + r0(sickPay) + r0(bonus);
    const incomeTax = kind === "FINAL" ? r0((gross * Number(st.incomeTaxPct)) / 100) : 0;
    // Ijro / aliment: Ushlanmalar jadvalida yozilgan bo'lsa — o'sha (yozuvlarga taqsimlanadi), bo'lmasa daftardan avtomatik:
    // oylik summa yoki qo'lga tegadigan (yalpi − soliq) summaning foizi, umumiy qarz qoldig'idan oshmaydi
    if (kind === "FINAL") {
      const ws = led.withholds.filter((w) => w.employeeId === e.id);
      const alimManual = manual.filter((x) => x.employeeId === e.id && x.category === "ALIMENT").reduce((sm, x) => sm + num(x.amount), 0);
      if (alimManual > 0) withholdsAlloc.push(...allocate(ws.map((w) => ({ id: w.id, left: w.left })), alimManual));
      else for (const w of ws) {
        const want = w.monthly != null ? num(w.monthly) : w.percent != null ? ((gross - incomeTax) * num(w.percent)) / 100 : 0;
        const amt = r0(Math.max(0, Math.min(want, w.left ?? Infinity)));
        if (amt <= 0) continue;
        hits.push({ rule: w.kind === "MIB" ? "Ijro varaqasi" : "Aliment", kind: "PENALTY", amount: amt, days: 0, detail: `${w.caseNo ? `№${w.caseNo} · ` : ""}${w.monthly != null ? "oylik summa" : `${num(w.percent)}% qo'lga tegadigandan`}${w.left != null ? ` · qoldiq ${money(w.left)}` : ""}` });
        penalty += amt;
        withholdsAlloc.push({ id: w.id, amount: amt });
      }
    }
    const inps = kind === "FINAL" ? r0((gross * Number(st.inpsPct)) / 100) : 0;
    const employerTax = kind === "FINAL" ? r0((gross * Number(st.socialTaxPct)) / 100) : 0;
    const net = kind === "FINAL" ? gross - incomeTax - r0(penalty) - r0(advanceSum) : Math.max(0, gross - r0(advanceSum));
    if (kind === "FINAL" && net < 0) warnings.push(debtWarning(net));

    // Plastik qismi — faqat oy yakunida (avans naqd, Excel'dagidek), qo'lga tegadigandan oshmaydi
    const cardAmount = kind === "FINAL" && !e.docOnly ? Math.max(0, Math.min(net, r0(num(e.cardAmount)))) : 0;
    out.push({
      employeeId: e.id, fullName: e.fullName, position: e.position, payType: e.payType, rate, cardAmount, docOnly: e.docOnly, ...(earned != null ? { earned } : {}),
      normDays: normMonth, workedDays: present, workedMinutes: minutes, units: Math.round(units * 1000) / 1000,
      base: r0(base), leavePay: r0(leavePay), sickPay: r0(sickPay), bonus: r0(bonus), penalty: r0(penalty), gross,
      incomeTax, inps, advanceDeducted: r0(advanceSum), net, employerTax,
      breakdown: {
        period: { from: lo, to: hi }, normDays: normMonth, presentDays: present, paidLeaveDays: paidLeave, unpaidLeaveDays: unpaidLeave,
        sickDays: sick, absentDays: absent, dayoffDays: dayoff, minutes, dailyAvg: r0(dailyAvg), sickPct,
        ...(tabelDays ? { dayUnits: Math.round(dayUnits * 100) / 100, tabelDays } : {}),
        ...(holDays && e.payType !== "PIECE" ? { holidayDays: holDays, holidayExtra: Math.round(holUnits * 100) / 100 } : {}),
        ...(sheetItems.length ? { sheets: sheetItems } : {}),
        // Oy yakunida taqsimot har doim yoziladi (bo'sh bo'lsa ham) — daftar «ushlangan»ni shundan oladi, eski vedomostlarni ajratadi
        ...(kind === "FINAL" ? { debts: debtsAlloc, withholds: withholdsAlloc } : {}),
        ...(pieceInfo ? { piece: pieceInfo } : {}), rules: hits, manual: manualList, advances: adv,
        ...(advanceFormula ? { advanceFormula } : {}), warnings,
      },
    });
  }
  return out;
}

/** Vedomost qoidasi nomi: Kirim-Chiqimda xodimga berilgan pul (C2026 «Oylikdan qarz» ustuni — `vedomost-sheet.ts`). */
export const STAFF_CASH_RULE = "Kassadan berilgan";
/** To'y puli — sozlamadagi summa, avtomatik (Ushlanmalar jadvalida yozilmasa) */
export const FUND_RULE = "To'y puli";

const DEBT_WARNING = "Ushlanmalar hisoblangandan ko'p";
const debtWarning = (net: number) => `${DEBT_WARNING} — xodim qarzi ${money(-net)}: vedomost tasdiqlangach keyingi oy yakunida ushlanadi`;

/** O'tgan oy yakunidan qarz (ushlanadi) va kam berilgan qoldiq (manfiy ushlanma — qo'lgaga qo'shiladi); C2026 «Boshqa» ustuni. */
export const CARRY_DEBT_RULE = "O'tgan oydan qarz";
export const CARRY_UNDER_RULE = "O'tgan oydan qoldiq";
/** To'lov kutayotgan qator: berilmagan va «Berilmadi» deb belgilanmagan */
const OPEN_LINE = { paidAt: null, refusedAt: null, net: { gt: 0 } } satisfies Prisma.PayrollLineWhereInput;
type Carry = { amount: number; docNo: string; month: string; why: string };

/**
 * Oy yakunida ushlangan avans keyin tuzatilgan, lekin yakunga hali o'tkazilmagan bo'lsa (2026-12-23 gacha tahrirlar shunday
 * qolgan; yangilari — `applyAdvanceToFinal`) — farqi: hozirgi berilgan − ushlangan.
 * Avans varaqasi yakundagi `breakdown.advances` bilan hujjat raqami bo'yicha solishtiriladi.
 */
async function advanceDrift(tx: Prisma.TransactionClient | typeof db, lines: { employeeId: string; breakdown: unknown }[]) {
  const held = lines.flatMap((l) => (breakdownOf(l.breakdown)?.advances ?? []).map((a) => ({ employeeId: l.employeeId, docNo: a.docNo, amount: a.amount })));
  const out = new Map<string, { held: number; given: number; diff: number }>();
  if (!held.length) return out;
  const now = await tx.advanceLine.findMany({
    where: { givenAt: { not: null }, employeeId: { in: [...new Set(held.map((h) => h.employeeId))] }, sheet: { docNo: { in: [...new Set(held.map((h) => h.docNo))] } } },
    select: { employeeId: true, amount: true, sheet: { select: { docNo: true } } },
  });
  const given = new Map(now.map((a) => [`${a.employeeId}|${a.sheet.docNo}`, num(a.amount)]));
  for (const h of held) {
    const g = given.get(`${h.employeeId}|${h.docNo}`);
    if (g == null || r0(g) === r0(h.amount)) continue;
    const cur = out.get(h.employeeId) ?? { held: 0, given: 0, diff: 0 };
    out.set(h.employeeId, { held: cur.held + h.amount, given: cur.given + g, diff: cur.diff + r0(g) - r0(h.amount) });
  }
  return out;
}

/** Yopilgan oy avansi (varaqa / avans vedomosti bo'yicha): yakunda ushlangan summa va keyingi oy yakuni yopilgan bo'lsa — raqami (tuzatib bo'lmaydi). */
export async function closedAdvance(tx: Prisma.TransactionClient | typeof db, month: string, docNo: string, employeeIds: string[]) {
  const status = { in: ["SUBMITTED", "APPROVED", "PAID"] as PayrollStatus[] };
  const [fin, later] = await Promise.all([
    tx.payrollLine.findMany({ where: { employeeId: { in: employeeIds }, run: { kind: "FINAL", month, status } }, select: { employeeId: true, breakdown: true } }),
    tx.payrollLine.findMany({ where: { employeeId: { in: employeeIds }, run: { kind: "FINAL", month: { gt: month }, status } }, select: { employeeId: true, run: { select: { docNo: true } } } }),
  ]);
  const laterOf = new Map(later.map((l) => [l.employeeId, l.run.docNo]));
  return new Map(fin.flatMap((l) => {
    const a = breakdownOf(l.breakdown)?.advances.find((x) => x.docNo === docNo);
    return a ? [[l.employeeId, { held: a.amount, later: laterOf.get(l.employeeId) ?? null }] as const] : [];
  }));
}

/**
 * Yopilgan oy avansi tuzatildi — farqi shu oyning o'z yakuniga: xodim qatorida ushlangan avans va «Qo'lga» yangilanadi,
 * hisoblangan / soliq / boshqa ushlanmalar o'zgarmaydi. Berib bo'lingan qatorda berilgani o'zgarmaydi (pul harakati yo'q) —
 * farqi vedomostda ko'rinadi. To'lanadigan summa paydo bo'lsa yopilgan vedomost yana to'lovga ochiladi.
 */
export async function applyAdvanceToFinal(tx: Prisma.TransactionClient, a: { month: string; docNo: string; employeeId: string; amount: number }, userId: string): Promise<{ error: string } | { note: string }> {
  const status = { in: ["SUBMITTED", "APPROVED", "PAID"] as PayrollStatus[] };
  // Shu avansni ushlagan yakun — `closedAdvance` bilan bir xil (xodim qatori bo'yicha)
  const own = await tx.payrollLine.findMany({ where: { employeeId: a.employeeId, run: { month: a.month, kind: "FINAL", status } }, select: { breakdown: true, run: { select: { id: true, docNo: true } } } });
  const fin = own.find((l) => breakdownOf(l.breakdown)?.advances.some((x) => x.docNo === a.docNo))?.run;
  if (!fin) return { error: `${monthTitle(a.month)} oy yakuni yopilgan, bu avans esa u yerda ushlanmagan — avval oy yakuni vedomosti qoralamaga qaytarilsin` };
  // `payRun` / `unpayRun` bilan bir xil qulf — to'lov bilan bir vaqtda tushsa navbat bilan
  await tx.$queryRaw`SELECT id FROM "PayrollRun" WHERE id = ${fin.id} FOR UPDATE`;
  const line = await tx.payrollLine.findFirst({
    where: { runId: fin.id, employeeId: a.employeeId, run: { status } },
    select: { id: true, net: true, paid: true, paidAt: true, docOnly: true, advanceDeducted: true, cardAmount: true, breakdown: true, employee: { select: { cardAmount: true } }, run: { select: { status: true } } },
  });
  const bd = line ? breakdownOf(line.breakdown) : null;
  const held = bd?.advances.find((x) => x.docNo === a.docNo);
  if (!line || !bd || !held) return { error: STALE };
  const later = await laterFinal(tx, a.month, [a.employeeId]);
  if (later) return { error: `${later.run.docNo} (keyingi oy yakuni) ham yopilgan — avval o'sha vedomost qoralamaga qaytarilsin` };
  const delta = r0(a.amount) - r0(held.amount);
  const net = num(line.net) - delta, advanceDeducted = num(line.advanceDeducted) + delta;
  const warnings = [...bd.warnings.filter((w) => !w.startsWith(DEBT_WARNING)), ...(net < 0 ? [debtWarning(net)] : [])];
  const breakdown = { ...bd, advances: bd.advances.map((x) => (x === held ? { ...x, amount: a.amount } : x)), warnings };
  await tx.payrollLine.update({
    where: { id: line.id },
    data: {
      net, advanceDeducted, breakdown: breakdown as unknown as Prisma.InputJsonValue,
      ...(line.docOnly ? (line.paidAt ? { paid: Math.max(0, net) } : {}) : line.paidAt ? {} : { cardAmount: Math.max(0, Math.min(net, r0(num(line.employee.cardAmount)))) }),
    },
  });
  const all = await tx.payrollLine.findMany({ where: { runId: fin.id }, select: { net: true, paid: true, paidAt: true, refusedAt: true } });
  const left = all.some((l) => !l.paidAt && !l.refusedAt && num(l.net) > 0), anyPaid = all.some((l) => l.paidAt || l.refusedAt);
  await tx.payrollRun.update({
    where: { id: fin.id },
    data: {
      deductions: { increment: delta }, net: all.reduce((s, l) => s + Math.max(0, num(l.net)), 0), paid: all.reduce((s, l) => s + num(l.paid), 0),
      ...(line.run.status === "PAID" && left ? { status: "APPROVED" as const } : line.run.status === "APPROVED" && !left && anyPaid ? { status: "PAID" as const } : {}),
    },
  });
  await audit(tx, userId, "UPDATE", "PayrollLine", line.id, { net: num(line.net), advanceDeducted: num(line.advanceDeducted) }, { net, advanceDeducted, avans: a.docNo, ushlangan: held.amount, berilgan: a.amount, vedomost: fin.docNo });
  const paidDiff = line.paidAt && !line.docOnly ? net - num(line.paid) : 0;
  return { note: `${fin.docNo} (${monthTitle(a.month)}) oyligi: qo'lga ${money(num(line.net))} → ${money(net)}${paidDiff ? ` · oylik berib bo'lingan, berilgani hisobdan ${money(Math.abs(paidDiff))} ${paidDiff > 0 ? "kam" : "ko'p"}` : ""}` };
}

/** Oy yakuni qoralamaga qaytsa / bekor bo'lsa avans qayta ushlanadi — farqi keyingi yopilgan oyga o'tib bo'lgan bo'lsa mumkin emas. */
async function driftUsed(runId: string): Promise<string | null> {
  const run = await db.payrollRun.findUnique({ where: { id: runId }, select: { kind: true, month: true, lines: { select: { employeeId: true, breakdown: true } } } });
  if (run?.kind !== "FINAL") return null;
  const ids = [...(await advanceDrift(db, run.lines)).keys()];
  const later = ids.length ? await laterFinal(db, run.month, ids) : null;
  return later ? `${later.employee.fullName}: avans farqi ${later.run.docNo} (keyingi oy yakuni) ga o'tgan — avval o'sha vedomost qoralamaga qaytarilsin` : null;
}

/**
 * Oldingi oy yakunidan o'tadigan summa (musbat — ushlanadi, manfiy — qo'shiladi): har xodimning eng so'nggi tasdiqlangan
 * oy yakuni qatori. «Qo'lga» manfiy — ushlanmay qolgan qarz; kassasiz berilgani tahrirlangan (`editNoCashPaid`) — farqi;
 * avval tuzatilib, yakunga o'tkazilmagan avans (`advanceDrift`) — uning farqi ham qo'shiladi. «Berilmadi» — olinmagan oylik to'liq qo'shiladi.
 */
async function prevCarry(month: string, ids: string[]): Promise<Map<string, Carry>> {
  const prev = await db.payrollLine.findMany({
    where: { employeeId: { in: ids }, run: { kind: "FINAL", month: { lt: month }, status: { in: ["APPROVED", "PAID"] } } },
    orderBy: { run: { month: "desc" } },
    select: { employeeId: true, net: true, paid: true, paidAt: true, refusedAt: true, docOnly: true, breakdown: true, run: { select: { docNo: true, month: true } } },
  });
  const last = [...new Map(prev.slice().reverse().map((l) => [l.employeeId, l])).values()];
  const advOf = await advanceDrift(db, last);
  const out = new Map<string, Carry>();
  for (const l of last) {
    const net = num(l.net), diff = l.paidAt && !l.docOnly ? r0(num(l.paid) - net) : 0;
    const adv = advOf.get(l.employeeId);
    const why: string[] = [];
    let amount = 0;
    if (net < 0) { amount += r0(-net); why.push("ushlanmay qolgan"); }
    else if (l.refusedAt && !l.paidAt && !l.docOnly && net > 0) { amount -= r0(net); why.push(`berilmagan ${money(net)}`); }
    else if (diff !== 0) { amount += diff; why.push(`hisob ${money(net)}, berilgan ${money(num(l.paid))}`); }
    if (adv) { amount += adv.diff; why.push(`avans: ushlangan ${money(adv.held)}, berilgan ${money(adv.given)}`); }
    if (amount !== 0) out.set(l.employeeId, { amount, docNo: l.run.docNo, month: l.run.month, why: why.join("; ") });
  }
  return out;
}

/** «Berilmadi» summasi keyingi yopilgan oy yakuniga qo'shilgan xodim — bo'lsa xato matni (qayta berilsa ikki marta to'lanadi). */
async function refusedCarried(tx: Prisma.TransactionClient | typeof db, run: { docNo: string; month: string; kind: PayrollKind }, employeeIds: string[]): Promise<string | null> {
  if (run.kind !== "FINAL" || !employeeIds.length) return null;
  const later = await tx.payrollLine.findMany({
    where: { employeeId: { in: employeeIds }, run: { kind: "FINAL", month: { gt: run.month }, status: { in: ["SUBMITTED", "APPROVED", "PAID"] } } },
    select: { breakdown: true, employee: { select: { fullName: true } }, run: { select: { docNo: true } } },
  });
  const hit = later.find((l) => breakdownOf(l.breakdown)?.rules.some((h) => (h.rule === CARRY_UNDER_RULE || h.rule === CARRY_DEBT_RULE) && h.detail.startsWith(`${run.docNo} (`)));
  return hit ? `${hit.employee.fullName}: berilmagan oylik ${hit.run.docNo} (keyingi oy yakuni) ga qo'shilgan — avval o'sha vedomost qoralamaga qaytarilsin` : null;
}

/** Qoralamaga qaytarish / bekor qilishdan oldin: «Berilmadi» summasi keyingi oyga o'tib bo'lganmi. */
async function runRefusedCarried(runId: string): Promise<string | null> {
  const run = await db.payrollRun.findUnique({ where: { id: runId }, select: { docNo: true, month: true, kind: true, lines: { where: { refusedAt: { not: null } }, select: { employeeId: true } } } });
  return run ? refusedCarried(db, run, run.lines.map((l) => l.employeeId)) : null;
}

/** Qoralama oy yakunidagi o'tgan oy qoldig'i hozirgisiga mos emasmi (hisobdan keyin tahrirlangan) — eskirgan xodim. */
async function carryStale(runId: string, month: string): Promise<string | null> {
  const lines = await db.payrollLine.findMany({ where: { runId }, select: { employeeId: true, breakdown: true, employee: { select: { fullName: true } } } });
  const now = await prevCarry(month, lines.map((l) => l.employeeId));
  const bad = lines.find((l) => {
    const was = (breakdownOf(l.breakdown)?.rules ?? []).filter((h) => h.rule === CARRY_DEBT_RULE || h.rule === CARRY_UNDER_RULE).reduce((s, h) => s + h.amount, 0);
    return was !== (now.get(l.employeeId)?.amount ?? 0);
  });
  return bad ? `Vedomost hisoblangandan keyin o'tgan oydan qoldiq (${bad.employee.fullName}) o'zgargan — avval «Qayta hisoblash» ni bosing` : null;
}

/** Shu xodimlarning keyingi oy yakuni yopilganmi — o'tgan oy farqi unda hisobga olingan, endi o'zgarmasin. */
const laterFinal = (tx: Prisma.TransactionClient | typeof db, month: string, employeeIds: string[]) => tx.payrollLine.findFirst({
  where: { employeeId: { in: employeeIds }, run: { kind: "FINAL", month: { gt: month }, status: { in: ["SUBMITTED", "APPROVED", "PAID"] } } },
  select: { employee: { select: { fullName: true } }, run: { select: { docNo: true } } },
});

const pieceBrigades = (emps: Emp[]) => [...new Set(emps.filter((e) => e.payType === "PIECE").map((e) => e.brigadeId).filter((x): x is string => !!x))];

// ───────────────────────── Vedomost ─────────────────────────

const KIND_CODE: Record<PayrollKind, string> = { ADVANCE: "A", FINAL: "Y", EXTRA: "X" };
async function nextRunNo(tx: Prisma.TransactionClient, month: string, kind: PayrollKind) {
  const head = `IH-${month}-${KIND_CODE[kind]}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"docno:" + head}))`;
  // Eng katta raqamdan keyingisi (soni emas): bekor qilingan vedomost o'chirilgach (`deleteRun`) raqam takrorlanmasin
  const docs = await tx.payrollRun.findMany({ where: { docNo: { startsWith: head } }, select: { docNo: true } });
  const n = Math.max(0, ...docs.map((d) => (d.docNo === head ? 1 : Number(d.docNo.slice(head.length).replace(/^-/, "")) || 0)));
  return kind === "EXTRA" ? `${head}${n + 1}` : n ? `${head}-${n + 1}` : head;
}

async function writeLines(tx: Prisma.TransactionClient, runId: string, lines: CalcLine[]) {
  await tx.payrollLine.deleteMany({ where: { runId } }); // faqat DRAFT da (pul yo'q) — qayta hisob
  if (lines.length) {
    await tx.payrollLine.createMany({
      data: lines.map((l) => ({
        runId, employeeId: l.employeeId, payType: l.payType, rate: l.rate, normDays: l.normDays, workedDays: l.workedDays, workedMinutes: l.workedMinutes,
        units: l.units, base: l.base, leavePay: l.leavePay, sickPay: l.sickPay, bonus: l.bonus, penalty: l.penalty, gross: l.gross,
        incomeTax: l.incomeTax, inps: l.inps, advanceDeducted: l.advanceDeducted, net: l.net, employerTax: l.employerTax, cardAmount: l.cardAmount, docOnly: l.docOnly,
        breakdown: l.breakdown as unknown as Prisma.InputJsonValue,
      })),
    });
  }
  const t = totals(lines);
  await tx.payrollRun.update({ where: { id: runId }, data: { ...t, calculatedAt: new Date() } });
  return t;
}
const totals = (lines: { gross: number; incomeTax: number; penalty: number; advanceDeducted: number; net: number; employerTax: number }[]) => ({
  gross: lines.reduce((s, l) => s + l.gross, 0),
  deductions: lines.reduce((s, l) => s + l.incomeTax + l.penalty + l.advanceDeducted, 0),
  net: lines.reduce((s, l) => s + Math.max(0, l.net), 0),
  employerTax: lines.reduce((s, l) => s + l.employerTax, 0),
});

/** Oy uchun avans yoki yakuniy vedomostni hisoblash (bor qoralama bo'lsa — qayta hisoblanadi). */
export async function calculateRun(month: string, kind: Exclude<PayrollKind, "EXTRA">, user: PayrollWho): Promise<{ id?: string; error?: string; note?: string }> {
  if (!canPayroll(user, "calc")) return { error: "Ish haqini otdel kadr yoki buxgalteriya hisoblaydi" };
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: "Oy noto'g'ri" };
  if (month > today().slice(0, 7)) return { error: "Kelajak oyi uchun hisoblab bo'lmaydi" };
  const lines = await calculate(month, kind);
  if (!lines.length) return { error: "Shu oyda ishlagan xodim topilmadi" };
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"payroll:" + month + kind}))`;
    const cur = await tx.payrollRun.findFirst({ where: { month, kind, status: { not: "CANCELLED" } } });
    if (cur && cur.status !== "DRAFT") return { error: `${cur.docNo} allaqachon ${cur.status === "SUBMITTED" ? "direktor tasdig'ida" : "tasdiqlangan"} — qayta hisoblash uchun avval qoralamaga qaytarilsin` };
    const run = cur ?? await tx.payrollRun.create({ data: { docNo: await nextRunNo(tx, month, kind), month, kind, createdById: user.userId } });
    const t = await writeLines(tx, run.id, lines);
    await audit(tx, user.userId, cur ? "UPDATE" : "CREATE", "PayrollRun", run.id, cur ? { gross: cur.gross, net: cur.net } : undefined, { docNo: run.docNo, month, kind, lines: lines.length, ...t });
    return { id: run.id, note: `${run.docNo}: ${lines.length} xodim, qo'lga ${money(t.net)}${cur ? " (qayta hisoblandi)" : ""}` };
  }, { timeout: 60_000 });
}

/** Qoralama vedomostni qayta hisoblash (veb «Qayta hisoblash» va mobil kartochka) — alohida to'lov (EXTRA) qayta hisoblanmaydi. */
export async function recalculateRun(id: string, user: PayrollWho): Promise<{ id?: string; error?: string; note?: string }> {
  const run = await db.payrollRun.findUnique({ where: { id }, select: { month: true, kind: true } });
  if (!run || run.kind === "EXTRA") return { error: "Bu vedomost qayta hisoblanmaydi" };
  return calculateRun(run.month, run.kind, user);
}

/** Tasdiqlangan avans arizasi → bitta xodimga alohida vedomost (darhol tasdiqlangan — to'lovga). Ariza tranzaksiyasi ichida. */
export async function createAdvancePayout(tx: Prisma.TransactionClient, input: { employeeId: string; amount: number; requestId: string; docNo: string }, userId: string): Promise<string> {
  const month = today().slice(0, 7);
  const e = await tx.employee.findUniqueOrThrow({ where: { id: input.employeeId }, select: { payType: true, tariffRate: true } });
  const amount = Math.round(input.amount);
  const run = await tx.payrollRun.create({
    data: { docNo: await nextRunNo(tx, month, "EXTRA"), month, kind: "EXTRA", status: "APPROVED", submittedAt: new Date(), approvedAt: new Date(), approvedById: userId, createdById: userId, gross: amount, net: amount, note: `Avans arizasi ${input.docNo}` },
  });
  await tx.payrollLine.create({
    data: {
      runId: run.id, employeeId: input.employeeId, payType: e.payType, rate: num(e.tariffRate), base: amount, gross: amount, net: amount,
      breakdown: { period: { from: `${month}-01`, to: today() }, normDays: 0, presentDays: 0, paidLeaveDays: 0, unpaidLeaveDays: 0, sickDays: 0, absentDays: 0, dayoffDays: 0, minutes: 0, dailyAvg: 0, sickPct: 0, rules: [], manual: [], advances: [], advanceFormula: `Avans arizasi ${input.docNo}`, warnings: [] } satisfies LineBreakdown as unknown as Prisma.InputJsonValue,
    },
  });
  await audit(tx, userId, "CREATE", "PayrollRun", run.id, undefined, { docNo: run.docNo, kind: "EXTRA", amount, requestId: input.requestId });
  return run.id;
}

async function transition(id: string, from: PayrollStatus[], data: Prisma.PayrollRunUpdateManyMutationInput, userId: string, label: string, extra: Prisma.PayrollRunWhereInput = {}) {
  return db.$transaction(async (tx) => {
    const before = await tx.payrollRun.findUnique({ where: { id }, select: { status: true, docNo: true, month: true, kind: true, net: true, paid: true } });
    if (!before) throw new PayrollError("Vedomost topilmadi");
    const n = await tx.payrollRun.updateMany({ where: { ...extra, id, status: { in: from } }, data });
    if (n.count === 0) throw new PayrollError(STALE);
    await audit(tx, userId, "STATUS_CHANGE", "PayrollRun", id, { status: before.status }, { status: data.status, action: label });
    return before;
  });
}
const wrap = async <T>(fn: () => Promise<T>): Promise<T | { error: string }> => {
  try { return await fn(); } catch (e) { if (e instanceof PayrollError) return { error: e.message }; throw e; }
};

/**
 * Vedomost hisoblangandan keyin uning asosi o'zgarganmi (direktor tasdig'i yo'q — tasdiqlash shu tekshiruvdan o'tadi):
 * shu oy davomati / tabeli, ushlanma va jarima-bonus yozuvlari, oy yakunida — xodim qarzlari va ijro/aliment daftari.
 * O'zgargan bo'lsa — matn («Qayta hisoblash» kerak), aks holda null.
 */
async function staleReason(run: { month: string; kind: PayrollKind; calculatedAt: Date | null }): Promise<string | null> {
  const c = run.calculatedAt;
  if (!c || run.kind === "EXTRA") return null;
  const days = monthDays(run.month);
  // Avans faqat 1–advanceDay kunlar bo'yicha — keyingi kunlardagi belgi (kiosk «Ketdi») uni eskirtirmaydi
  const last = run.kind === "ADVANCE" ? Math.min(days.length, (await payrollSettings()).advanceDay) : days.length;
  const from = dayUtc(days[0]!.iso), to = dayUtc(days[last - 1]!.iso);
  const after = { gt: c };
  const [att, adj, debt, wh] = await Promise.all([
    db.attendance.findFirst({ where: { date: { gte: from, lte: to }, updatedAt: after }, select: { employee: { select: { fullName: true } } } }),
    db.payAdjustment.findFirst({ where: { month: run.month, updatedAt: after }, select: { employee: { select: { fullName: true } } } }),
    run.kind === "FINAL" ? db.employeeDebt.findFirst({ where: { OR: [{ createdAt: after }, { cancelledAt: after }] }, select: { employee: { select: { fullName: true } } } }) : null,
    run.kind === "FINAL" ? db.withholding.findFirst({ where: { OR: [{ createdAt: after }, { cancelledAt: after }] }, select: { employee: { select: { fullName: true } } } }) : null,
  ]);
  const what = att ? `davomat / tabel (${att.employee.fullName})` : adj ? `ushlanma yoki jarima-bonus (${adj.employee.fullName})` : debt ? `xodim qarzi (${debt.employee.fullName})` : wh ? `ijro / aliment (${wh.employee.fullName})` : null;
  return what ? `Vedomost hisoblangandan keyin ${what} o'zgargan — avval «Qayta hisoblash» ni bosing` : null;
}

export async function submitRun(id: string, user: PayrollWho) {
  if (!canPayroll(user, "calc")) return { error: "Ruxsat yo'q" };
  // Oy yakuni: o'tgan oy vedomosti shu qoralamadan keyin qayta hisoblangan bo'lsa — kassadan o'tgan pul (Oylikdan qarz)
  // eskirgan, ikki marta ushlanmasin: avval qayta hisoblash kerak
  const cur = await db.payrollRun.findUnique({ where: { id }, select: { kind: true, month: true, calculatedAt: true } });
  const stale = cur ? await staleReason(cur) : null;
  if (stale) return { error: stale };
  if (cur?.kind === "FINAL" && cur.calculatedAt) {
    const prev = await db.payrollRun.findFirst({ where: { kind: "FINAL", month: shiftMonth(cur.month, -1), status: { not: "CANCELLED" }, calculatedAt: { gt: cur.calculatedAt } }, select: { docNo: true } });
    if (prev) return { error: `${prev.docNo} (o'tgan oy) shu vedomostdan keyin qayta hisoblangan — avval «Qayta hisoblash» ni bosing` };
  }
  // Oy yakuni avans / alohida to'lovlarni faqat to'langanini ushlaydi (`calculate`): to'lanmagani yakun yopilgach to'lansa
  // yoki hisobdan keyin to'langan bo'lsa — hech qaysi vedomostda ushlanmay qoladi (ikki marta to'lov)
  if (cur?.kind === "FINAL") {
    const carry = await carryStale(id, cur.month);
    if (carry) return { error: carry };
    const other = { month: cur.month, kind: { in: ["ADVANCE", "EXTRA"] as PayrollKind[] } };
    const pending = await db.payrollLine.findFirst({ where: { ...OPEN_LINE, run: { ...other, status: { in: ["SUBMITTED", "APPROVED"] } } }, select: { run: { select: { docNo: true } } } });
    if (pending) return { error: `${pending.run.docNo} (avans / alohida to'lov) hali to'lanmagan — avval to'lang yoki bekor qiling, keyin yakuniy vedomostni qayta hisoblang` };
    const late = cur.calculatedAt ? await db.payrollLine.findFirst({ where: { paidAt: { gt: cur.calculatedAt }, run: other }, select: { run: { select: { docNo: true } } } }) : null;
    if (late) return { error: `${late.run.docNo} shu vedomost hisoblangandan keyin to'langan — avval «Qayta hisoblash» ni bosing (avans ushlansin)` };
    // Avans varaqasi (Ish haqi → Avans): jo'natilgan, hali berilmagan qator — yakun yopilgach berilsa ushlanmay qoladi;
    // hisobdan keyin berilgan / bekor qilingan — vedomostdagi avans eskirgan
    const avPending = await db.advanceLine.findFirst({ where: { givenAt: null, refusedAt: null, amount: { gt: 0 }, sheet: { month: cur.month, status: "SENT" } }, select: { sheet: { select: { docNo: true } } } });
    if (avPending) return { error: `${avPending.sheet.docNo} (avans varaqasi) hali to'liq berilmagan — avval bering yoki varaqani yoping, keyin yakuniy vedomostni qayta hisoblang` };
    // Kassasiz berilgan avans vedomosti summasi keyin tahrirlangan (`editNoCashPaid`) — hisobdagi avans eskirgan
    const [advPaid, finLines] = await Promise.all([
      db.payrollLine.findMany({ where: { paid: { gt: 0 }, run: { ...other, status: { in: ["APPROVED", "PAID"] } } }, select: { employeeId: true, paid: true, run: { select: { docNo: true } } } }),
      db.payrollLine.findMany({ where: { runId: id }, select: { employeeId: true, breakdown: true } }),
    ]);
    const finOf = new Map(finLines.map((l) => [l.employeeId, breakdownOf(l.breakdown)]));
    const edited = advPaid.find((a) => { const x = finOf.get(a.employeeId)?.advances.find((v) => v.docNo === a.run.docNo); return x && x.amount !== num(a.paid); });
    if (edited) return { error: `${edited.run.docNo} da berilgan summa shu vedomost hisoblangandan keyin o'zgargan — avval «Qayta hisoblash» ni bosing (avans to'g'ri ushlansin)` };
    const avLate = cur.calculatedAt ? await db.advanceLine.findFirst({ where: { changedAt: { gt: cur.calculatedAt }, sheet: { month: cur.month } }, select: { sheet: { select: { docNo: true } } } }) : null;
    if (avLate) return { error: `${avLate.sheet.docNo} avansi shu vedomost hisoblangandan keyin o'zgargan — avval «Qayta hisoblash» ni bosing (avans ushlansin)` };
  }
  return wrap(async () => {
    // Direktor tasdig'i yo'q (Otabek 2026-12-08): hisoblovchi tasdiqlaydi — darhol to'lovga, ushlanmalar «ushlangan» bo'ladi
    const now = new Date();
    const r = await transition(id, ["DRAFT"], { status: "APPROVED", submittedAt: now, approvedAt: now, approvedById: user.userId, rejectNote: null }, user.userId, "approve");
    await markDocOnlyPaid(id, user.userId);
    notifyAfter(() => notifyRoles(["CASHIER", "HR"], { type: "PAYROLL_APPROVED", title: `${r.docNo} tasdiqlandi — to'lovga`, body: `${monthTitle(r.month)} · ${PAYROLL_KIND_LABEL[r.kind]} · ${money(num(r.net))}`, link: { key: "ish-haqi", id } }, { except: user.userId }));
    notifyAfter(() => notifyPayslips(id, r.docNo, r.month, r.kind));
    return { ok: true as const, note: "Tasdiqlandi — kassa to'laydi, xodimlarga hisob-kitobi yuborildi" };
  });
}

/**
 * Faqat hujjat uchun ishlaydigan xodimlar qatori — tasdiqlanganda o'zi kassasiz «berildi» (pul kassadan chiqmaydi,
 * kassirga to'lov ro'yxatida chiqmaydi). Hammasi shunday bo'lsa vedomost yopiladi.
 */
async function markDocOnlyPaid(runId: string, userId: string) {
  await db.$transaction(async (tx) => {
    const lines = await tx.payrollLine.findMany({ where: { runId, docOnly: true, paidAt: null, net: { gt: 0 } }, select: { id: true, net: true } });
    if (!lines.length) return;
    const now = new Date();
    for (const l of lines) await tx.payrollLine.updateMany({ where: { id: l.id, paidAt: null }, data: { paid: l.net, paidAt: now, paidById: userId, cashTxId: null, cardTxId: null } });
    const left = await tx.payrollLine.count({ where: { runId, ...OPEN_LINE } });
    const paidSum = await tx.payrollLine.aggregate({ where: { runId }, _sum: { paid: true } });
    await tx.payrollRun.update({ where: { id: runId }, data: { paid: paidSum._sum.paid ?? 0, ...(left === 0 ? { status: "PAID" } : {}) } });
    await audit(tx, userId, "UPDATE", "PayrollRun", runId, undefined, { kassasiz: true, hujjatUchun: true, tolandi: lines.length, summa: lines.reduce((s, l) => s + num(l.net), 0), lineIds: lines.map((l) => l.id), qoldi: left });
  });
}

/** Qaytarish / bekor qilishdan oldin: «hujjat uchun» qatorlarning avtomatik «berildi» belgisi olinadi (pul harakati yo'q). */
async function clearDocOnlyPaid(runId: string) {
  await db.$transaction(async (tx) => {
    const n = await tx.payrollLine.updateMany({ where: { runId, docOnly: true, paidAt: { not: null }, cashTxId: null }, data: { paid: 0, paidAt: null, paidById: null } });
    if (!n.count) return;
    const paidSum = await tx.payrollLine.aggregate({ where: { runId }, _sum: { paid: true } });
    await tx.payrollRun.updateMany({ where: { id: runId }, data: { paid: paidSum._sum.paid ?? 0 } });
    await tx.payrollRun.updateMany({ where: { id: runId, status: "PAID" }, data: { status: "APPROVED" } });
  });
}

/** Tasdiqlangan vedomost: har xodimga alohida xabar — qancha hisoblandi, ushlandi va qo'lga tegadi (ilovada «Oyligim»). */
async function notifyPayslips(runId: string, docNo: string, month: string, kind: PayrollKind) {
  const lines = await db.payrollLine.findMany({ where: { runId, net: { gt: 0 }, docOnly: false }, select: { employeeId: true, gross: true, net: true, cardAmount: true } });
  for (const l of lines) {
    const gross = num(l.gross), net = num(l.net), card = Math.min(net, num(l.cardAmount));
    const parts = [
      kind === "FINAL" ? `Hisoblandi ${money(gross)}` : null,
      kind === "FINAL" && gross - net > 0 ? `ushlanma ${money(gross - net)}` : null,
      `qo'lga ${money(net)}`,
      card > 0 ? `(plastikka ${money(card)}, naqd ${money(net - card)})` : null,
    ].filter(Boolean).join(" · ");
    await notifyEmployees([l.employeeId], { type: "PAYROLL_SLIP", title: `${PAYROLL_KIND_LABEL[kind]} — ${monthTitle(month)}`, body: `${parts}. Kassadan olib, vedomostga imzo qo'ying · ${docNo}`, link: { key: "oyligim", id: runId }, channel: "oddiy" });
  }
}

export async function approveRun(id: string, user: PayrollWho) {
  // Eski (direktor tasdig'ida qolgan) vedomostlar uchun: hisoblovchi ham tasdiqlaydi
  if (!canPayroll(user, "approve") && !canPayroll(user, "calc")) return { error: "Ruxsat yo'q" };
  const cur = await db.payrollRun.findUnique({ where: { id }, select: { kind: true, month: true, calculatedAt: true } });
  const stale = cur ? await staleReason(cur) : null;
  if (stale) return { error: `${stale} (avval qoralamaga qaytaring)` };
  const carry = cur?.kind === "FINAL" ? await carryStale(id, cur.month) : null;
  if (carry) return { error: `${carry} (avval qoralamaga qaytaring)` };
  return wrap(async () => {
    const r = await transition(id, ["SUBMITTED"], { status: "APPROVED", approvedById: user.userId, approvedAt: new Date() }, user.userId, "approve");
    await markDocOnlyPaid(id, user.userId);
    notifyAfter(() => notifyRoles(["CASHIER", "HR"], { type: "PAYROLL_APPROVED", title: `${r.docNo} tasdiqlandi — to'lovga`, body: `${monthTitle(r.month)} · ${PAYROLL_KIND_LABEL[r.kind]} · ${money(num(r.net))}`, link: { key: "ish-haqi", id } }, { except: user.userId }));
    // Har xodimga o'z hisob-kitobi (ilovada «Oyligim» — to'liq tafsilot): hisoblangan, ushlanma, qo'lga
    notifyAfter(() => notifyPayslips(id, r.docNo, r.month, r.kind));
    return { ok: true as const, note: "Tasdiqlandi — kassa to'laydi, xodimlarga hisob-kitobi yuborildi" };
  });
}

/**
 * Qoralamaga qaytarish (izoh bilan) — tuzatib, qayta hisoblab, qayta tasdiqlanadi. Direktor tasdig'i yo'q bo'lgani uchun
 * hisoblovchi ham qaytaradi, lekin faqat hali hech kimga pul berilmagan bo'lsa (`paid = 0`; to'lov qulfi `payRun` da).
 */
export async function returnRun(id: string, note: string, user: PayrollWho) {
  if (!canPayroll(user, "approve") && !canPayroll(user, "calc")) return { error: "Ruxsat yo'q" };
  if (!note.trim()) return { error: "Qaytarish sababini yozing" };
  // «Hujjat uchun» qatorlar (kassasiz, tasdiqda o'zi belgilangan) to'lov hisoblanmaydi — qaytarishda belgisi olinadi
  const realPaid = await db.payrollLine.count({ where: { runId: id, paid: { gt: 0 }, docOnly: false } });
  if (realPaid) return { error: "To'lov qilingan — avval to'lovni bekor qiling (direktor), keyin qaytaring" };
  const used = await driftUsed(id) ?? await runRefusedCarried(id);
  if (used) return { error: used };
  return wrap(async () => {
    await clearDocOnlyPaid(id);
    const r = await transition(id, ["SUBMITTED", "APPROVED"], { status: "DRAFT", rejectNote: note.trim().slice(0, 500), approvedAt: null, approvedById: null }, user.userId, "return", { paid: 0 });
    // Qoralama qayta tasdiqlanganda «Berilmadi» belgisi eskisidan qolmasin
    await db.payrollLine.updateMany({ where: { runId: id, refusedAt: { not: null } }, data: REFUSE_CLEAR });
    notifyAfter(() => notifyRoles(["HR", "ACCOUNTING"], { type: "PAYROLL_RETURNED", title: `${r.docNo} qaytarildi`, body: note, link: { key: "ish-haqi", id } }));
    return { ok: true as const, note: "Qoralamaga qaytarildi" };
  });
}

/** Bekor qilish — faqat direktor va faqat hali hech kimga pul berilmagan bo'lsa. */
export async function cancelRun(id: string, reason: string, user: PayrollWho) {
  if (user.role !== "DIRECTOR") return { error: "Vedomostni faqat direktor bekor qiladi" };
  if (reason.trim().length < 3) return { error: "Bekor qilish sababini yozing" };
  return wrap(async () => {
    const paid = await db.payrollLine.count({ where: { runId: id, paid: { gt: 0 }, docOnly: false } });
    if (paid) throw new PayrollError("To'lov qilingan vedomost bekor qilinmaydi");
    const used = await driftUsed(id) ?? await runRefusedCarried(id);
    if (used) throw new PayrollError(used);
    await clearDocOnlyPaid(id);
    await transition(id, ["DRAFT", "SUBMITTED", "APPROVED"], { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason.trim(), cancelledById: user.userId }, user.userId, "cancel");
    return { ok: true as const, note: "Vedomost bekor qilindi" };
  });
}

/**
 * Bekor qilingan vedomostni ro'yxatdan butunlay o'chirish — faqat direktor. Pul yozuvi bor qator bo'lsa rad etiladi.
 * Vedomostning o'zi va qatorlari AuditLog'da qoladi (kim, qachon, nima o'chgani).
 */
export async function deleteRun(id: string, user: PayrollWho) {
  if (user.role !== "DIRECTOR") return { error: "Vedomostni faqat direktor o'chiradi" };
  return wrap(async () => db.$transaction(async (tx) => {
    const run = await tx.payrollRun.findUnique({ where: { id }, include: { lines: { select: { employeeId: true, gross: true, net: true, paid: true, employee: { select: { fullName: true } } } } } });
    if (!run) throw new PayrollError("Vedomost topilmadi — allaqachon o'chirilgan");
    if (run.status !== "CANCELLED") throw new PayrollError("Faqat bekor qilingan vedomost o'chiriladi — avval «Bekor qilish»");
    if (num(run.paid) > 0 || run.lines.some((l) => num(l.paid) > 0)) throw new PayrollError("Bu vedomostda to'lov yozuvi bor — o'chirib bo'lmaydi");
    await tx.hrRequest.updateMany({ where: { payrollRunId: id }, data: { payrollRunId: null } });
    const n = await tx.payrollRun.deleteMany({ where: { id, status: "CANCELLED" } });
    if (n.count === 0) throw new PayrollError(STALE);
    await audit(tx, user.userId, "DELETE", "PayrollRun", id, {
      docNo: run.docNo, month: run.month, kind: run.kind, gross: run.gross, net: run.net, cancelReason: run.cancelReason, cancelledAt: run.cancelledAt, cancelledById: run.cancelledById,
      qatorlar: run.lines.map((l) => ({ xodim: l.employee.fullName, employeeId: l.employeeId, gross: num(l.gross), net: num(l.net) })),
    });
    return { ok: true as const, note: `${run.docNo} o'chirildi` };
  }));
}

/**
 * Kassadan to'lash: tanlangan (yoki hamma) to'lanmagan qatorlar — bitta "Ish haqi" chiqimi. Kassa qoldig'i qulf ostida
 * tekshiriladi; qatorlar shartli yoziladi (ikki marta bosish ikki marta to'lamaydi).
 */
export async function payRun(id: string, input: { cashAccountId: string; bankAccountId?: string | null; lineIds?: string[] | null; note?: string | null; noCash?: boolean }, user: PayrollWho) {
  if (!canPayroll(user, "pay")) return { error: "Ish haqini kassir to'laydi" };
  // «Kassasiz berildi»: pul kassadan chiqmaydi (oldin boshqa yo'l bilan berilgan) — direktor yoki pay_nocash (kassir), chiqim yozilmaydi
  const noCash = input.noCash === true;
  if (noCash && !canPayNoCash(user)) return { error: "Kassasiz «berildi» belgisini qo'yish huquqi yo'q" };
  const run = await db.payrollRun.findUnique({ where: { id }, select: { id: true, docNo: true, status: true, month: true, kind: true } });
  if (!run) return { error: "Vedomost topilmadi" };
  if (run.status !== "APPROVED") return { error: run.status === "PAID" ? "Vedomost to'liq to'langan" : "Vedomost hali tasdiqlanmagan" };
  // Avans / alohida to'lov: oy yakuni yopilgan bo'lsa (yuborilgan / tasdiqlangan) — u bu pulni ushlamaydi, ikki marta to'lanadi
  if (run.kind !== "FINAL") {
    const fin = await db.payrollRun.findFirst({ where: { month: run.month, kind: "FINAL", status: { in: ["SUBMITTED", "APPROVED", "PAID"] } }, select: { docNo: true } });
    if (fin) return { error: `${fin.docNo} (oy yakuni) yopilgan — bu to'lov yakunda ushlanmay qoladi. Avval oy yakuni vedomostini qoralamaga qaytaring yoki bu vedomostni bekor qiling` };
  }
  const acc = !noCash && input.cashAccountId ? await db.cashAccount.findUnique({ where: { id: input.cashAccountId } }) : null;
  if (!noCash && (!acc || !acc.isActive)) return { error: "Kassa / hisob tanlanmagan" };
  // Plastik qismi (qatordagi `cardAmount`) — alohida hisobdan (bank); tanlanmasa plastik qismi bo'lgan qator to'lanmaydi
  const bank = !noCash && input.bankAccountId ? await db.cashAccount.findUnique({ where: { id: input.bankAccountId } }) : null;
  if (!noCash && input.bankAccountId && (!bank || !bank.isActive)) return { error: "Plastik uchun hisob topilmadi" };

  return wrap(async () => {
    const res = await db.$transaction(async (tx) => {
      // Vedomost qatori qulfi: to'lash va to'lovni bekor qilish (`unpayRun`) navbat bilan — «qolmadi» hisobi eski bo'lmasin
      const locked = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "PayrollRun" WHERE id = ${id} FOR UPDATE`;
      // Qulf kutilgan paytda vedomost qoralamaga qaytarilgan bo'lishi mumkin (`returnRun`)
      if (locked[0]?.status !== "APPROVED") throw new PayrollError(STALE);
      const lines = await tx.payrollLine.findMany({
        // Faqat hujjat uchun qatorlar kassadan to'lanmaydi (faqat kassasiz belgi)
        where: { runId: id, ...OPEN_LINE, ...(noCash ? {} : { docOnly: false }), ...(input.lineIds?.length ? { id: { in: input.lineIds } } : {}) },
        select: { id: true, net: true, cardAmount: true, employeeId: true, employee: { select: { fullName: true } } },
      });
      if (!lines.length) throw new PayrollError("To'lanadigan qator yo'q — hammasi to'langan");
      const cardOf = (l: (typeof lines)[number]) => Math.min(num(l.net), num(l.cardAmount));
      const cardTotal = lines.reduce((s, l) => s + cardOf(l), 0);
      const cashTotal = lines.reduce((s, l) => s + num(l.net) - cardOf(l), 0);
      const total = cashTotal + cardTotal;
      const now = new Date();
      if (noCash) {
        for (const l of lines) {
          const n = await tx.payrollLine.updateMany({ where: { id: l.id, paidAt: null, refusedAt: null }, data: { paid: l.net, paidAt: now, paidById: user.userId, cashTxId: null, cardTxId: null } });
          if (n.count !== 1) throw new PayrollError(STALE);
        }
        const left = await tx.payrollLine.count({ where: { runId: id, ...OPEN_LINE } });
        const paidSum = await tx.payrollLine.aggregate({ where: { runId: id }, _sum: { paid: true } });
        await tx.payrollRun.update({ where: { id }, data: { paid: paidSum._sum.paid ?? 0, ...(left === 0 ? { status: "PAID" } : {}) } });
        await audit(tx, user.userId, "UPDATE", "PayrollRun", id, undefined, { kassasiz: true, tolandi: lines.length, summa: total, lineIds: lines.map((l) => l.id), izoh: input.note?.trim() || null, qoldi: left });
        return { total, card: 0, count: lines.length, employees: lines.map((l) => l.employeeId), left };
      }
      if (cardTotal > 0 && !bank) throw new PayrollError(`Plastik qismi ${money(cardTotal)} — uni qaysi hisobdan (bank) o'tkazishni tanlang`);
      const cashErr = cashTotal > 0 ? await cashOutflowError(tx, acc!.id, cashTotal) : null;
      if (cashErr) throw new PayrollError(cashErr);
      if (cardTotal > 0) { const e2 = await cashOutflowError(tx, bank!.id, cardTotal); if (e2) throw new PayrollError(e2); }
      const who = lines.length === 1 ? lines[0]!.employee.fullName : `${lines.length} xodim`;
      const baseNote = [`Ish haqi ${run.docNo} · ${monthTitle(run.month)} · ${PAYROLL_KIND_LABEL[run.kind]}`, input.note?.trim()].filter(Boolean).join(" · ");
      const mk = (accountId: string, amount: number, part: string) => tx.cashTransaction.create({
        data: {
          type: "EXPENSE", date: now, cashAccountId: accountId, amount, category: PAYROLL_CATEGORY, counterparty: who,
          refType: PAYROLL_REF, refId: id, createdById: user.userId, note: `${baseNote}${part}`.slice(0, 500),
        },
      });
      const cashTx = cashTotal > 0 ? await mk(acc!.id, cashTotal, cardTotal > 0 ? " · naqd qismi" : "") : null;
      const cardTx = cardTotal > 0 ? await mk(bank!.id, cardTotal, " · plastik") : null;
      const ct = (cashTx ?? cardTx)!;
      for (const l of lines) {
        const card = cardOf(l), cash = num(l.net) - card;
        // cashTxId — asosiy chiqim (naqd, u bo'lmasa plastik); cardTxId — plastik alohida chiqim bo'lsa
        const main = cash > 0 ? cashTx! : cardTx!;
        const n = await tx.payrollLine.updateMany({ where: { id: l.id, paidAt: null, refusedAt: null }, data: { paid: l.net, paidAt: now, paidById: user.userId, cashTxId: main.id, cardTxId: cash > 0 && card > 0 ? cardTx!.id : null } });
        if (n.count !== 1) throw new PayrollError(STALE);
      }
      const left = await tx.payrollLine.count({ where: { runId: id, ...OPEN_LINE } });
      const paidSum = await tx.payrollLine.aggregate({ where: { runId: id }, _sum: { paid: true } });
      await tx.payrollRun.update({ where: { id }, data: { paid: paidSum._sum.paid ?? 0, ...(left === 0 ? { status: "PAID" } : {}) } });
      for (const t of [cashTx, cardTx]) if (t) await audit(tx, user.userId, "CREATE", "CashTransaction", t.id, undefined, t);
      await audit(tx, user.userId, "UPDATE", "PayrollRun", id, undefined, { tolandi: lines.length, summa: total, naqd: cashTotal, plastik: cardTotal, cashTxId: ct.id, cardTxId: cardTx?.id ?? null, qoldi: left });
      return { total, card: cardTotal, count: lines.length, employees: lines.map((l) => l.employeeId), left };
    });
    notifyAfter(() => notifyEmployees(res.employees, { type: "PAYROLL_PAID", title: `Ish haqi berildi — ${monthTitle(run.month)}`, body: `${PAYROLL_KIND_LABEL[run.kind]} · ${run.docNo}`, link: { key: "oyligim", id: run.id }, channel: "oddiy" }));
    return { ok: true as const, note: `${res.count} xodimga ${money(res.total)} ${noCash ? "kassasiz «berildi» deb belgilandi" : "to'landi"}${res.card ? ` (naqd ${money(res.total - res.card)}, plastik ${money(res.card)})` : ""}${res.left ? ` · yana ${res.left} ta qator qoldi` : " · vedomost yopildi"}` };
  });
}

const REFUSE_CLEAR = { refusedAt: null, refusedById: null, refuseReason: null };

/**
 * «Berilmadi» (xodim oylikni olmadi), sabab bilan — avans varaqasidagi kabi (`refuseAdvance`): kassaga yozilmaydi, to'lov
 * ro'yxatidan chiqadi; hamma qator hal bo'lsa vedomost yopiladi. Pul xodimning haqi bo'lib qoladi: oy yakunida keyingi oy
 * yakuniga qo'shiladi (`prevCarry`), avans / alohida to'lov esa yakunda ushlanmaydi. Keyingi oy yakuni yopilgan (eski)
 * vedomostda ham belgilanadi — unga qo'shilmaydi, natija matnida aytiladi.
 */
export async function refuseLines(id: string, lineIds: string[], reason: string, user: PayrollWho) {
  if (!canPayroll(user, "pay")) return { error: "«Berilmadi» ni ish haqini to'laydigan xodim (kassir) belgilaydi" };
  const why = reason.trim();
  if (why.length < 3) return { error: "Nima uchun berilmaganini yozing (kamida 3 belgi)" };
  const ids = [...new Set(lineIds)];
  if (!ids.length) return { error: "Xodimni tanlang" };
  return wrap(() => db.$transaction(async (tx) => {
    // `payRun` / `unpayRun` bilan bir xil qulf
    await tx.$queryRaw`SELECT id FROM "PayrollRun" WHERE id = ${id} FOR UPDATE`;
    const run = await tx.payrollRun.findUnique({ where: { id }, select: { docNo: true, month: true, kind: true, status: true } });
    if (!run) throw new PayrollError("Vedomost topilmadi");
    if (run.status !== "APPROVED") throw new PayrollError(run.status === "PAID" ? "Vedomost yopilgan" : "Vedomost hali tasdiqlanmagan");
    const open = { ...OPEN_LINE, runId: id, docOnly: false, id: { in: ids } };
    const lines = await tx.payrollLine.findMany({ where: open, select: { id: true, net: true, employeeId: true, employee: { select: { fullName: true } } } });
    if (lines.length !== ids.length) throw new PayrollError(STALE);
    const n = await tx.payrollLine.updateMany({ where: open, data: { refusedAt: new Date(), refusedById: user.userId, refuseReason: why.slice(0, 300) } });
    if (n.count !== lines.length) throw new PayrollError(STALE);
    const left = await tx.payrollLine.count({ where: { runId: id, ...OPEN_LINE } });
    if (!left) await tx.payrollRun.update({ where: { id }, data: { status: "PAID" } });
    await audit(tx, user.userId, "UPDATE", "PayrollRun", id, undefined, { berilmadi: lines.map((l) => ({ xodim: l.employee.fullName, summa: num(l.net) })), sabab: why, qoldi: left });
    const later = run.kind === "FINAL" ? await laterFinal(tx, run.month, lines.map((l) => l.employeeId)) : null;
    const next = run.kind !== "FINAL" ? "" : later
      ? ` · ${later.run.docNo} (keyingi oy yakuni) yopilgan, unga qo'shilmaydi — xodim so'rasa «Qaytarish» ni bosib bering`
      : " · keyingi oy yakuniga qo'shiladi";
    return { ok: true as const, note: `${lines.length} xodimga berilmadi (${money(lines.reduce((s, l) => s + num(l.net), 0))})${next}${left ? ` · yana ${left} ta qoldi` : " · vedomost yopildi"}` };
  }));
}

/** «Berilmadi» ni qaytarish: qator yana to'lov kutadi, yopilgan vedomost ochiladi. Keyingi oyga qo'shilib bo'lgan bo'lsa — rad. */
export async function unrefuseLine(id: string, lineId: string, user: PayrollWho) {
  if (!canPayroll(user, "pay")) return { error: "Ruxsat yo'q" };
  return wrap(() => db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PayrollRun" WHERE id = ${id} FOR UPDATE`;
    const line = await tx.payrollLine.findFirst({ where: { id: lineId, runId: id }, select: { id: true, employeeId: true, refusedAt: true, refuseReason: true, employee: { select: { fullName: true } }, run: { select: { docNo: true, month: true, kind: true, status: true } } } });
    if (!line?.refusedAt) throw new PayrollError("Bu qator «Berilmadi» emas");
    if (line.run.status !== "APPROVED" && line.run.status !== "PAID") throw new PayrollError(STALE);
    const used = await refusedCarried(tx, line.run, [line.employeeId]);
    if (used) throw new PayrollError(used);
    const n = await tx.payrollLine.updateMany({ where: { id: line.id, refusedAt: { not: null } }, data: REFUSE_CLEAR });
    if (n.count !== 1) throw new PayrollError(STALE);
    await tx.payrollRun.updateMany({ where: { id, status: "PAID" }, data: { status: "APPROVED" } });
    await audit(tx, user.userId, "UPDATE", "PayrollLine", line.id, { refusedAt: line.refusedAt, sabab: line.refuseReason }, { refusedAt: null, xodim: line.employee.fullName });
    return { ok: true as const, note: `${line.employee.fullName}: «Berilmadi» olib tashlandi` };
  }));
}

/**
 * Kassasiz «berildi» qatorida haqiqatda berilgan summani tuzatish (`paid`): kassa yozuvi yo'q, hisoblangan «Qo'lga» (`net`)
 * o'zgarmaydi. Oy yakunida farqi keyingi oy yakuniga o'tadi (`prevCarry`), u yopilgan bo'lsa tahrir rad etiladi. Kassadan to'langan va «hujjat uchun» qatorlar tahrirlanmaydi. Avans / alohida
 * to'lov — oy yakuni yopilgan bo'lsa farqi shu oy yakuniga tushadi (`applyAdvanceToFinal`).
 */
export async function editNoCashPaid(id: string, lineId: string, amountText: string, user: PayrollWho) {
  if (!canPayNoCash(user)) return { error: "Kassasiz berilgan summani tahrirlash huquqi yo'q" };
  const amount = r0(Number(amountText.replace(/[\s'’]/g, "").replace(",", ".")));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e11) return { error: "Summani to'g'ri kiriting (0 dan katta)" };
  return wrap(async () => db.$transaction(async (tx) => {
    // `payRun` / `unpayRun` bilan bir xil qulf
    await tx.$queryRaw`SELECT id FROM "PayrollRun" WHERE id = ${id} FOR UPDATE`;
    const line = await tx.payrollLine.findFirst({ where: { id: lineId, runId: id }, select: { id: true, employeeId: true, paid: true, net: true, paidAt: true, cashTxId: true, cardTxId: true, docOnly: true, employee: { select: { fullName: true } }, run: { select: { docNo: true, month: true, kind: true, status: true } } } });
    if (!line) throw new PayrollError("Qator topilmadi");
    if (!line.paidAt || (line.run.status !== "APPROVED" && line.run.status !== "PAID")) throw new PayrollError("Bu qator hali berilmagan");
    if (line.cashTxId || line.cardTxId) throw new PayrollError("Kassadan to'langan summa tahrirlanmaydi — avval to'lovni bekor qiling (direktor)");
    if (line.docOnly) throw new PayrollError("Hujjat uchun qator — pul berilmaydi");
    let finNote = "";
    if (line.run.kind !== "FINAL") {
      const fin = await tx.payrollRun.findFirst({ where: { month: line.run.month, kind: "FINAL", status: { in: ["SUBMITTED", "APPROVED", "PAID"] } }, select: { id: true } });
      if (fin && !(num(line.paid) === amount && (await closedAdvance(tx, line.run.month, line.run.docNo, [line.employeeId])).get(line.employeeId)?.held === amount)) {
        const r = await applyAdvanceToFinal(tx, { month: line.run.month, docNo: line.run.docNo, employeeId: line.employeeId, amount }, user.userId);
        if ("error" in r) throw new PayrollError(r.error);
        finNote = ` · ${r.note}`;
      }
    } else {
      const later = await laterFinal(tx, line.run.month, [line.employeeId]);
      if (later) throw new PayrollError(`${later.run.docNo} (keyingi oy yakuni) yopilgan — farq unga o'tmay qoladi. Avval o'sha vedomost qoralamaga qaytarilsin`);
    }
    const old = num(line.paid);
    if (old === amount) return { ok: true as const, note: finNote ? finNote.slice(3) : "O'zgarish yo'q" };
    const n = await tx.payrollLine.updateMany({ where: { id: line.id, paidAt: { not: null }, cashTxId: null, cardTxId: null, paid: line.paid }, data: { paid: amount } });
    if (n.count !== 1) throw new PayrollError(STALE);
    const paidSum = await tx.payrollLine.aggregate({ where: { runId: id }, _sum: { paid: true } });
    await tx.payrollRun.update({ where: { id }, data: { paid: paidSum._sum.paid ?? 0 } });
    await audit(tx, user.userId, "UPDATE", "PayrollLine", line.id, { paid: old }, { paid: amount, kassasiz: true, qolga: num(line.net), xodim: line.employee.fullName });
    return { ok: true as const, note: `${line.employee.fullName}: ${money(old)} → ${money(amount)}${finNote}` };
  }));
}

/**
 * To'lovni bekor qilish (faqat direktor, sabab bilan) — noto'g'ri to'langan qatorlar uchun. Kassa bunday chiqimni
 * qo'lda bekor qilmaydi («hujjat orqali»), shuning uchun shu yerda, bitta tranzaksiyada:
 *  · qatorlarning «Ish haqi» chiqimi kassadagi oddiy bekor qilish kabi bekor qilinadi (`cancelCashTxIn`): yozuv sabab bilan
 *    jurnalda kulrang qoladi, qoldiq va hisobotlarga kirmaydi;
 *  · qatorlar yana to'lanmagan (paid 0, paidAt / cashTxId bo'sh), vedomost PAID → APPROVED — kassir qayta to'lay oladi;
 *  · bitta chiqim bir nechta qatorni birga to'lagan bo'lsa — chiqim bo'linmaydi: o'sha qatorlarning hammasi belgilanishi kerak,
 *    aks holda rad etiladi (qaysi xodimlar ekani aytiladi);
 *  · avans / alohida to'lov boshqa vedomostda (oy yakuni) allaqachon ushlangan bo'lsa — o'sha vedomost hali qoralama
 *    bo'lmasa rad etiladi (ikki marta ushlanib qolmasin); qoralama bo'lsa — qayta hisoblash eslatiladi.
 * `lineIds` bo'sh — vedomostdagi barcha to'langan qatorlar.
 */
export async function unpayRun(id: string, input: { lineIds?: string[] | null; reason: string }, user: PayrollWho) {
  if (!canPayroll(user, "approve")) return { error: "Ish haqi to'lovini faqat direktor bekor qiladi" };
  const why = input.reason.trim();
  if (why.length < 3) return { error: "Bekor qilish sababini yozing (kamida 3 belgi)" };
  const run = await db.payrollRun.findUnique({ where: { id }, select: { id: true, docNo: true, status: true, month: true, kind: true } });
  if (!run) return { error: "Vedomost topilmadi" };
  if (run.status !== "APPROVED" && run.status !== "PAID") return { error: "Bu vedomostda to'lov yo'q" };

  return wrap(async () => {
    const res = await db.$transaction(async (tx) => {
      // `payRun` bilan bir xil qulf — ikkalasi bir vaqtda kelsa navbat bilan
      await tx.$queryRaw`SELECT id FROM "PayrollRun" WHERE id = ${id} FOR UPDATE`;
      const lines = await tx.payrollLine.findMany({
        where: { runId: id, paidAt: { not: null }, ...(input.lineIds?.length ? { id: { in: input.lineIds } } : {}) },
        select: { id: true, paid: true, net: true, paidAt: true, paidById: true, cashTxId: true, cardTxId: true, employeeId: true, employee: { select: { fullName: true } } },
      });
      if (!lines.length) throw new PayrollError("Bekor qilinadigan to'lov yo'q — qatorlar to'lanmagan yoki allaqachon qaytarilgan");
      // Naqd va plastik chiqimlari (plastik alohida bo'lsa — `cardTxId`); kassasiz berilgan qatorda chiqim yo'q — faqat bo'shatiladi
      const txIds = [...new Set(lines.flatMap((l) => [...(l.cashTxId ? [l.cashTxId] : []), ...(l.cardTxId ? [l.cardTxId] : [])]))];
      // Bitta chiqim bo'linmaydi: shu chiqimdagi qolgan qatorlar ham tanlangan bo'lsin
      const picked = new Set(lines.map((l) => l.id));
      const rest = await tx.payrollLine.findMany({ where: { OR: [{ cashTxId: { in: txIds } }, { cardTxId: { in: txIds } }], id: { notIn: [...picked] } }, select: { employee: { select: { fullName: true } } } });
      if (rest.length) throw new PayrollError(`Bitta to'lov (chiqim) bo'linmaydi — u bilan birga to'langan: ${rest.map((l) => l.employee.fullName).join(", ")}. Ularni ham belgilang`);
      const cts = await tx.cashTransaction.findMany({ where: { id: { in: txIds } }, orderBy: { cashAccountId: "asc" } });
      if (cts.length !== txIds.length || cts.some((c) => c.refType !== PAYROLL_REF || c.refId !== id)) throw new PayrollError("To'lov chiqimi topilmadi yoki boshqa hujjatga tegishli — sahifani yangilang");

      // Oy yakuni: berilgani hisobdan farqli qator keyingi oy yakunida hisobga olingan bo'lsa — qaytarilsa farq ikki marta hisoblanadi
      const diff = run.kind === "FINAL" ? lines.filter((l) => num(l.paid) !== num(l.net)).map((l) => l.employeeId) : [];
      const later = diff.length ? await laterFinal(tx, run.month, diff) : null;
      if (later) throw new PayrollError(`${later.employee.fullName}: berilgan summa farqi ${later.run.docNo} (keyingi oy yakuni) ga o'tgan — avval o'sha vedomost qoralamaga qaytarilsin`);

      // Avans / alohida to'lov boshqa vedomostda ushlangan bo'lsa (`calculate` → advances): o'sha vedomost qoralama bo'lsin
      let recalc: string[] = [];
      if (run.kind !== "FINAL") {
        const used = (await tx.payrollLine.findMany({
          where: { employeeId: { in: lines.map((l) => l.employeeId) }, runId: { not: id }, run: { month: run.month, status: { not: "CANCELLED" } } },
          select: { breakdown: true, employee: { select: { fullName: true } }, run: { select: { docNo: true, status: true } } },
        })).filter((l) => breakdownOf(l.breakdown)?.advances.some((a) => a.docNo === run.docNo));
        const fixed = used.filter((l) => l.run.status !== "DRAFT");
        if (fixed.length) throw new PayrollError(`Bu to'lov ${[...new Set(fixed.map((l) => l.run.docNo))].join(", ")} vedomostida ushlangan (${fixed.map((l) => l.employee.fullName).join(", ")}) — avval o'sha vedomost qoralamaga qaytarilsin yoki bekor qilinsin`);
        recalc = [...new Set(used.map((l) => l.run.docNo))];
      }

      for (const c of cts) {
        // Allaqachon bekor qilingan chiqim (pul kassaga qaytgan) — faqat qatorlar bo'shatiladi
        if (!c.cancelledAt) {
          const err = await cancelCashTxIn(tx, c, `Ish haqi to'lovi bekor qilindi (${run.docNo}): ${why}`, user.userId);
          if (err) throw new PayrollError(err);
        }
      }
      // Qatorlar bo'shatiladi (naqd va plastik chiqim havolalari bilan) — chiqimlar yuqorida bekor qilindi
      const n = await tx.payrollLine.updateMany({ where: { id: { in: lines.map((l) => l.id) }, paidAt: { not: null } }, data: { paid: 0, paidAt: null, paidById: null, cashTxId: null, cardTxId: null } });
      if (n.count !== lines.length) throw new PayrollError(STALE);
      const paidSum = await tx.payrollLine.aggregate({ where: { runId: id }, _sum: { paid: true } });
      const paid = paidSum._sum.paid ?? 0;
      // Qator yana to'lanmagan — vedomost to'liq to'langan bo'lolmaydi: PAID → APPROVED (shartli, poyga bo'lmasin)
      const u = await tx.payrollRun.updateMany({ where: { id, status: { in: ["APPROVED", "PAID"] } }, data: { paid, status: "APPROVED" } });
      if (u.count !== 1) throw new PayrollError(STALE);
      await auditMany(tx, user.userId, "UPDATE", "PayrollLine", lines.map((l) => ({
        id: l.id, before: { paid: l.paid, paidAt: l.paidAt, paidById: l.paidById, cashTxId: l.cashTxId, cardTxId: l.cardTxId }, after: { paid: 0, paidAt: null, cashTxId: null, cardTxId: null, reason: why },
      })));
      const total = lines.reduce((s, l) => s + num(l.paid), 0);
      await audit(tx, user.userId, "STATUS_CHANGE", "PayrollRun", id, { status: run.status }, { status: "APPROVED", action: "unpay", reason: why, qaytarildi: lines.length, summa: total, cashTxIds: txIds, paid });
      return { count: lines.length, total, txs: txIds.length, recalc };
    }, { timeout: 30_000 });
    return {
      ok: true as const,
      note: `${res.count} xodim to'lovi bekor qilindi (${money(res.total)}, ${res.txs} ta chiqim kassada bekor qilindi) — qatorlar yana to'lanmagan${res.recalc.length ? ` · ${res.recalc.join(", ")} qoralamasini qayta hisoblang (avans ushlanmasin)` : ""}`,
    };
  });
}

// ───────────────────────── O'qish ─────────────────────────

export async function listRuns(opts: { month?: string; take?: number } = {}) {
  return db.payrollRun.findMany({
    where: opts.month ? { month: opts.month } : {},
    orderBy: [{ month: "desc" }, { createdAt: "desc" }], take: opts.take ?? 60,
    include: { _count: { select: { lines: true } } },
  });
}

export async function runWithLines(id: string) {
  return db.payrollRun.findUnique({
    where: { id },
    include: { lines: { include: { employee: { select: { id: true, fullName: true, position: true, tabelNo: true } } }, orderBy: { employee: { fullName: "asc" } } } },
  });
}

/** Xodimning o'z hisob-kitoblari (tasdiqlangan va to'langan vedomostlar). */
export async function myLines(employeeId: string, take = 24) {
  return db.payrollLine.findMany({
    where: { employeeId, run: { status: { in: ["APPROVED", "PAID"] } } },
    orderBy: { run: { month: "desc" } }, take,
    include: { run: { select: { id: true, docNo: true, month: true, kind: true, status: true } } },
  });
}

export const breakdownOf = (v: unknown) => (v && typeof v === "object" ? (v as LineBreakdown) : null);
