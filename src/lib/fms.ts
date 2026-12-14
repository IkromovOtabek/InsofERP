/**
 * FMS GPS integratsiyasi (gps2.fms.uz — GPS-Server platformasi): mashinalarga o'rnatilgan trekerlar.
 *
 * Ulanish: logistika xodimlarga taklif havolasini yuboradi (`/fms/<kalit>`), xodim o'z FMS kabinetining
 * API kalitini kiritadi. Kalit FMS'da tekshiriladi (qurilmalar ro'yxati keladi) va shifrlangan holda saqlanadi.
 * FMS paroli so'ralmaydi va saqlanmaydi.
 *
 * Joylashuv: kimdir xaritani ochib turgan paytda `syncFmsIfStale()` har 30 soniyada FMS'dan oladi
 * (fon jarayoni yo'q — hech kim qaramasa FMS'ga so'rov ketmaydi).
 *
 * API (GPS-Server «User API»): `/api/api.php?api=user&ver=1.0&key=<kalit>&cmd=<buyruq>`
 *  - USER_GET_OBJECTS           — qurilmalar: imei, name, plate_number, lat, lng, speed, angle, dt_tracker…
 *  - OBJECT_GET_LOCATIONS,*     — { <imei>: { name, lat, lng, speed, angle, dt_tracker, loc_valid } }
 * Noto'g'ri kalitda javob — «ERROR: wrong API key» (matn).
 */
import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { makeVault } from "@/lib/smm/vault";

const vault = makeVault("insof-fms", "fms-api-key-vault-v1");

/** FMS manzili — sukut gps2.fms.uz; sinov uchun `FMS_API_URL` (lokal stub). */
export const fmsBase = () => (process.env.FMS_API_URL?.trim().replace(/\/+$/, "") || "https://gps2.fms.uz");

export type FmsObject = { imei: string; name: string; plate: string | null; lat: number | null; lng: number | null; speedKmh: number | null; angle: number | null; fixAt: Date | null };

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

/**
 * «2026-12-14 09:30:00» → Date. GPS-Server API vaqtni UTC da beradi; agar natija hozirdan 10 daqiqadan ko'p
 * kelajakda bo'lsa — server Toshkent vaqtida bergan deb 5 soat ayiriladi.
 */
