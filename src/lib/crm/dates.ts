/**
 * CRM sanalari — `yyyy-mm-dd` matni ko'rinishida (Toshkent kuni). Bazadagi `@db.Date` ustunlari UTC yarim tunida saqlanadi.
 * Fayl brauzerda ham ishlatiladi (forma tezkor tugmalari) — server va brauzer bir xil hisoblasin.
 */

const TZ = "Asia/Tashkent";

/** Bugungi sana Toshkent bo'yicha: `2026-11-27` */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(now);
}

/** `yyyy-mm-dd` → bazaga yoziladigan Date (UTC yarim tun) */
export const isoToDb = (iso: string) => new Date(`${iso}T00:00:00Z`);
/** Bazadagi `@db.Date` → `yyyy-mm-dd` */
export const dbToIso = (d: Date) => d.toISOString().slice(0, 10);

export function addDaysIso(iso: string, n: number): string {
  const d = isoToDb(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return dbToIso(d);
}
export function addMonthsIso(iso: string, n: number): string {
  const d = isoToDb(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return dbToIso(d);
}

export const isSunday = (iso: string) => isoToDb(iso).getUTCDay() === 0;
/** Yakshanba bo'lsa — dushanba (CRM_SPEC 4.2) */
export const skipSunday = (iso: string) => (isSunday(iso) ? addDaysIso(iso, 1) : iso);

/** `2026-11-22` → `22.11` (yil joriy bo'lsa) yoki `22.11.2025` */
export function shortIso(iso: string, today = todayIso()): string {
  const [y, m, d] = iso.split("-");
  return y === today.slice(0, 4) ? `${d}.${m}` : `${d}.${m}.${y}`;
}
export function fullIso(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

/** Natijaning standart keyingi aloqa sanasi: +N kun, 30 kun — bir oy; yakshanba — dushanba */
export function defaultNext(days: number | null, today = todayIso()): string | null {
  if (days == null) return null;
  return skipSunday(days === 30 ? addMonthsIso(today, 1) : addDaysIso(today, days));
}

/** Hisobot davri (Voronka, Aloqalar): Bugun · Hafta (dushanbadan) · Oy (1-sanadan) · O'zim tanlayman (`dan`..`gacha`) */
export function period(sp: { davr?: string; dan?: string; gacha?: string }, today = todayIso()): { from: string; to: string; key: string } {
  if (sp.davr === "hafta") {
    const dow = (isoToDb(today).getUTCDay() + 6) % 7; // dushanba = 0
    return { from: addDaysIso(today, -dow), to: today, key: "hafta" };
  }
  if (sp.davr === "oy") return { from: `${today.slice(0, 8)}01`, to: today, key: "oy" };
  const ok = (v?: string) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? "");
  if (sp.davr === "tanlov" && ok(sp.dan) && ok(sp.gacha)) {
    const [a, b] = [sp.dan!, sp.gacha!].sort();
    return { from: a, to: b, key: "tanlov" };
  }
  return { from: today, to: today, key: "bugun" };
}

/** Toshkent vaqti (UTC+5, yozgi vaqt yo'q) — qo'ng'iroq vaqti: «28.11 14:05» (Intl'siz: server va brauzer bir xil) */
const p2 = (n: number) => String(n).padStart(2, "0");
const tz = (d: Date) => new Date(d.getTime() + 5 * 3_600_000);
export const tzDateTime = (d: Date) => { const t = tz(d); return `${p2(t.getUTCDate())}.${p2(t.getUTCMonth() + 1)} ${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}`; };
export const tzTime = (d: Date) => { const t = tz(d); return `${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}`; };
export const tzHour = (d: Date) => tz(d).getUTCHours();

/**
 * Vazifa vaqti slotlari (5 daqiqa, 08:00–20:00, Toshkent — kuniga 145 ta): bir slotda xodimning bitta ochiq vazifasi.
 * Tanlangan vaqt band bo'lsa vazifa rad etilmaydi — keyingi bo'sh slotga (kun to'lsa ertasiga) suriladi (`addTaskAction`).
 */
export const TASK_SLOT_MIN = 5;
export const TASK_SLOTS: string[] = Array.from({ length: ((20 - 8) * 60) / TASK_SLOT_MIN + 1 }, (_, i) => {
  const m = 8 * 60 + i * TASK_SLOT_MIN;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
});
/** Date → Toshkent vaqti bo'yicha slot boshi «HH:MM» (5 daqiqaga pastga yaxlitlab) */
export function slotOf(d: Date): string {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d).split(":").map(Number);
  const mm = Math.floor((m ?? 0) / TASK_SLOT_MIN) * TASK_SLOT_MIN;
  return `${String(h === 24 ? 0 : h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
/** Hozirgi Toshkent vaqti «HH:MM» */
export const nowHm = (now = new Date()) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
