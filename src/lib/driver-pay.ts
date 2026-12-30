import { db } from "@/lib/db";
import { driverPositionNames } from "@/lib/positions";
import { dayUtc, isoDay, monthDays, monthTitle, shiftMonth, today } from "@/lib/davomat";
import { dayTimes, shiftOf } from "@/lib/attendance-time";
import { employeesInWindow, normMonth } from "@/lib/attendance-report";
import { soleUnit } from "@/lib/unit";
import { totalsText } from "@/lib/mobile/fmt";
import { tripPayKm } from "@/lib/trip-summary";
import { groupBy } from "@/lib/trip-track";
import { audit } from "@/lib/audit";
import { payTrips, type PayTripRow } from "@/lib/driver-trip-pay";
import { entryRows, type EntryRow } from "@/lib/logistics-entry";
import { driverEmployees } from "@/lib/logistics";

/**
 * Haydovchilar: reyslar va davomat — haydovchi ish haqining asosi (asosan yetkazilgan reyslar soni).
 *
 * Reys oyga yetkazilgan kuni bo'yicha tushadi (`deliveredAt`, server vaqti — Asia/Tashkent), faqat DELIVERED.
 * Hajm — reys miqdori zayavka mahsuloti birligida (m³ va dona qo'shilmaydi).
 * Km — zavod → obyekt → zavod: GPS izi bo'yicha bir tomon × 2 (`Trip.distanceKm`, `tripPayKm`), iz yo'q yoki
 * to'liq bo'lmasa — taxminiy `Order.distanceKm × 2`; haydovchi bosh sahifasidagi bilan bir xil.
 * Ish kuni — davomatda "Keldi" bo'lgan YOKI shu kuni reys bilan ishlagan kun (haydovchi har doim ham "Keldim"
 * bosmaydi): reys faolligi birinchi yuklash/yo'lga chiqishdan oxirgi yetkazish/qaytishgacha.
 */

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const WD = ["Yak", "Dush", "Sesh", "Chor", "Pay", "Jum", "Shan"];

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  return { from: new Date(y!, m! - 1, 1), to: new Date(y!, m!, 1) };
}

const TRIP_SELECT = {
  id: true, driverId: true, ttn: true, qtyM3: true, loadedAt: true, departedAt: true, deliveredAt: true, returnedAt: true,
  distanceKm: true, summaryAt: true,
  vehicle: { select: { plate: true } },
  order: { select: { distanceKm: true, customer: { select: { name: true } }, items: { select: { qtyM3: true, product: { select: { unit: true, name: true } } } } } },
} as const;

type TripRow = {
  id: string; driverId: string; ttn: string | null; qtyM3: unknown;
  loadedAt: Date | null; departedAt: Date | null; deliveredAt: Date | null; returnedAt: Date | null;
  distanceKm: number | null; summaryAt: Date | null;
  vehicle: { plate: string };
  order: { distanceKm: unknown; customer: { name: string }; items: { qtyM3: unknown; product: { unit: string; name: string } }[] };
};

const unitOf = (t: TripRow) => soleUnit(t.order.items.map((i) => ({ unit: i.product.unit, qty: String(i.qtyM3) }))) ?? "m3";
const qtyRows = (list: TripRow[]) => list.map((t) => ({ unit: unitOf(t), qty: Number(t.qtyM3) }));

/** Haydovchi lavozimidagi (Otdel kadr belgilagan) yoki shu oyda reys qilgan xodimlar. */
async function driversFor(month: string, tripDriverIds: string[]) {
  const days = monthDays(month);
  const names = await driverPositionNames();
  return db.employee.findMany({
    where: {
      OR: [
        { id: { in: tripDriverIds } },
        { AND: [employeesInWindow(dayUtc(days[0]!.iso), dayUtc(days[days.length - 1]!.iso)), { position: { in: names, mode: "insensitive" } }] },
      ],
    },
    orderBy: { fullName: "asc" },
    select: { id: true, fullName: true, phone: true, workSchedule: true, vehicle: { select: { plate: true } } },
  });
}

