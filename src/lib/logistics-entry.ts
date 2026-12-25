import { z } from "zod";
import { Prisma, type DriverPayType, type FuelType, type TransportExpenseKind } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { nextNo } from "@/lib/numbering";
import { notifyAfter, notifyRoles, notifyUsers } from "@/lib/notify";
import { monthLocked, PAY_APPROVER_ROLES, PAY_TYPE_LABEL, PAY_TYPES, TRIP_PAY_PROBLEM } from "@/lib/driver-trip-pay";
import { dayField, numIn } from "@/lib/logistics-admin";
import { lastFuelPrice } from "@/lib/logistics-costs";
import { fmtNum, money, opAt } from "@/lib/format";
import { LEDGER_REVENUE_REQUIRED, LEDGER_REVENUE_TYPES, revenueTypeOf } from "@/lib/ledger-revenue";
import { ROAD_COST } from "@/lib/logistics";
import { syncEntryRevenueTx } from "@/lib/logistics-finance";

/**
 * Dispetcherning qo'lda yozuvi (Haydovchilar tabeli → «Qo'lda yozuvlar»): tizimga reys bo'lib tushmagan ish —
 * ECO'ga ulanmagan haydovchi, zavoddan tashqari ish, oyiga qat'iy haq — va transportning qo'shimcha kirimi.
 *
 * Bitta yozuvda ikki narsa bo'lishi mumkin: haydovchi haqi (`payAmount`, to'lov turi bilan) va kirim (`revenue`).
 * Haq reys haqi bilan bir oqimda: dispetcher yozadi → ish boshqaruvchi tasdiqlaydi (`approveLogisticsEntries`):
 * oylik — oy yakuni vedomostiga (`tripPayByDriver`), naqd — kassaga mexanik so'rovi (`TRIP_PAY_PROBLEM`, transport
 * xarajatiga qayta yozilmaydi). Kirim tasdiqsiz — hisobot uchun (Avtotransport tahlili, transport kartasi, tabel).
 * Chiqim bu yerda emas — `TransportExpense` (Logistika → Transport xarajatlari bilan bitta manba).
 *
 * Hisob varag'idan (mashina varag'i) yozilgan qator — ECO'ga tushmagan reys: qayerdan/qayerga, yuk, km, baraban soati,
 * kirim turi (P/R, N/L, obyekt). Shu qatorning zapravkasi `FuelLog`, ta'mir/zapchast/vulkanizatori `TransportExpense`
 * bo'lib birga yoziladi (`entryId`) — yoqilg'i va xarajat hisobotlari bitta manbadan qoladi.
 *
 * Yozuv o'chirilmaydi: bekor qilinadi (sababi bilan) yoki ish boshqaruvchi rad etadi — hammasi AuditLog'da; qator bilan
 * yozilgan zapravka va xarajat ham birga bekor bo'ladi. Naqdi kassaga o'tgan yoki oyi vedomostda yopilgan oylik haqni
 * bekor qilib bo'lmaydi.
 */

export const ENTRY_PREFIX = "QY";

export const entrySchema = z.object({
  date: dayField,
  driverId: z.string().trim().optional().transform((v) => v || null),
  vehicleId: z.string().trim().optional().transform((v) => v || null),
  trips: numIn(0, 1000),
  km: numIn(0, 100_000),
  payAmount: numIn(0, 100_000_000),
  payType: z.enum(PAY_TYPES).optional().or(z.literal("").transform(() => undefined)),
  revenue: numIn(0, 1_000_000_000),
  revenueType: z.enum(LEDGER_REVENUE_TYPES).optional().or(z.literal("").transform(() => undefined)),
  // Hisob varag'i qatori
  pickup: z.string().trim().max(120).optional().transform((v) => v || null),
  dropoff: z.string().trim().max(160).optional().transform((v) => v || null),
  cargo: z.string().trim().max(120).optional().transform((v) => v || null),
  drumHours: numIn(0, 24),
  // «Excel orqali qo'shish»: km / baraban soatining gazda qismi (jamidan). Bo'sh — eski qator: sarf transport turidan
  kmGas: numIn(0, 100_000),
  drumHoursGas: numIn(0, 24),
  refuel: numIn(0, 1000),
  fuelPrice: numIn(0, 1_000_000),
  repair: numIn(0, 100_000_000),
  parts: numIn(0, 100_000_000),
  vulc: numIn(0, 100_000_000),
  other: numIn(0, 100_000_000),
  note: z.string().trim().max(300).optional().transform((v) => v ?? ""),
  clientToken: z.string().trim().max(64).optional().transform((v) => v || null),
});
export type EntryInput = z.infer<typeof entrySchema>;

type Result = { ok: true; id: string; docNo: string } | { error: string };

/** Oy bo'yicha amaldagi (bekor qilinmagan) yozuvlar. */
export const activeEntryWhere = (from: Date, to: Date) => ({ cancelledAt: null, date: { gte: from, lt: to } });

/** Haqi bor, ish boshqaruvchi hali tasdiqlamagan yozuvlar. */
export const pendingEntryWhere = () => ({ cancelledAt: null, payApprovedAt: null, payAmount: { gt: 0 }, payType: { not: null } });

/** Gazda qismi jamidan oshmasin: «Probeg gazda» km dan, «Baraban gazda» baraban soatidan. */
function gasSplitError(d: Pick<EntryInput, "km" | "kmGas" | "drumHours" | "drumHoursGas">): string | null {
  if ((d.kmGas ?? 0) > (d.km ?? 0) + 0.05) return "Gazda km probeg jamidan ko'p bo'lmasin";
  if ((d.drumHoursGas ?? 0) > (d.drumHours ?? 0) + 0.005) return "Gazda baraban soati jamidan ko'p bo'lmasin";
  return null;
}

