import { importPKCS8, SignJWT } from "jose";
import { db } from "@/lib/db";
import { dateRu, dateTime } from "@/lib/format";
import { makeVault } from "@/lib/smm/vault";
import { externalAllowed } from "@/lib/test-mode";
import { isOverdue, monthRange, repairStats, tashkentIso, type Stat } from "./core";
import { REPAIR_STATUS } from "./labels";

/*
 * Google jadval — ERP bazasining nusxasi (bir tomonlama): «Vazifalar» va «Dashboard» varaqlari.
 * Har o'zgarishdan keyin varaq to'liq qayta yoziladi: aloqa uzilsa hech narsa yo'qolmaydi, keyingi urinish hammasini tenglaydi.
 * Kirish — Google xizmat hisobi; jadval egasi shu hisob manziliga «Muharrir» huquqini beradi.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://sheets.googleapis.com/v4/spreadsheets";
const TASKS = "Vazifalar", DASH = "Dashboard";
const RETRY = 10 * 60_000;
const vault = makeVault("insof-remont", "remont-sheets-v1");
export const sealSheetKey = vault.seal;

/** Xizmat hisobining yuklab olingan JSON fayli → manzil va kalit. */
export function parseServiceAccount(json: string): { email: string; key: string } | null {
  try {
    const j = JSON.parse(json) as { type?: string; client_email?: string; private_key?: string };
    if (j.type !== "service_account" || !j.client_email?.endsWith(".gserviceaccount.com") || !j.private_key?.includes("BEGIN PRIVATE KEY")) return null;
    return { email: j.client_email, key: j.private_key };
  } catch { return null; }
}
/** Jadval havolasi yoki ID → ID */
export const parseSheetId = (raw: string) => raw.match(/\/spreadsheets\/d\/([\w-]{20,})/)?.[1] ?? (/^[\w-]{20,}$/.test(raw.trim()) ? raw.trim() : null);