export type DriverMonthRow = {
  id: string; fullName: string; phone: string | null; plate: string | null;
  trips: number; qtyText: string; m3: number; km: number;
  workedDays: number; attDays: number; tripDays: number; minutes: number; lateDays: number;
};

export type DriversMonth = {
  month: string; title: string; prev: string; next: string | null;
  totals: { drivers: number; trips: number; qtyText: string; km: number; workedDays: number };
  rows: DriverMonthRow[];
};

/** Oy bo'yicha barcha haydovchilar jadvali (direktor, otdel kadr, logistika). */
export async function driversMonth(rawMonth?: string | null): Promise<DriversMonth> {
  const month = normMonth(rawMonth);
  const { from, to } = monthRange(month);
  const days = monthDays(month);
  const trips = (await db.trip.findMany({ where: { status: "DELIVERED", deliveredAt: { gte: from, lt: to } }, select: TRIP_SELECT })) as TripRow[];
  const kms = await tripPayKm(trips);
  const kmOf = (t: TripRow) => kms.get(t.id) ?? 0;
  const drivers = await driversFor(month, [...new Set(trips.map((t) => t.driverId))]);
  const att = await db.attendance.findMany({
    where: { employeeId: { in: drivers.map((d) => d.id) }, date: { gte: dayUtc(days[0]!.iso), lte: dayUtc(days[days.length - 1]!.iso) } },
    select: { employeeId: true, date: true, status: true, checkIn: true, checkOut: true, lateMinutes: true },
  });
  const rows: DriverMonthRow[] = drivers.map((d) => {
    const mine = trips.filter((t) => t.driverId === d.id);
    const myAtt = att.filter((a) => a.employeeId === d.id);
    const shift = shiftOf(d.workSchedule);
    const present = myAtt.filter((a) => a.status === "PRESENT");
    const tripDays = new Set(mine.map((t) => localDay(t.deliveredAt!)));
    const worked = new Set([...tripDays, ...present.map((a) => isoDay(a.date))]);
    const times = present.map((a) => dayTimes(a, shift));
    return {
      id: d.id, fullName: d.fullName, phone: d.phone, plate: d.vehicle?.plate ?? mine[0]?.vehicle.plate ?? null,
      trips: mine.length, qtyText: mine.length ? totalsText(qtyRows(mine)) : "—",
      m3: mine.filter((t) => unitOf(t) === "m3").reduce((s, t) => s + Number(t.qtyM3), 0),
      km: Math.round(mine.reduce((s, t) => s + kmOf(t), 0)),
      workedDays: worked.size, attDays: present.length, tripDays: tripDays.size,
      minutes: times.reduce((s, x) => s + (x.minutes ?? 0), 0), lateDays: times.filter((x) => x.lateMin).length,
    };
  }).sort((a, b) => b.trips - a.trips || a.fullName.localeCompare(b.fullName));
  const cur = today().slice(0, 7);
  return {
    month, title: monthTitle(month), prev: shiftMonth(month, -1), next: month < cur ? shiftMonth(month, 1) : null,
    totals: {
      drivers: rows.length, trips: trips.length, qtyText: trips.length ? totalsText(qtyRows(trips)) : "0",
      km: rows.reduce((s, r) => s + r.km, 0), workedDays: rows.reduce((s, r) => s + r.workedDays, 0),
    },
    rows,
  };
}

export type DriverTrip = { id: string; /** Ilova «№<no>» yozadi: qog'oz TTN raqami (tizim raqami emas), yozilmagan bo'lsa «—» */ no: string; time: string; customer: string; product: string; qtyText: string; km: number; plate: string };
export type DriverDay = {
  date: string; day: number; weekday: string;
  trips: DriverTrip[]; tripCount: number; qtyText: string | null; km: number;
  /** Davomat (bo'lsa): kelgan/ketgan, soat, kechikish. */
  checkIn: string | null; checkOut: string | null; minutes: number | null; lateMin: number | null; status: string | null;
  /** Reys faolligi: birinchi yuklash/yo'lga chiqish — oxirgi yetkazish/qaytish. */
  firstAt: string | null; lastAt: string | null;
};
export type DriverMonth = {
  month: string; title: string; prev: string; next: string | null;
  driver: { id: string; fullName: string; phone: string | null; plate: string | null };
  totals: { trips: number; qtyText: string; km: number; workedDays: number; attDays: number; tripDays: number; minutes: number; lateDays: number; lateMinutes: number };
  days: DriverDay[];
};

