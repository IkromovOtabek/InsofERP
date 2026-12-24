import type { LedgerRevenueType } from "@/generated/prisma";

/**
 * Hisob varag'idagi qo'lda qator kirimi turi (`LogisticsEntry.revenueType`): dostavka — perechisleniye
 * yoki naqd, «Obyekt» — zavodning o'zi uchun ish (zavodga olib kelingan narsa). Hammasi logistika daromadi, foydaga kiradi.
 * Usluga alohida tur emas (foydalanuvchi qarori, 2026-12-24): bazadagi eski SERVICE_BANK / SERVICE_CASH yozuvlari o'qishda ham,
 * qayta saqlashda ham Dostavkaga qo'shiladi (`revenueTypeOf`).
 * Klientda ham ishlatiladi — bazaga murojaat yo'q.
 */
export const LEDGER_REVENUE_TYPES = ["BANK", "CASH", "OBJECT"] as const satisfies readonly LedgerRevenueType[];

export type RevenueType = (typeof LEDGER_REVENUE_TYPES)[number];

/** Bazadagi tur → ko'rsatiladigan tur: eski usluga — dostavka (perech. / naqd). */
export const revenueTypeOf = (t: LedgerRevenueType | null | undefined): RevenueType | null =>
  t === "SERVICE_BANK" ? "BANK" : t === "SERVICE_CASH" ? "CASH" : t ?? null;

export const LEDGER_REVENUE_LABEL: Record<RevenueType, string> = {
  BANK: "Dostavka — perech.",
  CASH: "Dostavka — naqd",
  OBJECT: "Obyekt (zavod uchun)",
};

/**
 * «Excel orqali qo'shish» matn ustunlari chegarasi — qo'lda qator maydonlari bilan bir xil (`entrySchema`); server
 * (`lib/ledger-import.ts`) ham, oyna ham shu bo'yicha tekshiradi.
 */
export const LEDGER_TEXT_MAX = { pickup: 120, dropoff: 160, cargo: 120, note: 300, ttn: 120 } as const;

export const LEDGER_REVENUE_REQUIRED = "Kirim turini tanlang: dostavka (naqd / perech.), yoki obyekt (zavod uchun)";