let cached: { email: string; token: string; until: number } | null = null;
async function accessToken(email: string, key: string): Promise<string> {
  if (cached?.email === email && cached.until > Date.now()) return cached.token;
  const jwt = await new SignJWT({ scope: "https://www.googleapis.com/auth/spreadsheets" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(email).setAudience(TOKEN_URL).setIssuedAt().setExpirationTime("1h")
    .sign(await importPKCS8(key, "RS256"));
  const res = await fetch(TOKEN_URL, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!res.ok || !j.access_token) throw new Error("Google kaliti qabul qilinmadi — xizmat hisobi faylini qayta yuklang");
  cached = { email, token: j.access_token, until: Date.now() + ((j.expires_in ?? 3600) - 120) * 1000 };
  return j.access_token;
}

async function api<T>(token: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, cache: "no-store", signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return (await res.json()) as T;
  if (res.status === 403) throw new Error("Jadvalga ruxsat yo'q — uni xizmat hisobi manziliga «Muharrir» qilib oching va Google Sheets API yoqilganini tekshiring");
  if (res.status === 404) throw new Error("Jadval topilmadi — havolani tekshiring");
  throw new Error(`Google Sheets javobi: ${res.status}`);
}

type Cell = string | number;

async function taskRows(today: string): Promise<Cell[][]> {
  const tasks = await db.repairTask.findMany({
    orderBy: { no: "asc" },
    include: { assignee: { select: { fullName: true } }, decidedBy: { select: { fullName: true } }, reports: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return [
    ["Vazifa ID raqami", "Sana", "Uskuna", "Vazifa nomi", "Mas'ul xodim", "Bajarilish holati", "Foto va video hisobot", "Xodim izohi", "Tasdiqlovchi (eski)", "Yakunlangan vaqt", "Yo'nalish"],
    ...tasks.map((t): Cell[] => {
      const r = t.reports[0];
      return [
        t.no, dateRu(t.date), t.equipment, t.title, t.assignee.fullName,
        isOverdue(t, today) ? `${REPAIR_STATUS[t.status].label} (muddati o'tgan)` : REPAIR_STATUS[t.status].label,
        r?.photos.map((p) => `${base}/remont/surat/${p}`).join("\n") ?? "", r?.note ?? "",
        t.decidedBy?.fullName ?? "", t.decidedAt ? dateTime(t.decidedAt) : "", t.line ?? "",
      ];
    }),
  ];
}

async function dashRows(now: Date, today: string): Promise<Cell[][]> {
  const { from, to } = monthRange(today.slice(0, 7));
  const day = new Date(`${today}T00:00:00.000Z`);
  const [d, m] = await Promise.all([repairStats(day, day, now), repairStats(from, to, now)]);
  const head = ["Jami", "Bajarildi", "Bajarilmadi", "Jarayonda", "Hisobot yuborilgan", "Hisobot yo'q", "Muddati o'tgan", "Bajarilish, %", "Shundan qo'shimcha"];
  const line = (s: Stat): Cell[] => [s.total, s.done, s.failed, s.progress, s.review, s.planned, s.overdue, s.pct ?? "", s.extra];
  return [
    ["Remont nazorati", `Yangilangan: ${dateTime(now)}`], [],
    ["Davr", ...head], [`Bugun, ${dateRu(day)}`, ...line(d.all)], [`Oy, ${today.slice(5, 7)}.${today.slice(0, 4)}`, ...line(m.all)], [],
    ["Xodim (shu oy)", ...head], ...m.byEmployee.map((s) => [s.name, ...line(s)]), [],
    ["Yo'nalish (shu oy)", ...head], ...m.byLine.map((s) => [s.name, ...line(s)]),
  ];
}

async function push(now: Date, s: { sheetId: string; sheetEmail: string; sheetKey: string }) {
  const key = vault.unseal(s.sheetKey);
  if (!key) throw new Error("Saqlangan Google kaliti o'qilmadi — xizmat hisobi faylini qayta yuklang");
  const token = await accessToken(s.sheetEmail, key);
  const today = tashkentIso(now);
  const meta = await api<{ sheets?: { properties: { title: string } }[] }>(token, `${s.sheetId}?fields=sheets.properties.title`);
  const have = new Set(meta.sheets?.map((x) => x.properties.title));
  const add = [TASKS, DASH].filter((t) => !have.has(t));
  if (add.length) await api(token, `${s.sheetId}:batchUpdate`, { requests: add.map((title) => ({ addSheet: { properties: { title } } })) });
  const [tasks, dash] = await Promise.all([taskRows(today), dashRows(now, today)]);
  // RAW: xodim yozgan matn «=» bilan boshlansa ham formula bo'lib ishlamaydi. Bo'sh kataklar eski qiymatni o'chiradi
  const pad = (rows: Cell[][], w: number) => rows.map((r) => [...r, ...Array<Cell>(Math.max(0, w - r.length)).fill("")]);
  await api(token, `${s.sheetId}/values:batchUpdate`, { valueInputOption: "RAW", data: [{ range: `${TASKS}!A1`, values: pad(tasks, 11) }, { range: `${DASH}!A1`, values: pad(dash, 9) }] });
  await api(token, `${s.sheetId}/values:batchClear`, { ranges: [`${TASKS}!A${tasks.length + 1}:K`, `${DASH}!A${dash.length + 1}:I`] });
}

let nextTry = 0;
/** O'zgarish bo'lsa (yoki yangi kun boshlansa) jadvalni yangilaydi. `force` — sozlamadagi tugma. Xato matni sozlamada ko'rinadi. */
export async function syncSheet(now = new Date(), force = false): Promise<{ ok: boolean; error?: string }> {
  const s = await db.repairSettings.findUnique({ where: { id: "main" } });
  if (!s?.sheetId || !s.sheetEmail || !s.sheetKey) return { ok: false, error: "Google jadval ulanmagan" };
  if (!externalAllowed(API)) return { ok: false, error: "Test rejimida Google'ga so'rov yuborilmaydi" };
  if (!force) {
    if (Date.now() < nextTry) return { ok: false };
    const last = await db.repairTask.aggregate({ _max: { updatedAt: true } });
    const fresh = s.sheetSyncedAt && tashkentIso(s.sheetSyncedAt) === tashkentIso(now) && (!last._max.updatedAt || last._max.updatedAt < s.sheetSyncedAt);
    if (fresh) return { ok: true };
  }
  const started = new Date();
  try {
    await push(now, { sheetId: s.sheetId, sheetEmail: s.sheetEmail, sheetKey: s.sheetKey });
    await db.repairSettings.update({ where: { id: "main" }, data: { sheetSyncedAt: started, sheetError: null } });
    nextTry = 0;
    return { ok: true };
  } catch (e) {
    const error = e instanceof Error && !(e instanceof TypeError) && e.name !== "TimeoutError" ? e.message : "Google'ga ulanib bo'lmadi — keyinroq o'zi qayta urinadi";
    console.error("[remont] jadval", e instanceof Error ? e.message : e);
    nextTry = Date.now() + RETRY;
    await db.repairSettings.update({ where: { id: "main" }, data: { sheetError: error } });
    return { ok: false, error };
  }
}
