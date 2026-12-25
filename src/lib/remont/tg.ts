import * as tg from "@/lib/telegram/api";

/** Remont boti — ERP botidan alohida bot, o'z tokeni bilan (`REMONT_BOT_TOKEN`). Vazifa va foydalanuvchilar ERP bazasida. */
export const repairToken = () => (process.env.REMONT_BOT_TOKEN ?? "").trim();
export const botEnabled = () => Boolean(repairToken());

export const REPAIR_COMMANDS = [
  { command: "remont", description: "Vazifalarim va statistika" },
  { command: "bekor", description: "Yozilayotgan hisobotni bekor qilish" },
  { command: "yordam", description: "Bot qanday ishlaydi" },
];

export const sendMessage = (chatId: number | string, text: string, opts?: { inline?: tg.InlineButton[][]; replyTo?: number; keyboard?: "reply" }) => tg.sendMessage(chatId, text, opts, repairToken());
export const editMessage = (chatId: string, messageId: number, text: string, inline?: tg.InlineButton[][]) => tg.editMessage(chatId, messageId, text, inline, repairToken());
export const answerCallback = (id: string, text?: string, opts?: { alert?: boolean; url?: string }) => tg.answerCallback(id, text, opts, repairToken());
export const sendMedia = (chatId: string, files: tg.SentMedia[], caption?: string) => tg.sendMedia(chatId, files, caption, repairToken());
export const downloadFile = (fileId: string) => tg.downloadFile(fileId, repairToken());

let name: { token: string; username: string } | null = null;
/** `t.me/…` havolasi uchun; xato bo'lsa keshlanmaydi. */
export async function botUsername(): Promise<string | null> {
  const token = repairToken();
  if (!token) return null;
  if (name?.token === token) return name.username;
  const username = await tg.getMe(token).then((b) => b.username ?? null).catch(() => null);
  if (username) name = { token, username };
  return username;
}
