import { db } from "@/lib/db";
import { dateRu } from "@/lib/format";
import { TelegramError, type InlineButton, type SentMedia } from "@/lib/telegram/api";
import { escapeMd } from "@/lib/telegram/notify";
import { OUTCOME_LABEL } from "./labels";
import { botEnabled, editMessage, sendMedia, sendMessage } from "./tg";
import { chatOf, isOverdue, OPEN, reviewers, tashkentIso, taskInclude, type TaskFull } from "./core";

/* Telegram xabarlari: guruhdagi vazifa, bosh mexanikka hisobot, xodimga qaror. */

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
    REVIEW: `🕓 Bosh mexanik tekshirmoqda (${t.outcome ? OUTCOME_LABEL[t.outcome] : "hisobot"})`,
    DONE: "✅ Bajarildi va tasdiqlandi", FAILED: "❌ Bajarilmadi", CANCELLED: `🚫 Bekor qilindi${t.cancelReason ? `: ${escapeMd(t.cancelReason)}` : ""}`,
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

/** Hisobot — bosh mexanikka: surat, video va «Tasdiqlash / Qaytarish» tugmalari. Qaytaradi: nechta odamga yetdi. */
export async function sendForReview(reportId: string, media: SentMedia[]): Promise<number> {
  const r = await db.repairReport.findUniqueOrThrow({ where: { id: reportId }, include: { task: { include: taskInclude } } });
  const t = r.task;
  const text = [
    `🔎 *Tekshiruv: vazifa №${t.no}*`,
    `📅 ${dateRu(t.date)} · ${escapeMd(t.equipment)}`,
    `📝 ${escapeMd(t.title)}`,
    `👤 ${escapeMd(t.assignee.fullName)}`,
    r.sender && `💬 Guruhdan yubordi: ${escapeMd(r.sender)}`,
    "",
    `${r.outcome === "DONE" ? "✅ Bajarildi" : "❌ Bajarilmadi"} — ${escapeMd(r.note)}`,
  ].filter((x) => x !== null).join("\n");
  let n = 0;
  for (const u of await reviewers(t.assigneeId)) {
    try {
      if (media.length) await sendMedia(u.chatId, media, `Vazifa №${t.no}`).catch((e) => console.error("[remont] surat/video", e instanceof Error ? e.message : e));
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
  if (!t) return;
  const returned = t.status === "IN_PROGRESS";
  // Usta ulanmagan: qaytarilgani guruhda aytiladi (tasdiq esa guruhdagi vazifa xabarining o'zida ko'rinadi)
  const chat = (await chatOf(t.assigneeId)) ?? (returned ? t.tgChatId : null);
  if (!chat) return;
  await sendMessage(chat, returned
    ? `↩️ *Vazifa №${t.no} qayta ishlashga qaytarildi*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}\n\nSabab: ${escapeMd(t.returnNote ?? "")}`
    : `*Vazifa №${t.no}: hisobotingiz tasdiqlandi*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}`,
  { inline: returned ? taskButtons(t.id) : undefined }).catch((e) => console.error("[remont] xodimga xabar", e instanceof Error ? e.message : e));
}
