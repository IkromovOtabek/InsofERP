import { db } from "@/lib/db";
import { dateRu } from "@/lib/format";
import { TelegramError, type InlineButton, type SentMedia } from "@/lib/telegram/api";
import { escapeMd } from "@/lib/telegram/notify";
import { OUTCOME_LABEL } from "./labels";
import { botEnabled, editMessage, sendMedia, sendMessage } from "./tg";
import { chatOf, isOverdue, OPEN, reviewers, tashkentIso, taskInclude, type TaskFull } from "./core";

/* Telegram xabarlari: guruhdagi vazifa, bosh mexanikka hisobot, xodimga qaytarish. */

const ICON = { PLANNED: "🔧", IN_PROGRESS: "⏳", REVIEW: "🕓", DONE: "✅", FAILED: "❌", CANCELLED: "🚫" } as const;

export const taskButtons = (id: string): InlineButton[][] => [
  [{ text: "✅ Bajarildi", data: `rm:d:${id}` }],
  [{ text: "⏳ Jarayonda", data: `rm:p:${id}` }, { text: "❌ Bajarilmadi", data: `rm:f:${id}` }],
];

export const extraButton: InlineButton[][] = [[{ text: "➕ Qo'shimcha ish yuborish", data: "rm:n" }]];

/** «Boltlar, xodovoy mexanizm» → raqamlangan qatorlar. Qavs ichidagi va sondagi vergul («0,5») bo'lmaydi. */
export function equipmentLines(v: string): string {
  const parts = v.split(/(?:[;\n]|,(?!\d))(?![^(]*\))/).map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? `\n${parts.map((x, i) => `${i + 1}. ${escapeMd(x)}`).join("\n")}` : ` ${escapeMd(v)}`;
}

/** Foydalanuvchi matni qalin matn ichiga qo'yilmaydi: eski Markdown'da u yerda belgini qochirib bo'lmaydi. */
export function taskText(t: TaskFull, today = tashkentIso()): string {
  const state = {
    PLANNED: "", IN_PROGRESS: t.returnNote ? `↩️ Qayta ishlashga qaytarildi: ${escapeMd(t.returnNote)}` : "⏳ Jarayonda",
    REVIEW: `🕓 ${t.outcome ? OUTCOME_LABEL[t.outcome] : "Hisobot yuborildi"}`,
    DONE: "✅ Bajarildi", FAILED: "❌ Bajarilmadi", CANCELLED: `🚫 Bekor qilindi${t.cancelReason ? `: ${escapeMd(t.cancelReason)}` : ""}`,
  }[t.status];
  return [
    `${ICON[t.status]} *Vazifa №${t.no}*${t.extra ? " · ➕ qo'shimcha ish" : ""}`,
    `📅 Sana: ${dateRu(t.date)}`,
    t.line && `🏭 Yo'nalish: ${escapeMd(t.line)}`,
    !t.extra && `⚙️ Uskuna:${equipmentLines(t.equipment)}`,
    `📝 Ish: ${escapeMd(t.title)}`,
    `👤 Mas'ul: ${escapeMd(t.assignee.fullName)}`,
    isOverdue(t, today) && "⚠️ Oldingi kundan qolgan",
    state && `\n${state}`,
  ].filter(Boolean).join("\n");
}

const buttonsFor = (t: TaskFull) => (t.status === "PLANNED" || t.status === "IN_PROGRESS" ? taskButtons(t.id) : []);

/** Telegram rad etgani yoki ulanib bo'lmagani aniqmi. Kutish vaqti tugagan bo'lsa xabar yetgan bo'lishi mumkin — takrorlanmaydi. */
export const surelyNotSent = (e: unknown) => e instanceof TelegramError || (e instanceof TypeError && /fetch failed/i.test(e.message));

/**
 * Vazifani guruhga yuborish. Avval `postedAt` band qilinadi, keyin yuboriladi: server o'rtada o'chsa ham ikki marta ketmaydi.
 * `prev` — kechadan qolgan vazifa qayta chiqarilganda oldingi yuborilgan vaqti; eski xabarning tugmalari olinadi.
 * `false` — allaqachon yuborilgan yoki band.
 */
export async function postTask(id: string, groupChatId: string, now = new Date(), prev: Date | null = null): Promise<boolean> {
  const claim = await db.repairTask.updateMany({ where: { id, postedAt: prev, status: prev ? { in: OPEN } : { not: "CANCELLED" } }, data: { postedAt: now } });
  if (!claim.count) return false;
  const t = await db.repairTask.findUniqueOrThrow({ where: { id }, include: taskInclude });
  try {
    const m = await sendMessage(groupChatId, taskText(t, tashkentIso(now)), { inline: buttonsFor(t) });
    await db.repairTask.update({ where: { id }, data: { tgChatId: groupChatId, tgMessageId: m?.message_id ?? null } });
    if (t.tgChatId && t.tgMessageId) await editMessage(t.tgChatId, t.tgMessageId, `${taskText(t, tashkentIso(now))}\n\n⬇️ Vazifa pastda qayta chiqarildi`, []).catch((e) => console.error("[remont] eski xabar", e instanceof Error ? e.message : e));
    return true;
  } catch (e) {
    if (surelyNotSent(e)) await db.repairTask.update({ where: { id }, data: { postedAt: prev } });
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

/** Hisobot bosh mexanikka ma'lumot uchun: surat, video va matn. Javob kutilmaydi. */
export async function sendReport(reportId: string, media: SentMedia[]): Promise<void> {
  const r = await db.repairReport.findUniqueOrThrow({ where: { id: reportId }, include: { task: { include: taskInclude } } });
  const t = r.task;
  const text = [
    `${r.outcome === "DONE" ? "✅" : "❌"} *Vazifa №${t.no}: ${OUTCOME_LABEL[r.outcome].toLowerCase()}*`,
    `📅 ${dateRu(t.date)} · ${escapeMd(t.equipment)}`,
    `📝 ${escapeMd(t.title)}`,
    `👤 ${escapeMd(t.assignee.fullName)}`,
    r.sender && `📨 Yubordi: ${escapeMd(r.sender)}`,
    "",
    `💬 ${escapeMd(r.note)}`,
  ].filter((x) => x !== null).join("\n");
  for (const u of await reviewers(t.assigneeId)) {
    try {
      if (media.length) await sendMedia(u.chatId, media, `Vazifa №${t.no}`).catch((e) => console.error("[remont] surat/video", e instanceof Error ? e.message : e));
      await sendMessage(u.chatId, text);
    } catch (e) { console.error("[remont] hisobot yuborilmadi", e instanceof Error ? e.message : e); }
  }
}

/** Hisobot qaytarilgach (botda yoki vebda): guruh xabari yangilanadi, xodim xabar oladi. */
export async function afterReturn(taskId: string): Promise<void> {
  if (!botEnabled()) return;
  await refreshPost(taskId);
  const t = await db.repairTask.findUnique({ where: { id: taskId }, include: taskInclude });
  const chat = t && ((await chatOf(t.assigneeId)) ?? t.tgChatId); // usta ulanmagan bo'lsa guruhda aytiladi
  if (!t || !chat) return;
  await sendMessage(chat, `↩️ *Vazifa №${t.no} qayta ishlashga qaytarildi*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}\n\nSabab: ${escapeMd(t.returnNote ?? "")}`, { inline: taskButtons(t.id) })
    .catch((e) => console.error("[remont] xodimga xabar", e instanceof Error ? e.message : e));
}