/** `silent` — ko'p qatorli import: har yozuv uchun bildirishnoma yuborilmaydi (import oxirida bitta yig'ma). */
export async function createLogisticsEntry(d: EntryInput, userId: string, opts: { silent?: boolean } = {}): Promise<Result> {
  if (d.clientToken) {
    const dup = await db.logisticsEntry.findUnique({ where: { clientToken: d.clientToken }, select: { id: true, docNo: true, createdById: true } });
    if (dup) return dup.createdById === userId ? { ok: true, id: dup.id, docNo: dup.docNo } : { error: "Forma kaliti band — sahifani yangilang" };
  }
  const pay = Math.round(d.payAmount ?? 0), revenue = Math.round(d.revenue ?? 0);
  const refuel = Math.round((d.refuel ?? 0) * 100) / 100;
  const costs: [TransportExpenseKind, number, string][] = ([["REPAIR", d.repair, "Ta'mir"], ["PARTS", d.parts, "Zapchast"], ["REPAIR", d.vulc, "Vulkanizatsiya"], ["ROAD", d.other, ROAD_COST]] as const)
    .map(([k, a, t]): [TransportExpenseKind, number, string] => [k, Math.round(a ?? 0), t]).filter(([, a]) => a > 0);
  const work = (d.km ?? 0) > 0 || (d.drumHours ?? 0) > 0 || (d.trips ?? 0) > 0;
  if (pay <= 0 && revenue <= 0 && refuel <= 0 && !costs.length && !work) return { error: "Haydovchi haqi yoki kirim summasini kiriting (yoki km, zapravka, xarajat)" };
  if (pay > 0 && !d.driverId) return { error: "Haq kimga — haydovchini tanlang" };
  if (pay > 0 && !d.payType) return { error: "To'lov turini tanlang: naqd yoki oylik" };
  if (revenue > 0 && !d.vehicleId) return { error: "Kirim qaysi transportniki — transportni tanlang" };
  if ((refuel > 0 || costs.length || (d.km ?? 0) > 0 || (d.drumHours ?? 0) > 0) && !d.vehicleId) return { error: "Transportni tanlang — zapravka, xarajat va km mashinaga yoziladi" };
  const note = d.note || [d.pickup, d.dropoff].filter(Boolean).join(" → ");
  if (note.length < 3) return { error: "Izoh yoki tushirish joyini yozing (kamida 3 belgi)" };
  const split = gasSplitError(d);
  if (split) return { error: split };
  const date = d.date ?? new Date();
  if (date.getTime() > Date.now() + 86_400_000) return { error: "Sana kelajakda bo'lmasin" };

  const [driver, vehicle] = await Promise.all([
    d.driverId ? db.employee.findUnique({ where: { id: d.driverId }, select: { id: true, fullName: true, external: true } }) : null,
    d.vehicleId ? db.vehicle.findUnique({ where: { id: d.vehicleId }, select: { id: true, plate: true, fuelType: true } }) : null,
  ]);
  if (d.driverId && !driver) return { error: "Haydovchi topilmadi" };
  if (d.vehicleId && !vehicle) return { error: "Transport topilmadi" };
  // Ko'chadan haydovchi shtatda emas — oylik vedomostga kirmaydi
  if (pay > 0 && driver?.external && d.payType === "PAYROLL") return { error: "Ko'chadan haydovchi oylikda yo'q — to'lov turi faqat naqd" };
  if (pay > 0 && d.payType === "PAYROLL" && (await monthLocked(date))) return { error: "Shu oyning ish haqi vedomosti tasdiqlangan — oylikka yozib bo'lmaydi" };
  // Zapravka — mashinaning qoldig'i yuritiladigan yoqilg'isida («Dizel + metan» da metan); narx yozilmasa — oxirgi zapravkadagi
  const fuelType: FuelType = vehicle?.fuelType === "DIESEL_METHANE" ? "METHANE" : vehicle?.fuelType ?? "DIESEL";
  const fuelPrice = refuel > 0 ? (d.fuelPrice && d.fuelPrice > 0 ? d.fuelPrice : await lastFuelPrice(fuelType)) : null;
  if (refuel > 0 && !fuelPrice) return { error: "Zapravka narxini yozing (oldingi zapravka topilmadi)" };

  try {
    const row = await db.$transaction(async (tx) => {
      const e = await tx.logisticsEntry.create({
        data: {
          docNo: await nextNo(tx, "logisticsEntry", ENTRY_PREFIX), date, driverId: driver?.id ?? null, vehicleId: vehicle?.id ?? null,
          trips: Math.round(d.trips ?? 0), km: d.km ?? null,
          payAmount: pay > 0 ? pay : null, payType: pay > 0 ? (d.payType as DriverPayType) : null, revenue: revenue > 0 ? revenue : null,
          revenueType: revenue > 0 ? d.revenueType ?? null : null, pickup: d.pickup, dropoff: d.dropoff, cargo: d.cargo, drumHours: d.drumHours ?? null,
          kmGas: d.kmGas ?? null, drumHoursGas: d.drumHoursGas ?? null,
          note, clientToken: d.clientToken, createdById: userId,
        },
      });
      await audit(tx, userId, "CREATE", "LogisticsEntry", e.id, undefined, e);
      if (refuel > 0 && vehicle && fuelPrice) {
        const f = await tx.fuelLog.create({
          data: {
            vehicleId: vehicle.id, driverId: driver?.id ?? null, entryId: e.id, date, fuelType, liters: refuel, pricePerL: fuelPrice,
            amount: Math.round(refuel * fuelPrice), note: `Qo'lda qator ${e.docNo}`, createdById: userId,
          },
        });
        await audit(tx, userId, "CREATE", "FuelLog", f.id, undefined, f);
      }
      for (const [kind, amount, title] of costs) {
        const x = await tx.transportExpense.create({
          data: { kind, amount, date, vehicleId: vehicle!.id, driverId: driver?.id ?? null, entryId: e.id, note: `${title} · qo'lda qator ${e.docNo}`, createdById: userId },
        });
        await audit(tx, userId, "CREATE", "TransportExpense", x.id, undefined, x);
      }
      // Kirim — logistika hisobiga (zayavka dastavkasi kabi)
      if (revenue > 0) await syncEntryRevenueTx(tx, e.id, userId);
      // Realizatsiyadan avtomatik tushgan shu ish — takror, bekor (dispetcher qatori ustun)
      await dropAutoTwinsTx(tx, e, userId);
      return e;
    });
    if (pay > 0 && !opts.silent) notifyAfter(() => notifyRoles(PAY_APPROVER_ROLES, {
      type: "TRIP_PAY_APPROVE", title: `Qo'lda haydovchi haqi: ${opAt(row.date, row.createdAt)}`,
      body: `${driver!.fullName}${vehicle ? ` · ${vehicle.plate}` : ""} · ${money(pay)} · ${PAY_TYPE_LABEL[d.payType as DriverPayType].toLowerCase()} — Haydovchilar tabeli → «Oylik hisoblash» da tasdiqlang`,
    }, { except: userId }));
    return { ok: true, id: row.id, docNo: row.docNo };
  } catch (e) {
    // Bir vaqtda ikki marta yuborilgan forma — mavjudini qaytaramiz
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && d.clientToken) {
      const dup = await db.logisticsEntry.findUnique({ where: { clientToken: d.clientToken }, select: { id: true, docNo: true } });
      if (dup) return { ok: true, id: dup.id, docNo: dup.docNo };
    }
    throw e;
  }
}

/** Qator bilan birga yozilgan zapravka va xarajat — qator bekor bo'lganda ular ham (hisobotlarda qolib ketmasin). */
async function cancelLinked(tx: Prisma.TransactionClient, entryId: string, docNo: string, why: string, userId: string, now: Date) {
  const reason = `Qo'lda qator ${docNo} bekor qilindi: ${why}`.slice(0, 300);
  const [fuel, costs] = await Promise.all([
    tx.fuelLog.findMany({ where: { entryId, cancelledAt: null }, select: { id: true } }),
    tx.transportExpense.findMany({ where: { entryId, cancelledAt: null }, select: { id: true } }),
  ]);
  const data = { cancelledAt: now, cancelledById: userId, cancelReason: reason };
  if (fuel.length) await tx.fuelLog.updateMany({ where: { id: { in: fuel.map((f) => f.id) } }, data });
  if (costs.length) await tx.transportExpense.updateMany({ where: { id: { in: costs.map((c) => c.id) } }, data });
  for (const f of fuel) await audit(tx, userId, "STATUS_CHANGE", "FuelLog", f.id, { cancelledAt: null }, data);
  for (const c of costs) await audit(tx, userId, "STATUS_CHANGE", "TransportExpense", c.id, { cancelledAt: null }, data);
  await syncEntryRevenueTx(tx, entryId, userId); // logistika hisobidagi kirimi ham bekor
}

