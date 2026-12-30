import type { AttendanceStatus } from "@/generated/prisma";

/* Tabel katagi qiymati — server (`lib/hr/tabel.ts`) va brauzer (`ish-haqi/tabel-grid.tsx`) bir xil tushunadi. */

export const TABEL_CODES: Record<string, AttendanceStatus> = { H: "ABSENT", K: "SICK", T: "LEAVE", D: "DAYOFF" };
export const TABEL_CODE_OF: Partial<Record<AttendanceStatus, string>> = { ABSENT: "H", SICK: "K", LEAVE: "T", DAYOFF: "D" };
export const TABEL_MAX_HOURS = 24;

export type TabelParsed = { kind: "clear" } | { kind: "hours"; hours: number | null } | { kind: "status"; status: AttendanceStatus };

/**
 * «8», «7,5», «4.5» — soat; «0» — kun hisoblanmaydi (Face ID / vaqt bilan belgilangan kun ham ish kunidan chiqadi);
 * «+» — to'liq kun; H/K/T/D (kirill Н/К/Т/Д ham) — holat; bo'sh yoki «-» — tozalash (davomatdagi vaqt qaytadi).
 */
export function parseTabelValue(raw: string): TabelParsed | { error: string } {
  const t = raw.trim().replace(/\s+/g, "").toUpperCase();
  if (!t || t === "-") return { kind: "clear" };
  const lat = t.replace("Н", "H").replace("К", "K").replace("Т", "T").replace("Д", "D");
  if (TABEL_CODES[lat]) return { kind: "status", status: TABEL_CODES[lat] };
  if (t === "+") return { kind: "hours", hours: null };
  const n = Number(t.replace(",", "."));
  if (!Number.isFinite(n) || n < 0) return { error: `«${raw}» — soat (masalan 8) yoki H/K/T/D yozing` };
  if (n > TABEL_MAX_HOURS) return { error: `«${raw}» — bir kunda ${TABEL_MAX_HOURS} soatdan ko'p bo'lmaydi` };
  return { kind: "hours", hours: Math.round(n * 100) / 100 };
}

/**
 * Bayram kuni (Otdel kadr → «Ish tartibi va bayramlar») ishlagan kun/soat necha baravar hisoblanadi: 2 — jami 2 kunlik.
 * Oklad: oylik ÷ norma kun = kunlik; norma bayramsiz, shuning uchun kelmasa oylik kamaymaydi, kelsa + 2 kunlik.
 * Tabel, Oylik varaqlari va vedomost shu qoidadan.
 */
export const HOLIDAY_FACTOR = 2;

/**
 * Dam olish kuni (xodim grafigi: 6/1, 5/2, 4/3 yoki «Grafik» katagi) ishlagan kun ham 2 kunlik — shu oydan boshlab
 * (foydalanuvchi qarori, 2026-12-30). Oldingi oylar yopilgan — ularning tabeli eskicha ko'rinadi.
 */
export const OFFDAY_PAY_FROM = "2026-12";

/** Ishlagan kun necha kunlik: bayram yoki dam olish kuni — 2, oddiy ish kuni — 1. Tabel, Oylik varaqlari, vedomost — bitta qoida. */
export function dayFactor(iso: string, d: { holiday: boolean; off: boolean }): number {
  return d.holiday || (d.off && iso.slice(0, 7) >= OFFDAY_PAY_FROM) ? HOLIDAY_FACTOR : 1;
}

/** Tabel «Hisob» iga tabeldan tashqari qo'shiladigan qism (`lib/hr/tabel-earnings.ts` → `tabelExtras`). */
/** `fix` — Oylik varaqlarida «Hisob» qalami bilan qo'lda tuzatish (±, `PayAdjustment.category = "HISOB"`). */
export type TabelExtra = { sheet: number; brak: number; trip: number; brigades: string[]; trips: number; fix: number; /** BRU: oylikchilar uchun ayirilgani */ cut?: number };

/** «Hisob» tuzatishi saqlanadigan `PayAdjustment.category` — ushlanma emas, vedomostda bonus (+) / jarima (−) bo'lib tushadi. */
export const HISOB_FIX_CAT = "HISOB";

/** Oklad / kunbay / soatbay hisobi (tabel kunlari va soatidan); sdelka — null (puli brigada varag'idan). */
export function tabelBase(r: { payType: string; rate: number; normDays: number }, days: number, hours: number): number | null {
  return r.payType === "SALARY" ? (r.normDays > 0 ? (r.rate * days) / r.normDays : 0) : r.payType === "DAILY" ? r.rate * days : r.payType === "HOURLY" ? r.rate * hours : null;
}