/** Bitta haydovchi — oy bo'yicha kunlar (reyslar va davomat). */
export async function driverMonth(employeeId: string, rawMonth?: string | null): Promise<DriverMonth | null> {
  const month = normMonth(rawMonth);
  const { from, to } = monthRange(month);
  const days = monthDays(month);
  const d = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, phone: true, workSchedule: true, vehicle: { select: { plate: true } } } });
  if (!d) return null;
  const [trips, att] = await Promise.all([
    db.trip.findMany({ where: { driverId: employeeId, status: "DELIVERED", deliveredAt: { gte: from, lt: to } }, orderBy: { deliveredAt: "asc" }, select: TRIP_SELECT }) as Promise<TripRow[]>,
    db.attendance.findMany({ where: { employeeId, date: { gte: dayUtc(days[0]!.iso), lte: dayUtc(days[days.length - 1]!.iso) } }, select: { date: true, status: true, checkIn: true, checkOut: true, lateMinutes: true } }),
  ]);
  const kms = await tripPayKm(trips);
  const kmOf = (t: TripRow) => kms.get(t.id) ?? 0;
  const shift = shiftOf(d.workSchedule);
  const attBy = new Map(att.map((a) => [isoDay(a.date), a]));
  const tripsBy = groupBy(trips, (t) => localDay(t.deliveredAt!));
  const now = today();
  const out: DriverDay[] = days.filter((x) => x.iso <= now).reverse().flatMap((x) => {
    const list = tripsBy.get(x.iso) ?? [];
    const a = attBy.get(x.iso);
    if (!list.length && !a) return [];
    const t = dayTimes(a, shift);
    const starts = list.map((r) => r.loadedAt ?? r.departedAt ?? r.deliveredAt!).map((v) => v.getTime());
    const ends = list.map((r) => r.returnedAt ?? r.deliveredAt!).map((v) => v.getTime());
    return [{
      date: x.iso, day: x.day, weekday: WD[dayUtc(x.iso).getUTCDay()]!,
      trips: list.map((r) => ({
        id: r.id, no: r.ttn || "—", time: hm(r.deliveredAt!), customer: r.order.customer.name,
        product: [...new Set(r.order.items.map((i) => i.product.name))].join(", "),
        qtyText: totalsText(qtyRows([r])), km: Math.round(kmOf(r)), plate: r.vehicle.plate,
      })),
      tripCount: list.length, qtyText: list.length ? totalsText(qtyRows(list)) : null, km: Math.round(list.reduce((s, r) => s + kmOf(r), 0)),
      checkIn: a?.status === "PRESENT" ? a.checkIn : null, checkOut: a?.status === "PRESENT" ? a.checkOut : null,
      minutes: t.minutes, lateMin: t.lateMin, status: a?.status ?? null,
      firstAt: starts.length ? hm(new Date(Math.min(...starts))) : null, lastAt: ends.length ? hm(new Date(Math.max(...ends))) : null,
    }];
  });
  const cur = now.slice(0, 7);
  const present = out.filter((x) => x.status === "PRESENT");
  return {
    month, title: monthTitle(month), prev: shiftMonth(month, -1), next: month < cur ? shiftMonth(month, 1) : null,
    driver: { id: d.id, fullName: d.fullName, phone: d.phone, plate: d.vehicle?.plate ?? trips[0]?.vehicle.plate ?? null },
    totals: {
      trips: trips.length, qtyText: trips.length ? totalsText(qtyRows(trips)) : "0", km: out.reduce((s, x) => s + x.km, 0),
      workedDays: out.filter((x) => x.tripCount || x.status === "PRESENT").length, attDays: present.length,
      tripDays: out.filter((x) => x.tripCount).length,
      minutes: present.reduce((s, x) => s + (x.minutes ?? 0), 0),
      lateDays: present.filter((x) => x.lateMin).length, lateMinutes: present.reduce((s, x) => s + (x.lateMin ?? 0), 0),
    },
    days: out,
  };
}

