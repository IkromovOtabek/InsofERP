import type { DriverPayType } from "@/generated/prisma";
import type { LedgerRow, LedgerTotals } from "@/lib/driver-ledger";

/**
 * Hisob varag'i jami va haydovchi jamlanmasi — bazaga murojaatsiz, brauzerda ham ishlaydi: varaqdagi ustun filtrlari
 * (`logistika/tabel/ledger-sheet.tsx`) jami qatorini ko'rinib turgan qatorlardan qayta hisoblaydi. `lib/driver-ledger.ts`
 * shu funksiyalarni qayta eksport qiladi. Qator sarfi (`fuelUse`) ham shu yerda — formalar yozilayotgan qiymat bilan
 * yoqilg'i qoldig'ini varaqdagidek ko'rsatsin.
 */

/**
 * Mashinasi yozilmagan qo'lda qator (Realizatsiyadan tushgan yoki mashinasiz yozilgan) — alohida «Mashina yo'q» varag'ida;
 * mashina tanlanguncha «Qisman». Yoqilg'i normasi yo'q (sarf 0).
 */
export const NO_VEHICLE = "-";

export const PAY_TYPE_LABEL: Record<DriverPayType, string> = { CASH: "Naqd", PAYROLL: "Oylik" };

/** Qoldiq yuritiladigan yoqilg'i normasi: [100 km ga, baraban soatiga]; transport kartasida yozilmagan — null. */
export type FuelNorm = [number, number] | null;

/**
 * Qatorning norma bo'yicha sarfi. DT / gazga bo'lingan qatorda (`kmGas` / `hoursGas` yozilgan) faqat o'z qismi ketadi:
 * `gas` — gazda yurgani, dizelda — qolgani.
 */
export function fuelUse(norm: FuelNorm, gas: boolean, r: { km: number; hours: number | null; kmGas?: number | null; hoursGas?: number | null }): number | null {
  if (!norm) return null;
  let km = r.km, h = r.hours ?? 0;
  if (r.kmGas != null || r.hoursGas != null) {
    const gKm = Math.min(km, r.kmGas ?? 0), gH = Math.min(h, r.hoursGas ?? 0);
    [km, h] = gas ? [gKm, gH] : [km - gKm, h - gH];
  }
  return Math.round(((km * norm[0]) / 100 + h * norm[1]) * 10) / 10;
}

/** Jami uchun yetadigan ustunlar (varaqqa tahrir ma'lumoti — `refs`, `src` — yuborilmaydi). */
type SumRow = Pick<LedgerRow, "trips" | "km" | "workHours" | "refuel" | "fuelSum" | "drumUse" | "unit" | "use" | "useExtra" | "pay" | "repair" | "parts" | "vulc" | "other" | "fuelCost" | "extCost" | "fuelOpen" | "total"
  | "revBank" | "revCash" | "revDebt" | "revOther" | "revenue" | "profit">;

/** Qatorlar jami (mashina varag'i yoki hammasi uchun). */
export function ledgerTotals(rows: SumRow[]): LedgerTotals {
  const total: LedgerTotals = {
    rows: rows.length, trips: 0, km: 0, hours: 0, useGas: 0, useDt: 0, drumUse: 0, refuel: 0, fuelSum: 0, pay: 0, repair: 0, parts: 0, vulc: 0, other: 0, fuelCost: 0, extCost: 0, fuelOpen: 0, total: 0,
    revBank: 0, revCash: 0, revDebt: 0, revOther: 0, revenue: 0, profit: 0,
  };
  for (const r of rows) {
    total.trips += r.trips; total.km += r.km; total.hours += r.workHours ?? 0; total.refuel += r.refuel; total.fuelSum += r.fuelSum; total.drumUse += r.drumUse ?? 0;
    if (r.unit === "m³") total.useGas += r.use ?? 0; else total.useDt += r.use ?? 0;
    total.useDt += r.useExtra ?? 0;
    total.pay += r.pay; total.repair += r.repair; total.parts += r.parts; total.vulc += r.vulc; total.other += r.other; total.fuelCost += r.fuelCost; total.extCost += r.extCost; total.fuelOpen += r.fuelOpen; total.total += r.total;
    total.revBank += r.revBank; total.revCash += r.revCash; total.revDebt += r.revDebt;
    total.revOther += r.revOther; total.revenue += r.revenue; total.profit += r.profit;
  }
  return total;
}

/** Varaq ostidagi jamlanma (Excel'dagi ISMI / OYLIK / NAXT): haydovchi bo'yicha haq — oylik, naqd va hali narxsiz (taklif). */
export type DriverPaySum = { driverId: string; driver: string; payroll: number; cash: number; suggested: number; total: number };

export function driverPaySums(rows: Pick<LedgerRow, "driverId" | "driver" | "pay" | "amount" | "payType">[]): DriverPaySum[] {
  const out = new Map<string, DriverPaySum>();
  for (const r of rows) {
    if (!r.driverId || r.pay <= 0) continue;
    const d = out.get(r.driverId) ?? { driverId: r.driverId, driver: r.driver ?? "—", payroll: 0, cash: 0, suggested: 0, total: 0 };
    if (r.amount == null) d.suggested += r.pay; else if (r.payType === "CASH") d.cash += r.pay; else d.payroll += r.pay;
    d.total += r.pay;
    out.set(r.driverId, d);
  }
  return [...out.values()].sort((a, b) => b.total - a.total);
}