export function parseFmsTime(v: unknown, now = Date.now()): Date | null {
  const s = str(v);
  if (!s || s.startsWith("0000")) return null;
  const d = new Date(s.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return null;
  return d.getTime() - now > 10 * 60_000 ? new Date(d.getTime() - 5 * 3600_000) : d;
}

/** Koordinata haqiqiymi: 0,0 (treker hali nuqta topmagan) va chegaradan tashqari — yo'q. */
const coord = (lat: number | null, lng: number | null) =>
  lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

function toObject(imei: string, o: Record<string, unknown>): FmsObject {
  const lat = num(o.lat), lng = num(o.lng);
  const ok = coord(lat, lng);
  const speed = num(o.speed);
  const angle = num(o.angle);
  return {
    imei,
    name: str(o.name) ?? imei,
    plate: str(o.plate_number) ?? str(o.plate) ?? null,
    lat: ok ? lat : null,
    lng: ok ? lng : null,
    speedKmh: speed != null ? Math.max(0, Math.round(speed)) : null,
    angle: angle != null ? Math.round(angle) : null,
    fixAt: parseFmsTime(o.dt_tracker),
  };
}

export class FmsError extends Error {}

async function call(key: string, cmd: string): Promise<unknown> {
  const url = `${fmsBase()}/api/api.php?api=user&ver=1.0&key=${encodeURIComponent(key)}&cmd=${encodeURIComponent(cmd).replace(/%2C/g, ",").replace(/%2A/g, "*")}`;
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new FmsError("FMS serveriga ulanib bo'lmadi — keyinroq urinib ko'ring");
  }
  const text = await res.text();
  if (/wrong api key/i.test(text)) throw new FmsError("API kalit noto'g'ri yoki FMS'da API yoqilmagan");
  if (/^\s*ERROR/i.test(text)) throw new FmsError(`FMS xatosi: ${text.trim().slice(0, 120)}`);
  if (!res.ok) throw new FmsError(`FMS javobi: ${res.status}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new FmsError("FMS javobini o'qib bo'lmadi");
  }
}

/** Kalitdagi barcha qurilmalar va oxirgi joylashuvi (ikki buyruq birlashtiriladi; joylashuv yangisi ustun). */
export async function fetchFmsObjects(key: string): Promise<FmsObject[]> {
  const list = await call(key, "USER_GET_OBJECTS");
  const out = new Map<string, FmsObject>();
  if (Array.isArray(list)) {
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const o = raw as Record<string, unknown>;
      const imei = str(o.imei);
      if (imei) out.set(imei, toObject(imei, o));
    }
  }
  const locs = await call(key, "OBJECT_GET_LOCATIONS,*").catch(() => null);
  if (locs && typeof locs === "object" && !Array.isArray(locs)) {
    for (const [imei, raw] of Object.entries(locs as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const loc = toObject(imei, raw as Record<string, unknown>);
      const prev = out.get(imei);
      if (!prev) { out.set(imei, loc); continue; }
      if (loc.lat != null && (!prev.fixAt || (loc.fixAt && loc.fixAt >= prev.fixAt))) {
        out.set(imei, { ...prev, lat: loc.lat, lng: loc.lng, speedKmh: loc.speedKmh, angle: loc.angle, fixAt: loc.fixAt });
      }
    }
  }
  return [...out.values()];
}

/** Davlat raqamini solishtirish uchun: «01 A 123 BC» va «01a123bc» bir xil. */
export const plateKey = (p: string | null | undefined) => (p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export const keyHash = (key: string) => createHash("sha256").update(key.trim()).digest("hex");

/** Qurilmalarni saqlash. Avtomatik bog'lash: qurilma raqami (yoki nomidagi raqam) transport raqamiga teng bo'lsa. */
async function saveObjects(accountId: string, objs: FmsObject[]) {
  const vehicles = await db.vehicle.findMany({ where: { hiddenAt: null }, select: { id: true, plate: true } });
  const byPlate = new Map(vehicles.map((v) => [plateKey(v.plate), v.id]));
  const match = (o: FmsObject) => byPlate.get(plateKey(o.plate)) ?? byPlate.get(plateKey(o.name)) ?? null;
  for (const o of objs) {
    const prev = await db.fmsDevice.findUnique({ where: { imei: o.imei }, select: { manualLink: true, vehicleId: true } });
    const data = { accountId, name: o.name, plate: o.plate, lat: o.lat, lng: o.lng, speedKmh: o.speedKmh, angle: o.angle, fixAt: o.fixAt };
    if (!prev) await db.fmsDevice.create({ data: { imei: o.imei, ...data, vehicleId: match(o) } });
    else await db.fmsDevice.update({ where: { imei: o.imei }, data: { ...data, ...(prev.manualLink || prev.vehicleId ? {} : { vehicleId: match(o) }) } });
  }
}

/**
 * Xodim havola orqali ulaydi. Kalit FMS'da tekshiriladi; shu kalit avval ulangan bo'lsa — yozuv yangilanadi
 * (qayta faollashadi). Qaytadi: qurilmalar soni.
 */
export async function connectFmsAccount(input: { personName: string; phone: string | null; apiKey: string }): Promise<{ devices: FmsObject[] }> {
  const key = input.apiKey.trim();
  const objs = await fetchFmsObjects(key);
  if (objs.length === 0) throw new FmsError("Bu kalitda birorta GPS qurilma yo'q — FMS kabinetingizni tekshiring");
  const hash = keyHash(key);
  const acc = await db.fmsAccount.upsert({
    where: { keyHash: hash },
    create: { personName: input.personName, phone: input.phone, apiKeyEnc: vault.seal(key), keyHash: hash, lastSyncAt: new Date() },
    update: { personName: input.personName, phone: input.phone, apiKeyEnc: vault.seal(key), active: true, disabledAt: null, lastError: null, lastSyncAt: new Date() },
  });
  await saveObjects(acc.id, objs);
  return { devices: objs };
}

/** Bitta hisobni sinxronlash; xato hisobga yoziladi (sahifada ko'rinadi). */
export async function syncFmsAccount(id: string): Promise<void> {
  const acc = await db.fmsAccount.findUnique({ where: { id } });
  const key = acc?.active ? vault.unseal(acc.apiKeyEnc) : null;
  if (!acc || !key) return;
  try {
    const objs = await fetchFmsObjects(key);
    await saveObjects(acc.id, objs);
    await db.fmsAccount.update({ where: { id }, data: { lastSyncAt: new Date(), lastError: null } });
  } catch (e) {
    await db.fmsAccount.update({ where: { id }, data: { lastSyncAt: new Date(), lastError: e instanceof Error ? e.message.slice(0, 300) : "Noma'lum xato" } });
  }
}

const STALE_MS = 30_000;
let running: Promise<void> | null = null;

/** Faol hisoblardan oxirgi sinxroni 30 s dan eskilarini yangilash (bir vaqtda bitta). */
export function syncFmsIfStale(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const accs = await db.fmsAccount.findMany({
      where: { active: true, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: new Date(Date.now() - STALE_MS) } }] },
      select: { id: true },
    });
    await Promise.all(accs.map((a) => syncFmsAccount(a.id)));
  })().finally(() => { running = null; });
  return running;
}

/** Taklif havolasi kaliti — yo'q bo'lsa yaratiladi. `renew` — yangisi (eski havola ishlamay qoladi). */
export async function fmsInviteToken(renew = false): Promise<string> {
  const s = await db.companySettings.findUnique({ where: { id: "main" }, select: { fmsInviteToken: true } });
  if (s?.fmsInviteToken && !renew) return s.fmsInviteToken;
  const token = randomBytes(18).toString("base64url");
  await db.companySettings.upsert({ where: { id: "main" }, create: { id: "main", fmsInviteToken: token }, update: { fmsInviteToken: token } });
  return token;
}

/** Havoladagi kalit to'g'rimi (vaqt bo'yicha teng solishtirish shart emas — 144 bit tasodifiy). */
export async function fmsInviteValid(token: string | null | undefined): Promise<boolean> {
  if (!token || token.length < 16) return false;
  const s = await db.companySettings.findUnique({ where: { id: "main" }, select: { fmsInviteToken: true } });
  return !!s?.fmsInviteToken && s.fmsInviteToken === token;
}

export type FmsLivePoint = { imei: string; name: string; plate: string | null; vehiclePlate: string | null; lat: number; lng: number; speedKmh: number | null; fixAt: string | null; owner: string };

/** Xarita uchun: koordinatasi bor faol qurilmalar. */
export async function fmsLivePoints(): Promise<FmsLivePoint[]> {
  await syncFmsIfStale().catch((e) => console.error("[fms]", e));
  const rows = await db.fmsDevice.findMany({
    where: { account: { active: true }, lat: { not: null }, lng: { not: null } },
    select: { imei: true, name: true, plate: true, lat: true, lng: true, speedKmh: true, fixAt: true, vehicle: { select: { plate: true } }, account: { select: { personName: true } } },
    orderBy: { name: "asc" },
  });
  return rows.map((r) => ({
    imei: r.imei, name: r.name, plate: r.plate, vehiclePlate: r.vehicle?.plate ?? null, lat: r.lat!, lng: r.lng!,
    speedKmh: r.speedKmh, fixAt: r.fixAt?.toISOString() ?? null, owner: r.account.personName,
  }));
}