/** Bekor qilish / tahrirni nima to'sadi: naqdi kassaga o'tgan, yoki oyi vedomostda yopilgan oylik haq. */
async function cancelBlock(e: { date: Date; payType: DriverPayType | null; payApprovedAt: Date | null; payAmount: unknown }, what = "bekor qilib"): Promise<string | null> {
  if (e.payType === "CASH" && e.payApprovedAt) return `Naqd haq kassaga o'tgan — ${what} bo'lmaydi`;
  if (e.payType === "PAYROLL" && Number(e.payAmount ?? 0) > 0 && (await monthLocked(e.date))) return `Shu oyning ish haqi vedomosti tasdiqlangan — ${what} bo'lmaydi`;
  return null;
}

/** Dispetcher xato yozuvni bekor qiladi (sababi bilan). Shartli `updateMany` — ikki bosish bitta natija. */
export async function cancelLogisticsEntry(id: string, reason: string, userId: string): Promise<Result> {
  const why = String(reason ?? "").trim().slice(0, 300);
  if (why.length < 3) return { error: "Bekor qilish sababini yozing (kamida 3 belgi)" };
  const e = await db.logisticsEntry.findUnique({ where: { id } });
  if (!e) return { error: "Yozuv topilmadi" };
  if (e.cancelledAt) return { error: "Yozuv allaqachon bekor qilingan" };
  const block = await cancelBlock(e);
  if (block) return { error: block };
  const now = new Date();
  const ok = await db.$transaction(async (tx) => {
    const u = await tx.logisticsEntry.updateMany({ where: { id, cancelledAt: null, payApprovedAt: e.payApprovedAt }, data: { cancelledAt: now, cancelledById: userId, cancelReason: why } });
    if (u.count !== 1) return false;
    await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", id, { cancelledAt: null }, { cancelledAt: now, cancelReason: why });
    await cancelLinked(tx, id, e.docNo, why, userId, now);
    return true;
  });
  return ok ? { ok: true, id, docNo: e.docNo } : { error: "Yozuv boshqa joyda o'zgartirildi — sahifani yangilang" };
}

/**
 * Hisob varag'idan to'liq tahrir (`lib/ledger-edit.ts`): qator maydonlari ham yoziladi, qatorning zapravka/xarajati
 * shu tranzaksiyada moslanadi (`apply`). `costs` — tahrirdan keyin qatorda zapravka yoki xarajat qoladimi.
 */
export type EntrySheetEdit = {
  costs: boolean;
  apply: (tx: Prisma.TransactionClient, ctx: { date: Date; driverId: string | null; vehicleId: string | null; docNo: string }) => Promise<void>;
};

/**
 * Dispetcher qo'lda yozuvni tuzatadi («Qo'lda yozuvlar» → qalam): sana, haydovchi, transport, ish, haq, kirim, izoh.
 * Hisob varag'idan (`sheet`) — qator maydonlari ham: yuklash/tushirish joyi, yuk, baraban soati, kirim turi, zapravka, xarajat.
 * Naqdi kassaga o'tgan yoki oyi vedomostda yopilgan haqning summasi, turi, haydovchisi va oyi o'zgarmaydi (bekor qilish
 * bilan bir qoida), qolgan maydonlar tuzatiladi. Tasdiqlangan oylik haqning shulari o'zgarsa — tasdiq qaytadan.
 * Qator bilan yozilgan zapravka va xarajat sana/haydovchi bilan birga ko'chadi; ular bor qatorda transport o'zgarmaydi.
 */
