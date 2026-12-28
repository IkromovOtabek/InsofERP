/**
 * Kamera vaqti — doim Toshkent (UTC+5, yozgi vaqt yo'q): brauzer boshqa mintaqada bo'lsa ham arxiv soati zavod soati bilan
 * bir xil chiqsin. `lib/format.ts` ko'rinishlari (kun/oy/yil) saqlanadi, Intl ishlatilmaydi — server va brauzer bir xil.
 */
const OFFSET = 5 * 3_600_000;
export const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const parts = (ms: number) => new Date(ms + OFFSET);

/** «14:05:09» */
export const clock = (ms: number) => { const d = parts(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
export const hhmm = (ms: number) => clock(ms).slice(0, 5);
/** «28/12/2026» */
export const day = (ms: number) => { const d = parts(ms); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`; };
export const dayTime = (ms: number) => `${day(ms)} ${hhmm(ms)}`;
/** «2026-12-28» — sana maydoni uchun */
export const isoDay = (ms: number) => parts(ms).toISOString().slice(0, 10);
/** Shu payt tushgan kunning Toshkent bo'yicha boshi (ms) */
export const dayStart = (ms: number) => Math.floor((ms + OFFSET) / DAY) * DAY - OFFSET;
/** «2026-12-28» → kun boshi (ms); noto'g'ri bo'lsa null */
export const parseDay = (v: string) => { const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN; return Number.isFinite(t) ? t - OFFSET : null; };

/** Davomiylik: «45 s», «12 daq», «3 soat 5 daq», «2 kun 4 soat» */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} daq`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} soat ${m % 60} daq` : `${h} soat`;
  return h % 24 ? `${Math.floor(h / 24)} kun ${h % 24} soat` : `${Math.floor(h / 24)} kun`;
}
