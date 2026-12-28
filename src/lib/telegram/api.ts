/**
 * Telegram Bot API — yupqa klient (kutubxonasiz, faqat fetch).
 * Token: TELEGRAM_BOT_TOKEN (@BotFather dan olinadi). Boshqa bot (`lib/remont/tg.ts`) o'z tokenini oxirgi `token` bilan beradi.
 */

import { externalAllowed } from "@/lib/test-mode";

const API = "https://api.telegram.org";

export const botToken = () => process.env.TELEGRAM_BOT_TOKEN ?? "";
export const botEnabled = () => Boolean(botToken());

export class TelegramError extends Error {
  constructor(public method: string, public code: number, message: string) {
    super(`${method}: ${code} ${message}`);
  }
}

/**
 * Test rejimida (INSOF_ENV=test) Telegram'ga hech qanday so'rov ketmaydi — token bo'lsa ham.
 * Chaqiruv jurnalga yoziladi va bo'sh natija qaytadi: webhook/bot oqimini real API'siz sinash mumkin.
 */
function testStub<T>(method: string, body: unknown): T {
  const b = (body ?? {}) as { chat_id?: unknown; text?: unknown };
  console.log(`[telegram · test] ${method} yuborilmadi${b.chat_id !== undefined ? ` chat=${String(b.chat_id)}` : ""}${typeof b.text === "string" ? `: ${b.text.slice(0, 80).replace(/\n/g, " ")}` : ""}`);
  if (method === "getUpdates") return [] as T;
  if (method === "sendMessage") return { message_id: 0, date: Math.floor(Date.now() / 1000), chat: { id: Number(b.chat_id) || 0, type: "private" } } as T;
  return {} as T;
}

async function call<T>(method: string, body?: unknown, token = botToken()): Promise<T> {
  if (!externalAllowed(API)) return testStub<T>(method, body);
  if (!token) throw new Error("Telegram bot tokeni yo'q");
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    cache: "no-store",
    // Telegram osilib qolsa so'rov (masalan saytdagi ariza) ham osilmasin. getUpdates uzun so'rov — o'z kutish vaqti + zaxira
    signal: AbortSignal.timeout(method === "getUpdates" ? 90_000 : 15_000),
  });
  const json = (await res.json()) as { ok: boolean; result?: T; error_code?: number; description?: string };
  if (!json.ok) throw new TelegramError(method, json.error_code ?? res.status, json.description ?? "noma'lum xato");
  return json.result as T;
}

/* ───────────── Update turlari (faqat kerakli maydonlar) ───────────── */

export type TgChat = { id: number; type: string; title?: string };
export type TgUser = { id: number; is_bot: boolean; first_name?: string; last_name?: string; username?: string };
export type TgVoice = { file_id: string; duration: number; mime_type?: string; file_size?: number };
/** Foydalanuvchi "Telefon raqamimni yuborish" tugmasini bosganda keladi. */
export type TgContact = { phone_number: string; user_id?: number; first_name?: string };
export type TgAudio = TgVoice & { file_name?: string };
export type TgMessage = {
  message_id: number;
  date: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  voice?: TgVoice;
  audio?: TgAudio;
  video_note?: TgVoice;
  contact?: TgContact;
  /** Bir suratning bir necha o'lchami — oxirgisi eng kattasi */
  photo?: { file_id: string }[];
  video?: { file_id: string; file_size?: number };
  /** Fayl qilib yuborilgan surat, video yoki hujjat */
  document?: { file_id: string };
  media_group_id?: string;
  reply_to_message?: TgMessage;
  /** Guruh superguruhga aylanganda yangi chat id */
  migrate_to_chat_id?: number;
};
/** Xabar ostidagi tugma bosilganda (`InlineButton.data`) */
export type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };
export type TgUpdate = { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: TgCallback };
/** Xabar ostidagi tugmalar: qatorlar × tugmalar; `data` — 64 baytgacha */
export type InlineButton = { text: string; data: string };