export async function updateLogisticsEntry(id: string, d: EntryInput, userId: string, sheet?: EntrySheetEdit): Promise<{ ok: true; id: string; docNo: string; reapprove: boolean } | { error: string }> {
  const e = await db.logisticsEntry.findUnique({
    where: { id },
    include: { _count: { select: { fuelLogs: { where: { cancelledAt: null } }, expenses: { where: { cancelledAt: null } } } } },
  });
  if (!e) return { error: "Yozuv topilmadi" };
  if (e.cancelledAt) return { error: "Bekor qilingan yozuv tahrirlanmaydi" };
  const linked = e._count.fuelLogs + e._count.expenses > 0;
  const pay = Math.round(d.payAmount ?? 0), revenue = Math.round(d.revenue ?? 0);
  const drum = sheet ? d.drumHours ?? 0 : Number(e.drumHours ?? 0);
  const work = (d.km ?? 0) > 0 || (d.trips ?? 0) > 0 || drum > 0 || (sheet ? sheet.costs : linked);
  if (pay <= 0 && revenue <= 0 && !work) return { error: "Haydovchi haqi yoki kirim summasini kiriting (yoki km, reys soni)" };
  if (pay > 0 && !d.driverId) return { error: "Haq kimga — haydovchini tanlang" };
  if (pay > 0 && !d.payType) return { error: "To'lov turini tanlang: naqd yoki oylik" };
  if (revenue > 0 && !d.vehicleId) return { error: "Kirim qaysi transportniki — transportni tanlang" };
  if (sheet && revenue > 0 && !d.revenueType) return { error: LEDGER_REVENUE_REQUIRED };
  if (sheet && ((d.km ?? 0) > 0 || drum > 0 || sheet.costs) && !d.vehicleId) return { error: "Transportni tanlang — km, zapravka va xarajat mashinaga yoziladi" };
  if ((d.km ?? 0) > 0 && !d.vehicleId) return { error: "Transportni tanlang — km mashinaga yoziladi" };
  if (linked && d.vehicleId !== e.vehicleId) return { error: sheet
    ? "Qatorda o'z zapravka/xarajati bor — transportni o'zgartirib bo'lmaydi. Avval ularni 0 qilib saqlang yoki qatorni bekor qilib qayta yozing"
    : "Qatorda zapravka yoki xarajat bor — transportni o'zgartirib bo'lmaydi. Bekor qilib qayta yozing" };
  const note = sheet ? d.note || [d.pickup, d.dropoff].filter(Boolean).join(" → ") : d.note;
  if (note.length < 3) return { error: sheet ? "Izoh yoki tushirish joyini yozing (kamida 3 belgi)" : "Izohni yozing (kamida 3 belgi)" };
  const split = sheet ? gasSplitError(d) : null;
  if (split) return { error: split };
  const date = d.date ?? e.date;
  if (date.getTime() > Date.now() + 86_400_000) return { error: "Sana kelajakda bo'lmasin" };

  const [driver, vehicle] = await Promise.all([
    d.driverId ? db.employee.findUnique({ where: { id: d.driverId }, select: { id: true, fullName: true, external: true } }) : null,
    d.vehicleId ? db.vehicle.findUnique({ where: { id: d.vehicleId }, select: { id: true, plate: true } }) : null,
  ]);
  if (d.driverId && !driver) return { error: "Haydovchi topilmadi" };
  if (d.vehicleId && !vehicle) return { error: "Transport topilmadi" };

  const payType = pay > 0 ? (d.payType as DriverPayType) : null;
  const monthOf = (x: Date) => x.getFullYear() * 12 + x.getMonth();
  const payChanged = pay !== Math.round(Number(e.payAmount ?? 0)) || payType !== e.payType || (driver?.id ?? null) !== e.driverId || monthOf(date) !== monthOf(e.date);
  // Kassaga o'tgan naqd / yopilgan oy: haq qismi qotgan, qolgan maydonlar (km, joy, izoh…) tuzatiladi
  if (payChanged) {
    const block = await cancelBlock(e, "tahrirlab");
    if (block) return { error: block };
    if (pay > 0 && driver?.external && d.payType === "PAYROLL") return { error: "Ko'chadan haydovchi oylikda yo'q — to'lov turi faqat naqd" };
    if (pay > 0 && d.payType === "PAYROLL" && (await monthLocked(date))) return { error: "Shu oyning ish haqi vedomosti tasdiqlangan — oylikka yozib bo'lmaydi" };
  }
  const reapprove = !!e.payApprovedAt && payChanged;
  const data = {
    date, driverId: driver?.id ?? null, vehicleId: vehicle?.id ?? null, trips: Math.round(d.trips ?? 0), km: d.km ?? null,
    payAmount: pay > 0 ? pay : null, payType, revenue: revenue > 0 ? revenue : null, revenueType: revenue > 0 ? (sheet ? d.revenueType ?? null : revenueTypeOf(e.revenueType)) : null, note,
    ...(sheet ? { pickup: d.pickup, dropoff: d.dropoff, cargo: d.cargo, drumHours: d.drumHours ?? null, kmGas: d.kmGas ?? null, drumHoursGas: d.drumHoursGas ?? null } : {}),
    ...(reapprove ? { payApprovedAt: null, payApprovedById: null } : {}),
  };
  const before = {
    date: e.date, driverId: e.driverId, vehicleId: e.vehicleId, trips: e.trips, km: e.km, payAmount: e.payAmount, payType: e.payType,
    revenue: e.revenue, revenueType: e.revenueType, note: e.note, payApprovedAt: e.payApprovedAt,
    ...(sheet ? { pickup: e.pickup, dropoff: e.dropoff, cargo: e.cargo, drumHours: e.drumHours, kmGas: e.kmGas, drumHoursGas: e.drumHoursGas } : {}),
  };
  const ok = await db.$transaction(async (tx) => {
    const u = await tx.logisticsEntry.updateMany({ where: { id, cancelledAt: null, payApprovedAt: e.payApprovedAt }, data });
    if (u.count !== 1) return false;
    await audit(tx, userId, "UPDATE", "LogisticsEntry", id, before, data);
    // Qator bilan yozilgan zapravka va xarajat — yozuv sanasi va haydovchisi bilan bir xil tursin
    if (linked && (date.getTime() !== e.date.getTime() || data.driverId !== e.driverId)) {
      const move = { date, driverId: data.driverId };
      await tx.fuelLog.updateMany({ where: { entryId: id, cancelledAt: null }, data: move });
      await tx.transportExpense.updateMany({ where: { entryId: id, cancelledAt: null }, data: move });
    }
    if (sheet) await sheet.apply(tx, { date, driverId: data.driverId, vehicleId: data.vehicleId, docNo: e.docNo });
    await syncEntryRevenueTx(tx, id, userId); // kirim summasi/sanasi logistika hisobida ham
    return true;
  });
  if (!ok) return { error: "Yozuv boshqa joyda o'zgartirildi — sahifani yangilang" };
  if (reapprove && pay > 0) notifyAfter(() => notifyRoles(PAY_APPROVER_ROLES, {
    type: "TRIP_PAY_APPROVE", title: `Qo'lda haq tahrirlandi: ${opAt(date, e.createdAt)}`,
    body: `${driver!.fullName}${vehicle ? ` · ${vehicle.plate}` : ""} · ${money(pay)} · ${PAY_TYPE_LABEL[payType!].toLowerCase()} — qayta tasdiqlang (Haydovchilar tabeli)`,
  }, { except: userId }));
  return { ok: true, id, docNo: e.docNo, reapprove };
}

/**
 * Ish boshqaruvchi qo'lda yozilgan haqni tasdiqlaydi: oylik — vedomostga tushadi, naqd — shu tranzaksiyada kassaga
 * tasdiqlangan mexanik so'rovi ochiladi (transport bo'lsa — shu mashinaga, bo'lmasa «Boshqa xarajat»).
 */
export async function approveLogisticsEntries(ids: string[], userId: string): Promise<{ done: number; failed: number }> {
  const rows = await db.logisticsEntry.findMany({
    where: { id: { in: ids.slice(0, 500) }, ...pendingEntryWhere() },
    select: { id: true, docNo: true, date: true, payAmount: true, payType: true, vehicleId: true, note: true, createdById: true, driver: { select: { fullName: true } } },
  });
  const now = new Date();
  let done = 0, cashN = 0, cashSum = 0, payrollN = 0, payrollSum = 0;
  for (const e of rows) {
    const amount = Number(e.payAmount ?? 0);
    if (e.payType === "PAYROLL" && (await monthLocked(e.date))) continue;
    const ok = await db.$transaction(async (tx) => {
      const u = await tx.logisticsEntry.updateMany({ where: { id: e.id, cancelledAt: null, payApprovedAt: null }, data: { payApprovedAt: now, payApprovedById: userId } });
      if (u.count !== 1) return false;
      let mechId: string | null = null;
      if (e.payType === "CASH" && amount > 0) {
        const who = e.driver?.fullName ?? "haydovchi";
        const m = await tx.mechanicRequest.create({
          data: {
            docNo: await nextNo(tx, "mechanicRequest", "MX"), problem: TRIP_PAY_PROBLEM, amount, payee: who,
            ...(e.vehicleId ? { target: "TRANSPORT" as const, vehicleId: e.vehicleId } : { target: "OTHER" as const, object: "Haydovchi haqi (qo'lda yozuv)" }),
            note: `Qo'lda yozuv ${e.docNo} · haydovchi ${who} · naqd haq · ${e.note}`.slice(0, 500),
            status: "APPROVED", decidedById: userId, decidedAt: now, createdById: e.createdById,
          },
        });
        await tx.logisticsEntry.update({ where: { id: e.id }, data: { mechanicRequestId: m.id } });
        await audit(tx, userId, "CREATE", "MechanicRequest", m.id, undefined, m);
        mechId = m.id;
      }
      await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", e.id, { payApprovedAt: null }, { payApprovedAt: now, payType: e.payType, payAmount: amount, mechanicRequestId: mechId });
      return true;
    });
    if (!ok) continue;
    done++;
    if (e.payType === "CASH") { cashN++; cashSum += amount; } else { payrollN++; payrollSum += amount; }
  }
  notifyAfter(async () => {
    if (cashN) await notifyRoles(["SUPERVISOR"], { type: "KIRIM_APPROVED", title: `Haydovchiga naqd haq (qo'lda yozuv): ${cashN} ta`, body: `Jami ${money(cashSum)} — ish boshqaruvchi tasdiqlandi, pulni bering: «Mexanik so'rovlari» → Tasdiqlangan (zavod yoki logistika hisobidan)` }, { except: userId });
    if (payrollN) await notifyRoles(["ACCOUNTING"], { type: "TRIP_PAY_PAYROLL", title: `Oylikka haydovchi haqi (qo'lda yozuv): ${payrollN} ta`, body: `Jami ${money(payrollSum)} — tasdiqlandi, oy yakuni vedomostiga tushadi`, channel: "oddiy" }, { except: userId });
  });
  return { done, failed: ids.length - done };
}

