/** Oy kaliti "2026-10" — moliyaviy hisobotlar ustunlari. Sana server mahalliy vaqtida (ish haqi, BI bilan bir xil). */
export type MonthKey = string;

export const monthKeyOf = (d: Date): MonthKey => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

export function monthStart(key: MonthKey): Date {
  const [y, m] = key.split("-").map(Number);
  return new Date(y!, m! - 1, 1);
}

/** Oyning keyingi oy boshi (oraliq `[monthStart, monthEnd)`). */
export function monthEnd(key: MonthKey): Date {
  const [y, m] = key.split("-").map(Number);
  return new Date(y!, m!, 1);
}

export function addMonths(key: MonthKey, n: number): MonthKey {
  const [y, m] = key.split("-").map(Number);
  return monthKeyOf(new Date(y!, m! - 1 + n, 1));
}

/** `from` dan boshlab `count` ta oy. */
export const monthRange = (from: MonthKey, count: number): MonthKey[] => Array.from({ length: count }, (_, i) => addMonths(from, i));

/** Ustun sarlavhasi: "10.2026" (jadvaldagidek). */
export const monthLabel = (key: MonthKey) => `${key.slice(5)}.${key.slice(0, 4)}`;

export const isMonthKey = (s: unknown): s is MonthKey => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** Ikki oy kaliti orasidagi farq (b − a), oylarda. */
export function monthDiff(a: MonthKey, b: MonthKey): number {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by! - ay!) * 12 + (bm! - am!);
}

/** Aniq kunlar oralig'i `[from, to)` — oylar chekkadan kesilganda (berilmasa — to'liq oylar). */
export type Clip = { from: Date; to: Date };

const dd = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
/** Oraliq yozuvi: "10.12.2026 — 25.12.2026" yoki bitta kun. */
export function clipLabel(c: Clip): string {
  const last = new Date(c.to.getFullYear(), c.to.getMonth(), c.to.getDate() - 1);
  return dd(c.from) === dd(last) ? dd(last) : `${dd(c.from)} — ${dd(last)}`;
}

/** Ustun sarlavhasi: to'liq oy — "10.2026", chekkada kesilgan oy — "10–25.12.2026". */
export function columnLabel(key: MonthKey, clip?: Clip): string {
  if (!clip) return monthLabel(key);
  const s = monthStart(key), e = monthEnd(key);
  if (clip.from <= s && clip.to >= e) return monthLabel(key);
  const a = clip.from > s ? clip.from : s, end = clip.to < e ? clip.to : e;
  const b = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
  const pad = (d: Date) => String(d.getDate()).padStart(2, "0");
  return a.getTime() === b.getTime() ? `${pad(a)}.${monthLabel(key)}` : `${pad(a)}–${pad(b)}.${monthLabel(key)}`;
}

/** Drill paneli sarlavhasi: ustun oyi (`col`) yoki butun davr. */
export const periodLabel = (months: MonthKey[], col: number | null, clip?: Clip) =>
  clip ? (col !== null ? columnLabel(months[col]!, clip) : clipLabel(clip)) :
  col !== null ? monthLabel(months[col]!) : months.length > 1 ? `${monthLabel(months[0]!)} — ${monthLabel(months[months.length - 1]!)}` : monthLabel(months[0]!);