/* ───────────── Amallar ───────────── */

/** Telegram xabari 4096 belgidan uzun bo'la olmaydi — bo'laklab yuboramiz. */
function chunks(text: string, size = 3800): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n", size);
    const i = cut > size * 0.5 ? cut : size;
    out.push(rest.slice(0, i));
    rest = rest.slice(i).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Chat ostidagi tugmalar. `contact` — Telegram o'zi tasdiqlagan raqamni yuborish tugmasi
 * (hisobni ulash uchun), `remove` — ulangandan keyin tugmani olib tashlash,
 * `reply` — guruhda matnda tilga olingan odamga javob yozish maydonini ochish.
 */
const replyMarkup = (k: "contact" | "remove" | "reply" | undefined) =>
  k === "contact"
    ? { keyboard: [[{ text: "Telefon raqamimni yuborish", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }
    : k === "remove"
      ? { remove_keyboard: true }
      : k === "reply"
        ? { force_reply: true, selective: true }
        : undefined;

export async function sendMessage(chatId: number | string, text: string, opts?: { markdown?: boolean; replyTo?: number; keyboard?: "contact" | "remove" | "reply"; inline?: InlineButton[][] }, token?: string) {
  let last: TgMessage | undefined;
  const parts = chunks(text);
  for (const [i, part] of parts.entries()) {
    // Tugmalar faqat oxirgi bo'lakka — bo'lingan xabarda klaviatura takrorlanmasin
    const markup = i === parts.length - 1 ? (opts?.inline ? inlineMarkup(opts.inline) : replyMarkup(opts?.keyboard)) : undefined;
    last = await call<TgMessage>("sendMessage", {
      chat_id: chatId,
      text: part,
      parse_mode: opts?.markdown === false ? undefined : "Markdown",
      link_preview_options: { is_disabled: true },
      reply_to_message_id: opts?.replyTo,
      reply_markup: markup,
    }, token).catch((e) => {
      // Markdown buzilgan bo'lsa — oddiy matn bilan qayta urinamiz
      if (e instanceof TelegramError && e.code === 400) {
        return call<TgMessage>("sendMessage", { chat_id: chatId, text: part, link_preview_options: { is_disabled: true }, reply_markup: markup }, token);
      }
      throw e;
    });
  }
  return last;
}

const inlineMarkup = (rows: InlineButton[][]) => ({ inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) });

/** Mavjud xabar matni va tugmalarini almashtirish (menyuda bo'limdan bo'limga o'tish) */
export async function editMessage(chatId: number | string, messageId: number, text: string, inline?: InlineButton[][], token?: string) {
  const body = { chat_id: chatId, message_id: messageId, text, parse_mode: "Markdown", link_preview_options: { is_disabled: true }, reply_markup: inline ? inlineMarkup(inline) : undefined };
  await call("editMessageText", body, token).catch((e) => {
    // «message is not modified» — o'sha tugma qayta bosilgan, xato emas
    if (e instanceof TelegramError && /not modified/i.test(e.message)) return;
    throw e;
  });
}

/** Tugma bosilganini tasdiqlash (aks holda Telegram'da soat belgisi aylanib turadi) */
export async function answerCallback(id: string, text?: string, opts?: { alert?: boolean; url?: string }, token?: string) {
  try { await call("answerCallbackQuery", { callback_query_id: id, text, show_alert: opts?.alert, url: opts?.url }, token); } catch { /* muhim emas */ }
}

/** Botga kelgan suratlarni `file_id` bo'yicha boshqa chatga yuborish (qayta yuklamasdan). 10 tagacha. */
/** `video_note` — dumaloq video: Telegram uni albomga ham, oddiy video qilib ham jo'natmaydi. */
export type SentMedia = { type: "photo" | "video" | "video_note"; id: string };
export async function sendMedia(chatId: number | string, all: SentMedia[], caption?: string, token?: string) {
  for (const f of all) if (f.type === "video_note") await call("sendVideoNote", { chat_id: chatId, video_note: f.id }, token);
  const files = all.filter((f) => f.type !== "video_note");
  if (files.length === 1) return void (await call(files[0].type === "video" ? "sendVideo" : "sendPhoto", { chat_id: chatId, [files[0].type]: files[0].id, caption }, token));
  if (files.length) await call("sendMediaGroup", { chat_id: chatId, media: files.slice(0, 10).map((f, i) => ({ type: f.type, media: f.id, caption: i ? undefined : caption })) }, token);
}

/** "yozmoqda…" holati — uzoq javoblarda foydalanuvchi kutayotganini bilishi uchun. */
export async function sendChatAction(chatId: number | string, action: "typing" | "upload_voice" = "typing") {
  try { await call("sendChatAction", { chat_id: chatId, action }); } catch { /* muhim emas */ }
}

/** Fayl mazmunini yuklab olish (ovozli xabar uchun). Telegram limiti — 20 MB. */
export async function downloadFile(fileId: string, token = botToken()): Promise<{ bytes: Uint8Array; path: string }> {
  const f = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId }, token);
  if (!f.file_path) throw new Error("Fayl yo'li olinmadi");
  const res = await fetch(`${API}/file/bot${token}/${f.file_path}`, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Fayl yuklanmadi: ${res.status}`);
  return { bytes: new Uint8Array(await res.arrayBuffer()), path: f.file_path };
}

export type BotInfo = { id: number; username?: string; first_name?: string };
export const getMe = (token?: string) => call<BotInfo>("getMe", undefined, token);

/** Kanal/guruh ma'lumoti va botning undagi huquqi — kanalni ulashda tekshiruv uchun (`./channel.ts`). */
export type TgChatInfo = { id: number; type: string; title?: string; username?: string };
export const getChat = (chatId: number | string) => call<TgChatInfo>("getChat", { chat_id: chatId });
export const getChatMember = (chatId: number | string, userId: number) =>
  call<{ status: string; can_post_messages?: boolean }>("getChatMember", { chat_id: chatId, user_id: userId });

/**
 * Bot nomi (`t.me/...` havolasi uchun). Natija jarayon xotirasida saqlanadi —
 * bot nomi o'zgarmaydi, har sahifada Telegram'ga so'rov yuborish shart emas.
 * Xato bo'lsa keshlanmaydi: keyingi urinish yana so'raydi.
 */
let botName: string | null = null;
export async function botUsername(): Promise<string | null> {
  if (botName) return botName;
  if (!botEnabled()) return null;
  botName = await getMe().then((b) => b.username ?? null).catch(() => null);
  return botName;
}

export const setWebhook = (url: string, secret?: string, token?: string) =>
  call<boolean>("setWebhook", {
    url,
    secret_token: secret || undefined,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  }, token);

export const deleteWebhook = (token?: string) => call<boolean>("deleteWebhook", { drop_pending_updates: true }, token);

export const getWebhookInfo = (token?: string) =>
  call<{ url: string; pending_update_count: number; last_error_message?: string; last_error_date?: number }>("getWebhookInfo", undefined, token);

/** Long polling (lokal ishlab chiqish uchun — webhook o'rniga). */
export const getUpdates = (offset: number, timeout = 30, token?: string) =>
  call<TgUpdate[]>("getUpdates", { offset, timeout, allowed_updates: ["message", "callback_query"] }, token);

/** Bot buyruqlari menyusi (Telegram'dagi "/" tugmasi). */
export const setMyCommands = (commands: { command: string; description: string }[], token?: string, scope?: "all_private_chats" | "all_group_chats") =>
  call<boolean>("setMyCommands", { commands, ...(scope && { scope: { type: scope } }) }, token);