/** Ish boshqaruvchi rad etadi: yozuv sababi bilan bekor bo'ladi, dispetcher kerak bo'lsa qayta yozadi. */
export async function rejectLogisticsEntry(id: string, reason: string, userId: string): Promise<Result> {
  const why = String(reason ?? "").trim().slice(0, 280);
  if (why.length < 3) return { error: "Rad etish sababini yozing" };
  const e = await db.logisticsEntry.findFirst({ where: { id, ...pendingEntryWhere() }, select: { docNo: true, date: true, createdAt: true, payAmount: true, createdById: true } });
  if (!e) return { error: "Yozuv tasdiq kutayotganlar ichida yo'q — sahifani yangilang" };
  const now = new Date(), text = `Rad etildi: ${why}`;
  const ok = await db.$transaction(async (tx) => {
    const u = await tx.logisticsEntry.updateMany({ where: { id, cancelledAt: null, payApprovedAt: null }, data: { cancelledAt: now, cancelledById: userId, cancelReason: text } });
    if (u.count !== 1) return false;
    await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", id, { cancelledAt: null }, { cancelledAt: now, cancelReason: text });
    await cancelLinked(tx, id, e.docNo, text, userId, now);
    return true;
  });
  if (!ok) return { error: "Yozuv boshqa joyda o'zgartirildi — sahifani yangilang" };
  notifyAfter(() => notifyUsers([e.createdById === userId ? null : e.createdById], {
    type: "TRIP_PAY_REJECTED", title: `Qo'lda haq rad etildi: ${opAt(e.date, e.createdAt)}`, body: `${money(Number(e.payAmount ?? 0))} — sabab: ${why}. Kerak bo'lsa qayta yozing`,
  }));
  return { ok: true, id, docNo: e.docNo };
}

export type EntryRow = {
  id: string; docNo: string; date: Date; driverId: string | null; driver: string | null; vehicleId: string | null; plate: string | null;
  trips: number; km: number | null; pay: number; payType: DriverPayType | null; approvedAt: Date | null; revenue: number; note: string;
  pickup: string | null; dropoff: string | null; cargo: string | null; drumHours: number | null;
  /** Naqd haq kassada qaysi holatda (tasdiqdan keyin) */
  cashStatus: string | null;
  createdBy: string; createdAt: Date; cancelledAt: Date | null; cancelReason: string | null;
};

/** Yozuvlar ro'yxati (tabel jadvali uchun) — yangisi oldin. */
export async function entryRows(where: Prisma.LogisticsEntryWhereInput, take = 500): Promise<EntryRow[]> {
  const rows = await db.logisticsEntry.findMany({
    where, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take,
    select: {
      id: true, docNo: true, date: true, driverId: true, vehicleId: true, trips: true, km: true, payAmount: true, payType: true, payApprovedAt: true,
      revenue: true, note: true, mechanicRequestId: true, createdAt: true, cancelledAt: true, cancelReason: true, pickup: true, dropoff: true, cargo: true, drumHours: true,
      driver: { select: { fullName: true } }, vehicle: { select: { plate: true } }, createdBy: { select: { fullName: true } },
    },
  });
  const mechIds = rows.map((r) => r.mechanicRequestId).filter((x): x is string => !!x);
  const mech = new Map(mechIds.length ? (await db.mechanicRequest.findMany({ where: { id: { in: mechIds } }, select: { id: true, status: true } })).map((m) => [m.id, m.status]) : []);
  return rows.map((r) => ({
    id: r.id, docNo: r.docNo, date: r.date, driverId: r.driverId, driver: r.driver?.fullName ?? null, vehicleId: r.vehicleId, plate: r.vehicle?.plate ?? null,
    trips: r.trips, km: r.km != null ? Number(r.km) : null, pay: Number(r.payAmount ?? 0), payType: r.payType, approvedAt: r.payApprovedAt,
    revenue: Number(r.revenue ?? 0), note: r.note, pickup: r.pickup, dropoff: r.dropoff, cargo: r.cargo, drumHours: r.drumHours != null ? Number(r.drumHours) : null,
    cashStatus: r.mechanicRequestId ? mech.get(r.mechanicRequestId) ?? null : null,
    createdBy: r.createdBy.fullName, createdAt: r.createdAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason,
  }));
}

// ───────────────────────── Realizatsiya (qo'lda, reyssiz qator) → Hisob varag'i ─────────────────────────

/** Mashina raqami solishtirish uchun: bo'shliqsiz, katta harf. */
const plateKey = (v: string | null | undefined) => (v ?? "").replace(/[\s-]/g, "").toUpperCase();
const REAL_PAY: Record<string, "BANK" | "CASH"> = { CASH: "CASH", BANK: "BANK", DEBT: "BANK" };

/*
 * Hisob varag'i takrori (2026-11-28, Otabek qarori — dispetcher qatori ustun): Realizatsiyadan avtomatik qator va shu kuni shu
 * xaridorga dispetcher qo'lda yozgan qator — bitta ish. Dispetcher qatorida km, baraban soati, haqiqiy haq bor, u bir nechta
 * reysni jamlab ham yozadi, shuning uchun avtomatik qator yaratilmaydi / bekor bo'ladi.
 * Moslik: shu kun + dispetcher qatorining tushirish joyi, izohi yoki yukida xaridor nomidagi so'z. Ko'p xaridorda uchraydigan
 * joy nomi (Yangiyo'l, Chinoz…) yolg'iz yetmaydi — mashina, telefonning oxirgi 4 raqami yoki miqdor ham mos bo'lsin.
 */
