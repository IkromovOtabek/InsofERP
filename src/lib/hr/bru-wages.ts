import { db } from "@/lib/db";
import { employeesInWindow } from "@/lib/attendance-report";
import { dayUtc, isoDay, monthDays, today } from "@/lib/davomat";
import { paidMinutes } from "./attendance-hours";
import { normDaysOf, plansInRange } from "./shifts";
import { dayFactor, tabelBase } from "./tabel-value";

/**
 * BRU jamoasida oylikchining oyligi sdelkachining pulidan olinadi (foydalanuvchi qarori, 2026-12-30):
 *
 *   BRU puli (Σ m³ × narx) − oylikchilarning shu davrda hisoblangan oyligi = sdelkachi(lar)ga
 *
 * Oylik — vedomostdagi «asosiy» bilan bir hisob (oklad / kunbay / soatbay, kelgan kuni bo'yicha, bayram va dam kuni 2 kunlik),
 * soliqdan oldin; ta'til, kasallik, bonus va jarima kirmaydi. Oylikchi fond ulushi olmaydi — faqat oyligini.
 * Faqat BRU (Brigade.isBru) va shu oydan boshlab; oldingi oylar yopilgan — o'zgarmaydi.
 * Jamoada sdelkachi bo'lmasa — qoida ishlamaydi (`calcBrigadeSheet` eskicha bo'ladi: oklad ustiga ulush).
 */
export const BRU_WAGES_FROM = "2026-12";

export type BruWage = { id: string; fullName: string; amount: number; days: number };
/** `hasPiece` — jamoaning o'z a'zolari orasida sdelkachi bor */
export type BruTeam = { hasPiece: boolean; wages: BruWage[] };

/**
 * BRU → jamoasi (oy boshidan `toIso` gacha). Xodim faqat o'z jamoasida sanaladi: `Employee.brigadeId`, u bo'sh bo'lsa —
 * boshqaradigan brigadasi; boshqa brigadadan kelgan va qo'shimcha a'zoning oyligi bu yerdan ayirilmaydi (ikki marta olinmasin).
 * «Faqat hujjat uchun» xodim ham kirmaydi — unga pul berilmaydi.
 */
export async function bruTeams(month: string, toIso: string, bruIds: string[]): Promise<Map<string, BruTeam>> {
  const out = new Map<string, BruTeam>();
  if (month < BRU_WAGES_FROM || !bruIds.length) return out;
  for (const id of bruIds) out.set(id, { hasPiece: false, wages: [] });
  const days = monthDays(month);
  const from = days[0]!.iso, monthEnd = days[days.length - 1]!.iso;
  const fromD = dayUtc(from), toD = dayUtc(toIso);
  const rows = await db.employee.findMany({
    where: { AND: [{ OR: [{ brigadeId: { in: bruIds } }, { brigadeId: null, brigades: { some: { id: { in: bruIds } } } }] }, employeesInWindow(fromD, toD)] },
    orderBy: { fullName: "asc" },
    select: { id: true, fullName: true, payType: true, tariffRate: true, brigadeId: true, hiredAt: true, firedAt: true, workSchedule: true, docOnly: true, brigades: { where: { isActive: true }, select: { id: true }, take: 1 } },
  });
  const emps = rows.map((e) => ({ ...e, home: e.brigadeId ?? e.brigades[0]?.id ?? "" })).filter((e) => out.has(e.home));
  for (const e of emps) if (e.payType === "PIECE") out.get(e.home)!.hasPiece = true;
  const paid = emps.filter((e) => e.payType !== "PIECE" && !e.docOnly);
  if (!paid.length) return out;
  const [att, plans, st] = await Promise.all([
    db.attendance.findMany({ where: { employeeId: { in: paid.map((e) => e.id) }, status: "PRESENT", date: { gte: fromD, lte: toD } }, select: { employeeId: true, date: true, hours: true, checkIn: true, checkOut: true } }),
    plansInRange(paid, from, monthEnd),
    db.payrollSettings.findUnique({ where: { id: "main" }, select: { hoursPerDay: true } }),
  ]);
  const perDay = Number(st?.hoursPerDay ?? 8) || 8;
  const nowIso = today();
  for (const e of paid) {
    const plan = plans.get(e.id)!;
    let units = 0, minutes = 0;
    for (const a of att) {
      if (a.employeeId !== e.id) continue;
      const iso = isoDay(a.date);
      if ((e.hiredAt && iso < isoDay(e.hiredAt)) || (e.firedAt && iso > isoDay(e.firedAt))) continue;
      const p = plan.get(iso);
      const f = dayFactor(iso, { holiday: !!p?.holiday, off: !!p?.off });
      units += (a.hours != null ? Number(a.hours) / perDay : 1) * f;
      minutes += paidMinutes(a, p?.end, nowIso) * f;
    }
    const amount = Math.round(tabelBase({ payType: e.payType, rate: Number(e.tariffRate ?? 0), normDays: normDaysOf(plan, month) }, units, minutes / 60) ?? 0);
    out.get(e.home)!.wages.push({ id: e.id, fullName: e.fullName, amount, days: Math.round(units * 100) / 100 });
  }
  return out;
}
