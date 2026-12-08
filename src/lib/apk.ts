import path from "path";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";

/**
 * Android ilovasining o'rnatish fayli (APK).
 *
 * Git'ga qo'shilmaydi — 35 MB lik binar har versiyada repo hajmini oshirardi va
 * yangilash uchun qayta deploy talab qilardi. O'rniga fayl serverdagi `uploads/app/`
 * papkasida turadi: yangi versiyani nusxalab qo'yish kifoya, deploy shart emas.
 *
 * Yo'lni `APK_PATH` bilan boshqa joyga o'zgartirish mumkin.
 */
export const APK_PATH = process.env.APK_PATH || path.join(process.cwd(), "uploads", "app", "insof-eco.apk");

/**
 * Universal APK — 32-bit (armeabi-v7a) va 64-bit (arm64-v8a) telefonlarning hammasida o'rnatiladi.
 * `APK_PATH` dagi asosiy fayl faqat 64-bit (kichikroq): eski/arzon 32-bit telefonlar uni
 * «Приложение не установлено» bilan rad etadi. ECO `eas build -p android --profile apk-universal`.
 */
export const APK_UNIVERSAL_PATH =
  process.env.APK_UNIVERSAL_PATH || path.join(path.dirname(APK_PATH), "insof-eco-universal.apk");

/** Qaysi fayl so'raldi: `arm64` — telefon aniq 64-bit; boshqa hamma holat — universal. */
export type ApkAbi = "arm64" | "universal";

export type ApkInfo = { exists: true; size: number; updatedAt: Date; path: string } | { exists: false };

async function fileInfo(p: string): Promise<ApkInfo> {
  try {
    const s = await stat(p);
    if (!s.isFile()) return { exists: false };
    return { exists: true, size: s.size, updatedAt: s.mtime, path: p };
  } catch {
    return { exists: false };
  }
}

/**
 * Berilgan telefon turi uchun fayl. Mos fayl bo'lmasa ikkinchisi beriladi: universal yo'q bo'lsa
 * 64-bit (eski holat), 64-bit yo'q bo'lsa universal (u 64-bitda ham ishlaydi).
 */
async function pick(abi: ApkAbi): Promise<ApkInfo> {
  const order = abi === "arm64" ? [APK_PATH, APK_UNIVERSAL_PATH] : [APK_UNIVERSAL_PATH, APK_PATH];
  for (const p of order) {
    const info = await fileInfo(p);
    if (info.exists) return info;
  }
  return { exists: false };
}

/** Fayl bormi va hajmi — tugmani ko'rsatish uchun (eng katta = universal hajmi ko'rsatiladi). */
export function apkInfo(): Promise<ApkInfo> {
  return pick("universal");
}

/** `?abi=arm64` → 64-bit fayl; boshqa har qanday qiymat yoki yo'q — universal. */
export function apkAbiFromUrl(url: string): ApkAbi {
  return new URL(url).searchParams.get("abi") === "arm64" ? "arm64" : "universal";
}

/** Insof ECO'ning App Store sahifasi (ASC app id 6819408076, O'zbekiston do'koni). */
export const IOS_APP_STORE_URL = "https://apps.apple.com/uz/app/insof-eco/id6819408076";

/**
 * iPhone ilovasi havolasi — doim App Store sahifasi.
 *
 * iOS ilovani fayldan o'rnatmaydi (APK kabi serverga qo'yib bo'lmaydi). Ilova App Store'ga chiqqan, shuning uchun
 * TestFlight havolasi endi ishlatilmaydi: serverda eski `IOS_APP_URL` (testflight…) qolgan bo'lsa ham e'tiborsiz qoladi.
 * `IOS_APP_URL` faqat boshqa App Store manzili (`https://apps.apple.com/…`) bilan almashtirish uchun.
 */
export function iosAppUrl(): string {
  const raw = process.env.IOS_APP_URL?.trim();
  if (!raw) return IOS_APP_STORE_URL;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname === "apps.apple.com" ? u.toString() : IOS_APP_STORE_URL;
  } catch {
    return IOS_APP_STORE_URL;
  }
}

/**
 * APK faylini yuklab olish javobi — `/api/app/android` (xodim) va `/api/public/app/android` (sayt) uchun umumiy.
 * Fayl oqim bilan uzatiladi: 35 MB ni xotiraga to'liq yuklash serverni band qilardi.
 */
export async function apkResponse(abi: ApkAbi = "universal"): Promise<Response> {
  const info = await pick(abi);
  if (!info.exists) {
    return Response.json({ error: "Ilova fayli serverga hali yuklanmagan" }, { status: 404 });
  }
  const name = `insof-eco-${info.updatedAt.toISOString().slice(0, 10)}.apk`;
  const stream = Readable.toWeb(createReadStream(info.path)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(info.size),
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

/** 36700160 → "35 MB" */
export const apkSize = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