// ───────────────────────── Oylik hisoblash (Logistika → Haydovchilar tabeli va Ish haqi) ─────────────────────────

/** Haydovchining oy bo'yicha haqi: reys haqi va qo'lda yozilgan haq — oylikka (vedomost), naqd (kassa), hali hal bo'lmagani. */
export type DriverPayRow = {
  id: string; name: string; eco: boolean | null; plate: string | null; outside: boolean;
  trips: number; manual: number; payroll: number; payrollWait: number; cashPaid: number; cashDesk: number; cashWait: number; unpriced: number; unpricedSum: number;
};
export const payEarned = (r: DriverPayRow) => r.payroll + r.payrollWait + r.cashPaid + r.cashDesk + r.cashWait;
const blankPay = (id: string, name: string): DriverPayRow => ({ id, name, eco: null, plate: null, outside: true, trips: 0, manual: 0, payroll: 0, payrollWait: 0, cashPaid: 0, cashDesk: 0, cashWait: 0, unpriced: 0, unpricedSum: 0 });

/**
 * BARCHA faol haydovchi (reysi yo'q, ECO'ga ulanmagani ham) + ro'yxatda yo'q (ko'chadan, ishdan ketgan) — shu oyda haqi bo'lsa
 * (`outside`, oxirida). Yetkazilgan reyslar (`payTrips`) va bekor qilinmagan qo'lda yozuvlar (`entryRows`) bo'yicha.
 */
export function driverPayRows(input: {
  staff: { id: string; fullName: string; ecoUserId: string | null; vehicleId: string | null }[];
  entries: EntryRow[]; trips: PayTripRow[]; plates: Map<string, string>; driverId?: string | null;
}): { rows: DriverPayRow[]; total: DriverPayRow } {
  const m = new Map<string, DriverPayRow>();
  for (const d of input.staff) {
    if (input.driverId && d.id !== input.driverId) continue;
    m.set(d.id, { ...blankPay(d.id, d.fullName), eco: !!d.ecoUserId, plate: d.vehicleId ? input.plates.get(d.vehicleId) ?? null : null, outside: false });
  }
  for (const e of input.entries) {
    if (e.cancelledAt || !e.driverId || e.pay <= 0) continue;
    const d = m.get(e.driverId) ?? blankPay(e.driverId, e.driver ?? "—");
    d.manual++;
    if (!e.approvedAt) { if (e.payType === "CASH") d.cashWait += e.pay; else d.payrollWait += e.pay; }
    else if (e.payType === "CASH") { if (e.cashStatus === "PAID") d.cashPaid += e.pay; else d.cashDesk += e.pay; }
    else d.payroll += e.pay;
    m.set(e.driverId, d);
  }
  for (const r of input.trips) {
    const d = m.get(r.driverId) ?? blankPay(r.driverId, r.driver);
    d.trips++;
    const a = r.amount ?? 0;
    // Narxsiz — `pricedAt` bo'yicha (narxsizlar ro'yxati bilan bir xil qoida)
    if (!r.pricedAt) { d.unpriced++; d.unpricedSum += r.suggested; }
    else if (r.payType === "CASH") { if (!r.approvedAt) d.cashWait += a; else if (r.cashStatus === "PAID") d.cashPaid += a; else d.cashDesk += a; }
    // Oylik yoki turi yo'q (funksiyadan oldin narxlangan — oylikka tasdiqsiz tushadi)
    else if (r.payType === "PAYROLL" && !r.approvedAt) d.payrollWait += a;
    else d.payroll += a;
    m.set(r.driverId, d);
  }
  const rows = [...m.values()].sort((a, b) => Number(a.outside) - Number(b.outside) || payEarned(b) - payEarned(a) || b.trips - a.trips || a.name.localeCompare(b.name));
  const total = rows.reduce((t, r) => ({ ...t, trips: t.trips + r.trips, manual: t.manual + r.manual, payroll: t.payroll + r.payroll, payrollWait: t.payrollWait + r.payrollWait, cashPaid: t.cashPaid + r.cashPaid, cashDesk: t.cashDesk + r.cashDesk, cashWait: t.cashWait + r.cashWait, unpriced: t.unpriced + r.unpriced, unpricedSum: t.unpricedSum + r.unpricedSum }),
    { ...blankPay("", "Jami"), outside: false });
  return { rows, total };
}