const twinNorm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[ʻʼ’‘`'"]/g, "").replace(/[^a-z0-9а-яё]+/g, " ").trim();
const TWIN_STOP = /^(yangi|zavod|insof|beton|realizatsiya|ttn|dona|kocha|mahalla|savdo|servis|mchj|aka)$/;
const TWIN_PLACE = /^(yangiy|chinoz|eshong|zangio|toshke|keles|bozsuv|xovos|paxta|yunuso|chirch|ortaov|orta|olmali|ohangar|yuqori)/;
const twinQty = (s: string | null | undefined) => {
  const m = (s ?? "").replace(",", ".").match(/(\d+(?:\.\d+)?)\s*(?:m3|m³|м3|dona|sht|ta)\b/i);
  return m ? Number(m[1]) : null;
};
type TwinSide = { customer: string; vehicleId: string | null; cargo: string | null; ttn?: string | null };
type TwinCand = { dropoff: string | null; note: string; cargo: string | null; vehicleId: string | null };
/** Matndagi TTN raqami: «TTN 744», «TTN744», «TTN.993», «TTN №1000». */
export const ttnInText = (s: string | null | undefined) => (s ?? "").match(/TTN[\s.:№#-]*(\d{2,})/i)?.[1] ?? null;
/**
 * Avtomatik qator (`auto`) dispetcher qatoriga (`q`) mosmi — bitta ish ikki marta yozilganmi.
 * Mashinalari ikkalasida yozilgan va har xil, yoki TTN raqamlari har xil bo'lsa — boshqa ish (2026-12-02: Eco Karton'ga
 * beton olib borgan mikserlar qatori shu kuni boshqa mashinadagi PK yuki TTN 999/1000 ni «takror» deb to'sib qo'ygan edi).
 */
export function ledgerTwin(auto: TwinSide, q: TwinCand): boolean {
  if (auto.vehicleId && q.vehicleId && auto.vehicleId !== q.vehicleId) return false;
  const at = auto.ttn?.trim() || null, qt = ttnInText(`${q.note} ${q.dropoff ?? ""} ${q.cargo ?? ""}`);
  if (at && qt) return at === qt;
  const words = twinNorm(auto.customer).split(" ").filter((w) => w.length >= 4 && !TWIN_STOP.test(w) && !/^\d+$/.test(w));
  const text = twinNorm(`${q.dropoff ?? ""} ${q.note} ${q.cargo ?? ""}`);
  const hit = (ws: string[]) => ws.some((w) => text.includes(w.slice(0, 6)));
  if (hit(words.filter((w) => !TWIN_PLACE.test(w)))) return true;
  if (!hit(words.filter((w) => TWIN_PLACE.test(w)))) return false;
  const phone = (auto.customer.replace(/\D/g, "").match(/\d{4}$/) ?? [""])[0];
  const qty = twinQty(auto.cargo);
  return (!!auto.vehicleId && auto.vehicleId === q.vehicleId) || (!!phone && text.replace(/\D/g, "").includes(phone)) || (qty !== null && qty === twinQty(q.cargo));
}
const dayRange = (d: Date) => { const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return { gte: a, lt: new Date(a.getTime() + 86_400_000) }; };
/** Avtomatik qatordagi xaridor: izohdagi «Realizatsiya: <xaridor> · TTN …» */
const autoCustomer = (note: string) => note.replace(/^(Realizatsiya|Sklad):\s*/, "").replace(/\s*·.*$/, "");

/**
 * Dispetcher qatori yozilgach — shu kungi mos avtomatik qatorlar bekor (haqi tasdiqlangan yoki zapravka/xarajat bog'langani
 * qoladi). Bekor qilingan avtomatik qator Realizatsiyadan qayta tiklanmaydi (`syncRealizationLedgerTx`).
 */
async function dropAutoTwinsTx(tx: Prisma.TransactionClient, e: { id: string; docNo: string; date: Date } & TwinCand, userId: string): Promise<string[]> {
  const autos = await tx.logisticsEntry.findMany({
    where: { OR: [{ realizationEntryId: { not: null } }, { waybillId: { not: null } }], cancelledAt: null, payApprovedAt: null, date: dayRange(e.date), fuelLogs: { none: { cancelledAt: null } }, expenses: { none: { cancelledAt: null } } },
    select: { id: true, docNo: true, note: true, cargo: true, vehicleId: true },
  });
  const now = new Date(), why = `Takror: shu ish dispetcher qatori ${e.docNo} da`;
  const dropped: string[] = [];
  for (const a of autos) {
    if (!ledgerTwin({ customer: autoCustomer(a.note), vehicleId: a.vehicleId, cargo: a.cargo, ttn: ttnInText(a.note) }, e)) continue;
    const u = await tx.logisticsEntry.updateMany({ where: { id: a.id, cancelledAt: null }, data: { cancelledAt: now, cancelledById: userId, cancelReason: why } });
    if (u.count !== 1) continue;
    await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", a.id, { cancelledAt: null }, { cancelledAt: now, cancelReason: why });
    await cancelLinked(tx, a.id, a.docNo, why, userId, now);
    dropped.push(a.docNo);
  }
  return dropped;
}

/** TTN guruhi kaliti: shu kun, shu TTN raqami, shu mashina (`prev` — o'chirilgan / tahrirdan oldingi qator). */
export type RealTtnKey = { date: Date; ttn: string | null; vehicle: string | null };
const ttnKeyOf = (k: RealTtnKey) => (k.ttn?.trim() ? `${k.date.getTime()}|${k.ttn.trim()}|${plateKey(k.vehicle)}` : null);
const realCargo = (re: { productName: string; qty: Prisma.Decimal | number; unit: string }) => `${re.productName} · ${fmtNum(Number(re.qty), 3)} ${re.unit === "m3" ? "m³" : re.unit}`;

/**
 * Bitta TTN — bitta mashina, bitta reys (2026-12-02, Otabek: «realizatsiya orqali Hisob varag'iga ma'lumot keladi, xato bo'lmasin —
 * logistika moliya ulangan»): TTN'ning bir nechta mahsulot qatori Hisob varag'ida bitta qator. Dostavka qaysi mahsulot qatoriga
 * yozilgan bo'lsa ham — shu qatorga yig'iladi (ikkinchi qator ochilmaydi). TTN'siz qator — o'zi alohida.
 */
async function ttnGroupTx(tx: Prisma.TransactionClient, k: RealTtnKey) {
  const ttn = k.ttn?.trim();
  if (!ttn) return [];
  const list = await tx.realizationEntry.findMany({ where: { cancelledAt: null, date: k.date, ttn }, orderBy: { createdAt: "asc" } });
  return list.filter((x) => plateKey(x.vehicle) === plateKey(k.vehicle));
}
async function lockTtn(tx: Prisma.TransactionClient, k: RealTtnKey) {
  const key = ttnKeyOf(k);
  if (key) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"realledger:ttn:" + key}))`;
}
/**
 * TTN guruhining Hisob varag'idagi asosiy qatori (bog'langan faol qatorlardan eng birinchisi) va unga tushadigan realizatsiya
 * qatorlari: o'z faol qatori bo'lmaganlari (bekor qilingan yoki umuman yo'q). O'z faol qatori bor qator (eski takror) — o'zida
 * qoladi, asosiy qatorga qo'shilmaydi: bir dostavka ikki joyda sanalmaydi.
 */
