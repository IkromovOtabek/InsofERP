import type { PLATFORM_MODULES } from "../platform-modules";

/**
 * Insof ERP/ECO tariflari (2026-12-19 da tasdiqlangan). Narxlar so'mda, QQSsiz.
 * Fayl brauzerda ham import qilinadi (panel formalari) — baza yoki server kodiga bog'lanmaydi.
 *
 * Tarif tanlanganda panel korxonaga standartlarni qo'yadi: oylik narx (`Tenant.monthlyFee`), foydalanuvchi
 * chegarasi (`userLimit`) va o'chiq modullar (`modulesOff`). Keyin IT ularni korxona sahifasida qo'lda o'zgartira oladi.
 * Mikser soni hozircha faqat shartnoma sharti — tizim uni cheklamaydi.
 * `standard` va `pro` — eski belgilar: mavjud korxonalarda qoladi, standartlari yo'q (hech narsa o'zgartirilmaydi).
 */
type ModuleKey = (typeof PLATFORM_MODULES)[number];

export type PlanDef = {
  key: string; label: string; summary: string;
  /** Oylik narx; null — pullik emas (sinov) */
  monthly: number | null;
  /** Yillik to'lov (2 oy bepul) */
  yearly: number | null;
  /** Bir martalik joriy etish */
  setup: number | null;
  userLimit: number | null;
  mixers: number | null;
  modulesOff: readonly ModuleKey[];
};

const START_OFF: readonly ModuleKey[] = ["leads", "amocrm", "marketing", "arenda", "agent", "bi-tahlil", "kirim-qqs", "moliya", "payroll", "mexanik", "taminot"];
const BIZNES_OFF: readonly ModuleKey[] = ["leads", "amocrm", "marketing", "arenda", "agent"];

export const PLANS: readonly PlanDef[] = [
  { key: "start", label: "Start", summary: "Kichik zavod: asosiy ish, tijorat taklifi, vazifalar", monthly: 2_900_000, yearly: 29_000_000, setup: 5_000_000, userLimit: 15, mixers: 5, modulesOff: START_OFF },
  { key: "biznes", label: "Biznes", summary: "Start + moliya, ish haqi, BI tahlil, mexanik, ta'minot, kirim QQS", monthly: 5_900_000, yearly: 59_000_000, setup: 12_000_000, userLimit: 40, mixers: 15, modulesOff: BIZNES_OFF },
  { key: "korporativ", label: "Korporativ", summary: "Hammasi: Insof AI, CRM, marketing, arenda, agentlar, shaxsiy menejer", monthly: 11_900_000, yearly: 119_000_000, setup: 25_000_000, userLimit: null, mixers: null, modulesOff: [] },
  { key: "trial", label: "Sinov (14 kun)", summary: "Biznes tarifi imkoniyatlari, to'lovsiz", monthly: null, yearly: null, setup: null, userLimit: 40, mixers: 15, modulesOff: BIZNES_OFF },
];

export const DEFAULT_PLAN = "biznes";

const LEGACY_LABEL: Record<string, string> = { standard: "Standart (eski)", pro: "Pro (eski)" };

export const planDef = (key: string | null | undefined): PlanDef | null => PLANS.find((p) => p.key === key) ?? null;

export const PLAN_LABEL: Record<string, string> = { ...Object.fromEntries(PLANS.map((p) => [p.key, p.label])), ...LEGACY_LABEL };

/**
 * Tarif standartlari korxona qatoriga (Prisma create/update data): oylik narx, foydalanuvchi chegarasi, o'chiq modullar.
 * Eski belgida (standard/pro) — bo'sh obyekt: hech narsa o'zgarmaydi.
 */
export function planTenantData(key: string): { monthlyFee: number | null; userLimit: number | null; modulesOff: string[] } | Record<string, never> {
  const p = planDef(key);
  return p ? { monthlyFee: p.monthly, userLimit: p.userLimit, modulesOff: [...p.modulesOff] } : {};
}

/** Tanlov ro'yxati: joriy tariflar; korxonada eski belgi turgan bo'lsa — u ham (tanlovdan yo'qolmasin). */
export function planOptions(current?: string | null): [string, string][] {
  const list: [string, string][] = PLANS.map((p) => [p.key, p.label]);
  if (current && !planDef(current)) list.push([current, PLAN_LABEL[current] ?? current]);
  return list;
}
