import { db } from "@/lib/db";
import { dateRu } from "@/lib/format";
import { TelegramError, type InlineButton } from "@/lib/telegram/api";
import { escapeMd } from "@/lib/telegram/notify";
import { OUTCOME_LABEL } from "./labels";
import { botEnabled, editMessage, sendMessage, sendPhotos } from "./tg";
import { chatOf, reviewers, taskInclude, type TaskFull } from "./core";

/* Telegram xabarlari: guruhdagi vazifa, bosh mexanikka hisobot, xodimga qaror. */

const ICON = { PLANNED: "🔧", IN_PROGRESS: "⏳", REVIEW: "🕓", DONE: "✅", FAILED: "❌", CANCELLED: "🚫" } as const;

export const taskButtons = (id: string): InlineButton[][] => [
  [{ text: "✅ Bajarildi", data: `rm:d:${id}` }],
  [{ text: "⏳ Jarayonda", data: `rm:p:${id}` }, { text: "❌ Bajarilmadi", data: `rm:f:${id}` }],
];

/** Foydalanuvchi matni qalin matn ichiga qo'yilmaydi: eski Markdown'da u yerda belgini qochirib bo'lmaydi. */
export function taskText(t: TaskFull): string {
  const state = {
    PLANNED: "", IN_PROGRESS: t.returnNote ? `↩️ Qayta ishlashga qaytarildi: ${escapeMd(t.returnNote)}` : "⏳ Jarayonda",
    REVIEW: `🕓 Bosh mexanik tekshirmoqda (${t.outcome ? OUTCOME_LABEL[t.outcome] : "hisobot"})`,
    DONE: "✅ Bajarildi va tasdiqlandi", FAILED: "❌ Bajarilmadi", CANCELLED: `🚫 Bekor qilindi${t.cancelReason ? `: ${escapeMd(t.cancelReason)}` : ""}`,
  }[t.status];
  return [
    `${ICON[t.status]} *Vazifa №${t.no}*`,
    `📅 Sana: ${dateRu(t.date)}`,
    t.line && `🏭 Yo'nalish: ${escapeMd(t.line)}`,
    `⚙️ Uskuna: ${escapeMd(t.equipment)}`,
    `📝 Ish: ${escapeMd(t.title)}`,
    `👤 Mas'ul: ${escapeMd(t.assignee.fullName)}`,
    state && `\n${state}`,
  ].filter(Boolean).join("\n");
}

const buttonsFor = (t: TaskFull) => (t.status === "PLANNED" || t.status === "IN_PROGRESS" ? taskButtons(t.id) : []);

/** Telegram rad etgani yoki ulanib bo'lmagani aniqmi. Kutish vaqti tugagan bo'lsa xabar yetgan bo'lishi mumkin — takrorlanmaydi. */
export const surelyNotSent = (e: unknown) => e instanceof TelegramError || (e instanceof TypeError && /fetch failed/i.test(e.message));

/**
 * Vazifani guruhga yuborish. Avval `postedAt` band qilinadi, keyin yuboriladi: server o'rtada o'chsa ham ikki marta ketmaydi.
 * `false` — allaqachon yuborilgan yoki band.
 */
export async function postTask(id: string, groupChatId: string): Promise<boolean> {
  const claim = await db.repairTask.updateMany({ where: { id, postedAt: null, status: { not: "CANCELLED" } }, data: { postedAt: new Date() } });
  if (!claim.count) return false;
  const t = await db.repairTask.findUniqueOrThrow({ where: { id }, include: taskInclude });
  try {
    const m = await sendMessage(groupChatId, taskText(t), { inline: buttonsFor(t) });
    await db.repairTask.update({ where: { id }, data: { tgChatId: groupChatId, tgMessageId: m?.message_id ?? null } });
    return true;
  } catch (e) {
    if (surelyNotSent(e)) await db.repairTask.update({ where: { id }, data: { postedAt: null } });
    throw e;
  }
}

/** Guruhdagi xabarni joriy holatga moslash. Xato bo'lsa asosiy amal to'xtamaydi. */
export async function refreshPost(id: string): Promise<void> {
  if (!botEnabled()) return;
  try {
    const t = await db.repairTask.findUnique({ where: { id }, include: taskInclude });
    if (t?.tgChatId && t.tgMessageId) await editMessage(t.tgChatId, t.tgMessageId, taskText(t), buttonsFor(t));
  } catch (e) { console.error("[remont] guruh xabari yangilanmadi", e instanceof Error ? e.message : e); }
}

/** Hisobot — bosh mexanikka: suratlar va «Tasdiqlash / Qaytarish» tugmalari. Qaytaradi: nechta odamga yetdi. */
export async function sendForReview(reportId: string, photoIds: string[]): Promise<number> {
  const r = await db.repairReport.findUniqueOrThrow({ where: { id: reportId }, include: { task: { include: taskInclude } } });
  const t = r.task;
  const text = [
    `🔎 *Tekshiruv: vazifa №${t.no}*`,
    `📅 ${dateRu(t.date)} · ${escapeMd(t.equipment)}`,
    `📝 ${escapeMd(t.title)}`,
    `👤 ${escapeMd(t.assignee.fullName)}`,
    "",
    `${r.outcome === "DONE" ? "✅ Bajarildi" : "❌ Bajarilmadi"} — ${escapeMd(r.note)}`,
  ].join("\n");
  let n = 0;
  for (const u of await reviewers(t.assigneeId)) {
    try {
      if (photoIds.length) await sendPhotos(u.chatId, photoIds, `Vazifa №${t.no}`).catch((e) => console.error("[remont] surat", e instanceof Error ? e.message : e));
      await sendMessage(u.chatId, text, { inline: [[{ text: "✅ Tasdiqlash", data: `rm:a:${r.id}` }], [{ text: "↩️ Qayta ishlashga yuborish", data: `rm:r:${r.id}` }]] });
      n++;
    } catch (e) { console.error("[remont] tekshiruvga yuborilmadi", e instanceof Error ? e.message : e); }
  }
  return n;
}

/** Qaror qabul qilingach (botda yoki vebda): guruh xabari yangilanadi, xodim xabar oladi. */
export async function afterDecision(taskId: string): Promise<void> {
  if (!botEnabled()) return;
  await refreshPost(taskId);
  const t = await db.repairTask.findUnique({ where: { id: taskId }, include: taskInclude });
  const chat = t && await chatOf(t.assigneeId);
  if (!t || !chat) return;
  const returned = t.status === "IN_PROGRESS";
  await sendMessage(chat, returned
    ? `↩️ *Vazifa №${t.no} qayta ishlashga qaytarildi*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}\n\nSabab: ${escapeMd(t.returnNote ?? "")}`
    : `*Vazifa №${t.no}: hisobotingiz tasdiqlandi*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}`,
  { inline: returned ? taskButtons(t.id) : undefined }).catch((e) => console.error("[remont] xodimga xabar", e instanceof Error ? e.message : e));
}
