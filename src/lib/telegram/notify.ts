import { db } from "@/lib/db";
import { botEnabled, sendMessage } from "./api";

/**
 * Xodimga Telegram bot orqali xabar yuborish.
 *
 * Nega bot: bepul va bir zumda yetib boradi. Bot ulanmagan bo'lsa oqim to'xtamaydi —
 * chaqiruvchi Telegram Gateway'ga o'tadi (`lib/password-reset.ts`, `lib/code-login.ts`).
 *
 * Kod hech qayerda jurnalga ochiq yozilmaydi: chatning o'zida qoladi.
 */
export type BotDelivery = { ok: true; chatId: string } | { ok: false; reason: "NO_BOT" | "NOT_LINKED" | "FAILED" };

/** Xodimning ulangan shaxsiy chati. Direktor uzib qo'ygan (bloklangan) chat hisobga olinmaydi. */
export async function linkedChatId(userId: string): Promise<string | null> {
  const acc = await db.telegramAccount.findFirst({
    where: { userId, isBlocked: false },
    orderBy: { linkedAt: "desc" },
    select: { chatId: true },
  });
  return acc?.chatId ?? null;
}

/**
 * Bot admini ruxsat bergan chat — hisobot, eslatma va bildirishnomalar faqat shunga ketadi (`access.ts`).
 * Kirish/parol kodlari esa `linkedChatId` bilan ruxsatsiz ham boradi.
 */
export async function allowedChatId(userId: string): Promise<string | null> {
  const acc = await db.telegramAccount.findFirst({
    where: { userId, isBlocked: false, allowedAt: { not: null } },
    orderBy: { linkedAt: "desc" },
    select: { chatId: true },
  });
  return acc?.chatId ?? null;
}

/** Xodimning boti ulanganmi — sahifada "kod botga keladi" deb yozish uchun. */
export const hasLinkedChat = async (userId: string) => Boolean(botEnabled() && (await linkedChatId(userId)));

async function send(userId: string, text: string, onlyAllowed = false): Promise<BotDelivery> {
  if (!botEnabled()) return { ok: false, reason: "NO_BOT" };
  const chatId = await (onlyAllowed ? allowedChatId : linkedChatId)(userId);
  if (!chatId) return { ok: false, reason: "NOT_LINKED" };
  try {
    await sendMessage(chatId, text);
    return { ok: true, chatId };
  } catch (e) {
    console.error("[telegram][notify]", e);
    return { ok: false, reason: "FAILED" };
  }
}

/** "Mening hisobim": login/parolni o'zgartirishni tasdiqlash kodi — xodimning o'z chatiga. */
export const sendAccountChangeCodeToBot = (userId: string, code: string) =>
  send(userId, [
    "*Insof ERP — login yoki parolni o'zgartirish*",
    "",
    `Kod: \`${code}\``,
    "",
    "Kod 5 daqiqa amal qiladi.",
    "Kodni hech kimga bermang. O'zgartirishni siz boshlamagan bo'lsangiz — parolingizni almashtiring va direktorga xabar bering.",
  ].join("\n"));

/** Parolni tiklash kodi — xodimning o'z chatiga. */
export const sendResetCodeToBot = (userId: string, code: string) =>
  send(userId, [
    "*Insof ERP — parolni tiklash*",
    "",
    `Kod: \`${code}\``,
    "",
    "Kod 5 daqiqa amal qiladi.",
    "Kodni hech kimga bermang — biz uni hech qachon so'ramaymiz. Parolni tiklashni siz boshlamagan bo'lsangiz, bu xabarga e'tibor bermang.",
  ].join("\n"));

/**
 * Telegram Markdown (eski) maxsus belgilari matndan qochiriladi — mijoz/brigada nomidagi `_ * ` [` xabarni rad ettirmasin
 * (Telegram «can't parse entities» bilan qaytaradi, eslatma umuman yetmaydi).
 */
export const escapeMd = (v: string) => v.replace(/([_*`\[])/g, "\\$1");

/**
 * Eslatma matni — bir nechta xodimning o'z chatiga (`lib/reminders.ts`: ertalabki ishlab chiqarish, ochiq zayavkalar).
 * Bot yoki chat ulanmagan (yoki bot admini ruxsat bermagan) xodim o'tkazib yuboriladi (ilova bildirishnomasi baribir boradi). Qaytaradi: yetkazilganlar soni.
 */
export async function sendTextToUsers(userIds: string[], text: string): Promise<number> {
  let n = 0;
  for (const id of [...new Set(userIds)]) if ((await send(id, text, true)).ok) n++;
  return n;
}