async function ttnLeadTx(tx: Prisma.TransactionClient, group: Awaited<ReturnType<typeof ttnGroupTx>>) {
  if (!group.length) return null;
  const les = await tx.logisticsEntry.findMany({ where: { realizationEntryId: { in: group.map((g) => g.id) } }, orderBy: { createdAt: "asc" } });
  const live = les.filter((l) => !l.cancelledAt);
  const lead = live[0] ?? null;
  const ownLive = new Set(live.filter((l) => l.id !== lead?.id).map((l) => l.realizationEntryId));
  return { lead, any: les.length > 0, members: group.filter((g) => !ownLive.has(g.id)) };
}
/** Asosiy qatorga TTN'ning dostavkasi (yig'indi) va butun yuki. */
async function syncTtnLeadTx(tx: Prisma.TransactionClient, k: RealTtnKey, userId: string): Promise<void> {
  await lockTtn(tx, k);
  const g = await ttnLeadTx(tx, await ttnGroupTx(tx, k));
  if (!g?.lead) return;
  const sum = g.members.reduce((s, m) => s + Number(m.delivery), 0);
  const top = [...g.members].sort((a, b) => Number(b.delivery) - Number(a.delivery))[0];
  const data = {
    revenue: sum > 0 ? Math.round(sum * 100) / 100 : null,
    revenueType: sum > 0 && top ? REAL_PAY[top.payGroup] ?? "BANK" : null,
    cargo: g.members.map(realCargo).join("; ").slice(0, 120),
  };
  const le = g.lead;
  if (Number(le.revenue ?? 0) === Number(data.revenue ?? 0) && (le.revenueType ?? null) === data.revenueType && le.cargo === data.cargo) return;
  await tx.logisticsEntry.update({ where: { id: le.id }, data });
  await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, { revenue: le.revenue, revenueType: le.revenueType, cargo: le.cargo }, { ...data, via: "realizatsiya-ttn" });
  await syncEntryRevenueTx(tx, le.id, userId);
}

/**
 * Realizatsiyadagi qo'lda (reyssiz) qator Hisob varag'ida qator bo'lib turadi (foydalanuvchi qarori, 2026-11-26):
 * bitta `LogisticsEntry` (`realizationEntryId`). Realizatsiyadan olinadi: sana, mashina (raqami ro'yxatdagiga mos kelsa),
 * ortilgan joy → yuklash, manzil (bo'lmasa xaridor) → tushirish, mahsulot va miqdor → yuk, dastavka → kirim (to'lov turi bo'yicha:
 * naqd — «Dostavka — naqd», perech./qarz — «Dostavka — perech.»). Haydovchi, km, haq va xarajatni dispetcher to'ldiradi — bo'sh
 * bo'lsa qator «Qisman». Kirim logistika kassasiga (`syncEntryRevenueTx`).
 * Bir TTN'ning bir nechta qatori — bitta Hisob varag'i qatori, dostavka yig'indisi bilan (`syncTtnLeadTx`).
 *
 * Realizatsiya qatori tahrirlansa — shu maydonlar yangilanadi (dispetcher to'ldirgan km, haydovchi, haq tegilmaydi; mashina va
 * joylar faqat bo'sh bo'lsa). O'chirilsa — Hisob varag'idagi qator TTN'ning qolgan qatoriga o'tadi, qolgani bo'lmasa bekor
 * (haqi tasdiqlangan bo'lsa — bog'lanish uziladi, qator qoladi). `prev` — o'chirilgan / tahrirdan oldingi qator (eski TTN guruhi
 * qayta hisoblanadi). Idempotent, tranzaksiya ichida.
 */