/** Ish haqi → Tabel «Haydovchilar» uchun: oy bo'yicha haydovchilar haqi (Logistika → «Oylik hisoblash» bilan bir hisob). */
export async function driverPayMonth(month: string): Promise<{ rows: DriverPayRow[]; total: DriverPayRow }> {
  const { from, to } = monthRange(month);
  const [trips, entries, staff, vehicles] = await Promise.all([
    payTrips({ status: "DELIVERED", deliveredAt: { gte: from, lt: to } }, 3000),
    entryRows({ date: { gte: from, lt: to }, cancelledAt: null }, 2000),
    driverEmployees({ activeOnly: true }),
    db.vehicle.findMany({ select: { id: true, plate: true } }),
  ]);
  return driverPayRows({ staff, entries, trips, plates: new Map(vehicles.map((v) => [v.id, v.plate])) });
}

/** Xodim bo'yicha reys haqi (Hisob varag'i bilan bir hisob): oylikka (`wait` — shundan tasdiq kutayotgani), naqd va jami. Faqat ko'rsatish uchun —
 *  pul logistika hisobidan to'lanadi, vedomost / varaqlardagi «Qo'lga» va «Jami» ga qo'shilmaydi (2026-11-25 qarori). */
export type TripPayInfo = { payroll: number; wait: number; cash: number; total: number; trips: number; manual: number };
export async function tripPayByEmployee(month: string): Promise<Map<string, TripPayInfo>> {
  const { rows } = await driverPayMonth(month);
  return new Map(rows.filter((r) => payEarned(r) > 0).map((r) => [r.id, {
    payroll: r.payroll + r.payrollWait, wait: r.payrollWait, cash: r.cashPaid + r.cashDesk + r.cashWait, total: payEarned(r), trips: r.trips, manual: r.manual,
  }]));
}

export const DRIVERS_TEAM = "Haydovchilar";

/**
 * Logistikadagi barcha faol haydovchi (haydovchi lavozimi, ko'chadan emas) Ish haqida «Haydovchilar» komandasida turadi:
 * komanda yo'q bo'lsa yaratiladi, hech qayerga biriktirilmagan haydovchilar unga qo'shiladi (boshqa komanda/brigadaga
 * qo'lda biriktirilganlar tegilmaydi). Direktor komandani nofaol qilgan bo'lsa — qo'shilmaydi. Takroriy chaqiruv xavfsiz.
 */
export async function syncDriversTeam(userId: string): Promise<void> {
  const free = (await driverEmployees({ activeOnly: true })).filter((e) => !e.external && !e.teamId && !e.brigadeId);
  let team = await db.team.findFirst({ where: { name: { equals: DRIVERS_TEAM, mode: "insensitive" } }, select: { id: true, isActive: true } });
  if (team && !team.isActive) return;
  if (!free.length) return;
  if (!team) {
    team = await db.team.create({ data: { name: DRIVERS_TEAM }, select: { id: true, isActive: true } });
    await audit(db, userId, "CREATE", "Team", team.id, undefined, { name: DRIVERS_TEAM, manba: "Haydovchilar avtomatik (Logistika)" });
  }
  // Poyga bo'lmasin: faqat hali ham biriktirilmaganlar
  const r = await db.employee.updateMany({ where: { id: { in: free.map((e) => e.id) }, teamId: null, brigadeId: null }, data: { teamId: team.id } });
  if (r.count) await audit(db, userId, "UPDATE", "Team", team.id, undefined, { qoshildi: free.map((e) => e.fullName), manba: "Haydovchilar avtomatik (Logistika)" });
}