export async function syncRealizationLedgerTx(tx: Prisma.TransactionClient, realizationEntryId: string, userId: string, prev?: RealTtnKey): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"realledger:" + realizationEntryId}))`;
  const [re, le] = await Promise.all([
    tx.realizationEntry.findUnique({ where: { id: realizationEntryId } }),
    tx.logisticsEntry.findUnique({ where: { realizationEntryId } }),
  ]);
  const now = new Date();
  // Eski TTN guruhi (o'chirilgan qator yoki TTN/mashina/sana o'zgargan) — oxirida qayta hisoblanadi
  const prevGroup = prev && ttnKeyOf(prev) && (!re || re.cancelledAt || ttnKeyOf(prev) !== ttnKeyOf(re)) ? prev : null;
  if (!re || re.cancelledAt) {
    if (!le || le.cancelledAt) { if (prevGroup) await syncTtnLeadTx(tx, prevGroup, userId); return; }
    // TTN'ning boshqa mahsulot qatori qolgan — reys o'sha qator bilan davom etadi (qator va haydovchi/km saqlanadi)
    if (prevGroup) {
      await lockTtn(tx, prevGroup);
      const rest = (await ttnGroupTx(tx, prevGroup)).filter((x) => x.id !== realizationEntryId);
      const linked = new Set((await tx.logisticsEntry.findMany({ where: { realizationEntryId: { in: rest.map((x) => x.id) } }, select: { realizationEntryId: true } })).map((x) => x.realizationEntryId));
      const heir = rest.find((x) => !linked.has(x.id));
      if (heir) {
        await tx.logisticsEntry.update({ where: { id: le.id }, data: { realizationEntryId: heir.id } });
        await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, { realizationEntryId }, { realizationEntryId: heir.id, reason: "Realizatsiya qatori o'chirildi — shu TTN'ning boshqa qatoriga o'tdi" });
        await syncTtnLeadTx(tx, prevGroup, userId);
        return;
      }
    }
    if (le.payApprovedAt) {
      await tx.logisticsEntry.update({ where: { id: le.id }, data: { realizationEntryId: null } });
      await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, { realizationEntryId }, { realizationEntryId: null, reason: "Realizatsiya qatori o'chirildi — haq tasdiqlangan, qator qoldi" });
      return;
    }
    const why = "Realizatsiya qatori o'chirildi";
    await tx.logisticsEntry.update({ where: { id: le.id }, data: { cancelledAt: now, cancelledById: userId, cancelReason: why } });
    await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", le.id, { cancelledAt: null }, { cancelledAt: now, cancelReason: why });
    await cancelLinked(tx, le.id, le.docNo, why, userId, now);
    return;
  }

  await lockTtn(tx, re);
  const group = await ttnGroupTx(tx, re);
  const g = await ttnLeadTx(tx, group);
  const plates = await tx.vehicle.findMany({ where: { isActive: true }, select: { id: true, plate: true } });
  const vehicleId = re.vehicle ? plates.find((v) => plateKey(v.plate) === plateKey(re.vehicle))?.id ?? null : null;
  const revenue = Number(re.delivery) > 0 ? Number(re.delivery) : null;
  const cargo = realCargo(re).slice(0, 120);
  const note = `Realizatsiya: ${re.customerName}${re.ttn ? ` · TTN ${re.ttn}` : ""}`.slice(0, 300);
  const base = {
    date: re.date, revenue, revenueType: revenue ? REAL_PAY[re.payGroup] ?? "BANK" : null, cargo, note,
  };
  const after = async () => {
    if (g?.lead || group.length) await syncTtnLeadTx(tx, re, userId);
    if (prevGroup) await syncTtnLeadTx(tx, prevGroup, userId);
  };
  if (le) {
    // Dispetcher bekor qilgan (masalan, takror bo'lgani uchun) — qayta tiklanmaydi; dostavkasi TTN'ning asosiy qatoriga o'tadi
    if (le.cancelledAt) return after();
    // TTN'ning asosiy qatori — dostavka va yuk butun TTN bo'yicha (`syncTtnLeadTx`), bu yerda yozilmaydi
    const isLead = g?.lead?.id === le.id;
    const own = isLead ? { date: base.date, note: base.note } : base;
    const data = {
      ...own,
      ...(!le.vehicleId && vehicleId ? { vehicleId } : {}),
      ...(!le.pickup && re.loadPlace ? { pickup: re.loadPlace.slice(0, 120) } : {}),
      ...(!le.dropoff ? { dropoff: (re.destination || re.customerName).slice(0, 160) } : {}),
    };
    // Haqi tasdiqlangan qatorning sanasi o'zgarmaydi (oylik/kassa shu sanaga bog'langan)
    if (le.payApprovedAt) delete (data as { date?: Date }).date;
    const changed = Object.entries(data).some(([k, v]) => {
      const cur = (le as Record<string, unknown>)[k];
      return cur instanceof Date ? (v as Date).getTime() !== cur.getTime() : cur != null && typeof cur === "object" ? Number(cur) !== Number(v ?? 0) : (cur ?? null) !== (v ?? null);
    });
    if (changed) {
      await tx.logisticsEntry.update({ where: { id: le.id }, data });
      await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, undefined, { ...data, via: "realizatsiya" });
    }
    if (!isLead) await syncEntryRevenueTx(tx, le.id, userId);
    return after();
  }
  // Shu TTN'ning qatori Hisob varag'ida bor — ikkinchisi ochilmaydi, dostavka unga yig'iladi
  if (g?.lead) return after();
  // TTN qatorini dispetcher bekor qilgan — qayta tiklanmaydi
  if (g?.any) return after();
  // Shu ishni dispetcher allaqachon yozgan bo'lsa — avtomatik qator ochilmaydi (takror bo'lmasin)
  const manual = await tx.logisticsEntry.findMany({
    where: { realizationEntryId: null, waybillId: null, cancelledAt: null, date: dayRange(re.date) },
    select: { dropoff: true, note: true, cargo: true, vehicleId: true },
  });
  if (manual.some((q) => ledgerTwin({ customer: re.customerName, vehicleId, cargo, ttn: re.ttn }, q))) return after();
  const e = await tx.logisticsEntry.create({
    data: {
      ...base, docNo: await nextNo(tx, "logisticsEntry", ENTRY_PREFIX), realizationEntryId, vehicleId, driverId: null, trips: 1,
      pickup: re.loadPlace?.slice(0, 120) || null, dropoff: (re.destination || re.customerName).slice(0, 160), createdById: userId,
    },
  });
  await audit(tx, userId, "CREATE", "LogisticsEntry", e.id, undefined, { ...e, via: "realizatsiya" });
  await syncEntryRevenueTx(tx, e.id, userId);
  return after();
}

// ───────────────────────── Skladlararo TTN → Hisob varag'i ─────────────────────────

/**
 * Skladlararo TTN (`lib/waybill-transfer.ts`) reysi Hisob varag'ida sotuv TTN'idagidek bitta qator: haydovchi, mashina, yuk, yo'nalish.
 * Kirim yo'q — yuk o'z skladimizga boradi, dostavka puli olinmaydi. Km, baraban soati va haqni dispetcher to'ldiradi.
 * Qator bor bo'lsa (yuk xati tahrirga qaytarilib qayta yozilgan) — yuk va sana yangilanadi, dispetcher to'ldirgani tegilmaydi.
 * Shu ishni dispetcher qo'lda yozgan bo'lsa yangi qator ochilmaydi; u bekor qilgani qayta tiklanmaydi.
 */
export async function syncWaybillLedgerTx(
  tx: Prisma.TransactionClient,
  w: { id: string; no: string; date: Date; vehicle: string | null; driverId: string | null; loadPlace: string | null; destination: string | null; cargo: string; from: string; to: string },
  userId: string,
): Promise<void> {
  const le = await tx.logisticsEntry.findUnique({ where: { waybillId: w.id } });
  if (le?.cancelledAt) return;
  const plates = await tx.vehicle.findMany({ where: { isActive: true }, select: { id: true, plate: true } });
  const vehicleId = w.vehicle ? plates.find((v) => plateKey(v.plate) === plateKey(w.vehicle))?.id ?? null : null;
  const base = { date: w.date, cargo: w.cargo.slice(0, 120), note: `Sklad: ${w.to} · TTN ${w.no}`.slice(0, 300) };
  if (le) {
    const data = {
      ...base, ...(le.payApprovedAt ? { date: le.date } : {}),
      ...(vehicleId && !le.payApprovedAt ? { vehicleId } : {}), ...(w.driverId && !le.payApprovedAt ? { driverId: w.driverId } : {}),
      pickup: (w.loadPlace || w.from).slice(0, 120), dropoff: (w.destination || w.to).slice(0, 160),
    };
    await tx.logisticsEntry.update({ where: { id: le.id }, data });
    await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, le, { ...data, via: "ttn-sklad" });
    return;
  }
  const manual = await tx.logisticsEntry.findMany({
    where: { realizationEntryId: null, waybillId: null, cancelledAt: null, date: dayRange(w.date) },
    select: { dropoff: true, note: true, cargo: true, vehicleId: true },
  });
  if (manual.some((q) => ledgerTwin({ customer: w.to, vehicleId, cargo: base.cargo, ttn: w.no }, q))) return;
  const e = await tx.logisticsEntry.create({
    data: {
      ...base, docNo: await nextNo(tx, "logisticsEntry", ENTRY_PREFIX), waybillId: w.id, vehicleId, driverId: w.driverId, trips: 1,
      pickup: (w.loadPlace || w.from).slice(0, 120), dropoff: (w.destination || w.to).slice(0, 160), createdById: userId,
    },
  });
  await audit(tx, userId, "CREATE", "LogisticsEntry", e.id, undefined, { ...e, via: "ttn-sklad" });
}

/** Yuk xati bekor bo'ldi: reys qatori ham bekor; haqi tasdiqlangan bo'lsa — bog'lanish uziladi, qator (va haq) qoladi. */
export async function dropWaybillLedgerTx(tx: Prisma.TransactionClient, waybillId: string, why: string, userId: string): Promise<void> {
  const le = await tx.logisticsEntry.findUnique({ where: { waybillId } });
  if (!le || le.cancelledAt) return;
  if (le.payApprovedAt) {
    await tx.logisticsEntry.update({ where: { id: le.id }, data: { waybillId: null } });
    await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, { waybillId }, { waybillId: null, reason: `${why} — haq tasdiqlangan, qator qoldi` });
    return;
  }
  const now = new Date();
  // Bog'lanish ham uziladi: shu yuk xati keyin qayta yozilsa, yangi qator ochilsin
  await tx.logisticsEntry.update({ where: { id: le.id }, data: { waybillId: null, cancelledAt: now, cancelledById: userId, cancelReason: why } });
  await audit(tx, userId, "STATUS_CHANGE", "LogisticsEntry", le.id, { cancelledAt: null }, { cancelledAt: now, cancelReason: why });
  await cancelLinked(tx, le.id, le.docNo, why, userId, now);
}
