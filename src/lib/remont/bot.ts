import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { dateRu } from "@/lib/format";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { botUsername as erpBotUsername, type TgCallback, type TgMessage, type TgUpdate } from "@/lib/telegram/api";
import { escapeMd } from "@/lib/telegram/notify";
import { isRepairVideo, saveRepairMedia } from "@/lib/uploads";
import { canDecide, decideReport, employeeByChat, isoToDate, OPEN, repairStats, startTask, submitReport, tashkentIso, taskInclude, userByChat } from "./core";
import { afterDecision, refreshPost, sendForReview, taskButtons, taskText } from "./post";
import { statsText } from "./report-text";
import { answerCallback, botUsername, downloadFile, sendMessage } from "./tg";

/*
 * Remont nazorati boti (ERP botidan alohida bot, `./tg.ts`).
 *   Guruh: vazifa va 3 tugma. «Jarayonda» darhol yoziladi; «Bajarildi» / «Bajarilmadi» shaxsiy chatni ochadi.
 *   Shaxsiy chat: foto yoki video → izoh yoki sabab → bosh mexanikka. Yozilayotgan hisobot bazada (`RepairDraft`).
 */

const MAX_PHOTOS = 10;
const MAX_MB = 20; // Telegram botga bundan katta faylni bermaydi
const DRAFT_TTL = 12 * 3_600_000;
const MIN_REASON = 3;

export async function handleRepairUpdate(u: TgUpdate): Promise<void> {
  if (u.callback_query) { if (u.callback_query.from && !u.callback_query.from.is_bot) await callback(u.callback_query); return; }
  const m = u.message;
  if (!m || typeof m.chat?.id !== "number") return;
  if (m.chat.type !== "private") await group(m);
  else if (!m.from?.is_bot) await privateChat(m);
}

/* ───────────── Guruh ───────────── */

async function group(m: TgMessage): Promise<void> {
  const chatId = String(m.chat.id);
  const s = await db.repairSettings.findUnique({ where: { id: "main" }, select: { groupChatId: true } });
  if (m.migrate_to_chat_id && s?.groupChatId === chatId) {
    await db.repairSettings.update({ where: { id: "main" }, data: { groupChatId: String(m.migrate_to_chat_id) } });
    return;
  }
  if (!/^\/remont_guruh(@\w+)?\s*$/i.test(m.text?.trim() ?? "")) return; // guruhdagi boshqa yozishmaga aralashmaydi
  if (m.chat.type !== "group" && m.chat.type !== "supergroup") return;
  const user = m.from && !m.from.is_bot ? await userByChat(String(m.from.id)) : null;
  if (!user || !canDo(user, "remont", "manage")) {
    await sendMessage(chatId, "Guruhni faqat remont administratori ulay oladi. Avval ERP hisobingizni ERP botiga ulang, guruhda esa anonim admin sifatida yozmang.");
    return;
  }
  if (s?.groupChatId === chatId) { await sendMessage(chatId, "Bu guruh allaqachon ulangan."); return; }
  const data = { groupChatId: chatId, groupTitle: m.chat.title ?? null };
  await db.repairSettings.upsert({ where: { id: "main" }, update: data, create: data });
  await audit(db, user.id, "UPDATE", "RepairSettings", "main", { groupChatId: s?.groupChatId ?? null }, data);
  await sendMessage(chatId, "✅ Guruh ulandi. Kunlik remont vazifalari har kuni 08:00 da shu yerga keladi.");
}

/* ───────────── Tugmalar ───────────── */

async function callback(cb: TgCallback): Promise<void> {
  const [, act, id] = (cb.data ?? "").match(/^rm:([pdfarx]):?(.*)$/) ?? [];
  // Tugmani kim bosgani: shaxsiy chat id si foydalanuvchi id si bilan bir xil
  const chatId = String(cb.from.id);
  const inPrivate = cb.message?.chat.type === "private";
  if (!act) { await answerCallback(cb.id); return; }

  if (act === "x") {
    await db.repairDraft.deleteMany({ where: { chatId } });
    await answerCallback(cb.id, "Bekor qilindi");
    await sendMessage(chatId, "Hisobot bekor qilindi. Vazifalaringiz: /remont");
    return;
  }
  if (act === "a" || act === "r") { await review(cb, chatId, id, act === "a"); return; }

  const t = await db.repairTask.findUnique({ where: { id }, include: taskInclude });
  if (!t) { await answerCallback(cb.id, "Vazifa topilmadi", { alert: true }); return; }
  const me = await employeeByChat(chatId);
  if (me?.id !== t.assigneeId) {
    await answerCallback(cb.id, me ? `Bu vazifa sizga emas, ${t.assignee.fullName}ga biriktirilgan` : "Siz botga ulanmagansiz. Administratordan ulanish havolasini oling.", { alert: true });
    return;
  }
  if (!OPEN.includes(t.status)) { await answerCallback(cb.id, "Bu vazifa bo'yicha hisobot allaqachon yuborilgan", { alert: true }); return; }

  if (act === "p") {
    const r = await startTask(id, me.id);
    await answerCallback(cb.id, "ok" in r || t.status === "IN_PROGRESS" ? "Jarayonda deb belgilandi" : r.error);
    if ("ok" in r) await refreshPost(id);
    return;
  }
  if (inPrivate) { await answerCallback(cb.id); await openDraft(chatId, t.id, act === "d"); return; }
  // Guruhdan shaxsiy chatga: Telegram faqat botning o'z `?start=` havolasini ochishga ruxsat beradi
  const bot = await botUsername();
  await answerCallback(cb.id, undefined, bot ? { url: `https://t.me/${bot}?start=rm_${act}_${id}` } : undefined);
}

async function review(cb: TgCallback, chatId: string, reportId: string, approve: boolean) {
  const rep = await db.repairReport.findUnique({ where: { id: reportId }, include: { task: true } });
  const user = await userByChat(chatId);
  if (!rep || !user || !canDecide(user, rep.task.assigneeId)) { await answerCallback(cb.id, "Hisobotni faqat bosh mexanik tasdiqlaydi", { alert: true }); return; }
  if (rep.approved !== null || rep.task.status !== "REVIEW") { await answerCallback(cb.id, "Bu hisobot allaqachon ko'rib chiqilgan", { alert: true }); return; }
  if (!approve) {
    const data = { kind: "return", taskId: rep.taskId, reportId, photos: [], photoIds: [] };
    await db.repairDraft.upsert({ where: { chatId }, update: data, create: { chatId, ...data } });
    await answerCallback(cb.id);
    await sendMessage(chatId, `↩️ Vazifa №${rep.task.no}: nimani qayta ishlash kerak? Sababini yozing.`, { inline: CANCEL });
    return;
  }
  const r = await decideReport(reportId, user.id, true);
  await answerCallback(cb.id, "ok" in r ? "Tasdiqlandi" : r.error);
  if ("ok" in r) { await sendMessage(chatId, `✅ Vazifa №${rep.task.no} tasdiqlandi.`); await afterDecision(r.taskId); }
}

/* ───────────── Shaxsiy chat ───────────── */

const CANCEL = [[{ text: "Bekor qilish", data: "rm:x" }]];

async function openDraft(chatId: string, taskId: string, done: boolean) {
  const t = await db.repairTask.findUnique({ where: { id: taskId }, include: taskInclude });
  const me = await employeeByChat(chatId);
  if (!t || me?.id !== t.assigneeId) { await sendMessage(chatId, "Bu vazifa sizga biriktirilmagan."); return; }
  if (!OPEN.includes(t.status)) { await sendMessage(chatId, `Vazifa №${t.no} bo'yicha hisobot allaqachon yuborilgan.`); return; }
  const data = { kind: done ? "done" : "failed", taskId, reportId: null, photos: [], photoIds: [] };
  await db.repairDraft.upsert({ where: { chatId }, update: data, create: { chatId, ...data } });
  await sendMessage(chatId, `*Vazifa №${t.no}*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}\n\n${done ? "📷 Bajarilgan ishning fotosi yoki videosini yuboring (10 tagacha)." : "❌ Nega bajarilmadi? Sababini yozing."}`, { inline: CANCEL });
}

async function privateChat(m: TgMessage): Promise<void> {
  const chatId = String(m.chat.id);
  await db.repairChat.createMany({ data: [{ chatId }], skipDuplicates: true });
  const text = (m.text ?? "").trim();

  const deep = text.match(/^\/start\s+rm_([df])_([a-z0-9]+)$/i);
  if (deep) return openDraft(chatId, deep[2], deep[1] === "d");
  const invite = text.match(/^\/start\s+remont_([A-Za-z0-9_-]{16,48})$/);
  if (invite) return linkContact(chatId, invite[1]);
  if (/^\/bekor(@\w+)?$/i.test(text)) {
    const n = await db.repairDraft.deleteMany({ where: { chatId } });
    await sendMessage(chatId, n.count ? "Hisobot bekor qilindi. Vazifalaringiz: /remont" : "Yozilayotgan hisobot yo'q.");
    return;
  }
  if (/^\/(yordam|help)(@\w+)?$/i.test(text)) { await sendMessage(chatId, HELP); return; }

  if (!text.startsWith("/")) {
    const d = await db.repairDraft.findUnique({ where: { chatId } });
    if (d && Date.now() - d.updatedAt.getTime() < DRAFT_TTL) return draftInput(m, chatId, d);
    // Vazifa tanlanmagan: isbot qaysi ishga tegishliligi noma'lum. Albomning har fayli alohida keladi — javob bitta
    if (m.photo || m.video || m.video_note || m.document) {
      if (m.media_group_id && !(await db.repairNotice.createMany({ data: [{ key: `albom:${chatId}:${m.media_group_id}` }], skipDuplicates: true })).count) return;
      await sendMessage(chatId, "Avval vazifani tanlang: kerakli vazifa ostidagi «✅ Bajarildi» tugmasini bosing, keyin foto yoki videoni qayta yuboring.");
    }
  }
  await menu(chatId);
}

const HELP = [
  "*Insof Remont Nazorat*", "",
  "1. Vazifalar har kuni 08:00 da «Kunlik remont» guruhiga chiqadi, o'zingiznikini /remont orqali ham ko'rasiz.",
  "2. Avval vazifani tanlab «Bajarildi»ni bosasiz, keyin ish fotosi yoki videosi (20 MB gacha) va izoh yuborasiz. «Bajarilmadi» — sababini yozasiz.",
  "3. Bosh mexanik tasdiqlagach vazifa yopiladi. Qaytarsa, sababi shu yerga keladi.", "4. Bajarilmay qolgan vazifa ertasi kuni ertalab guruhga qayta chiqadi.", "",
  "Yozilayotgan hisobotni bekor qilish: /bekor",
].join("\n");

type Draft = { kind: string; taskId: string; reportId: string | null; photos: string[]; photoIds: string[] };

async function draftInput(m: TgMessage, chatId: string, d: Draft) {
  const text = (m.text ?? "").trim();
  const fileId = m.video?.file_id ?? m.photo?.at(-1)?.file_id;

  if (d.kind === "done" && fileId) {
    if ((m.video?.file_size ?? 0) > MAX_MB * 1024 * 1024) { await sendMessage(chatId, `Video ${MAX_MB} MB dan katta. Qisqaroq (1 daqiqagacha) video yuboring.`, { inline: CANCEL }); return; }
    let stored: string | null = null;
    try { stored = await saveRepairMedia((await downloadFile(fileId)).bytes); } catch (e) { console.error("[remont] fayl olinmadi", e instanceof Error ? e.message : e); }
    if (!stored) { await sendMessage(chatId, "Fayl saqlanmadi. Uni oddiy foto yoki video qilib qayta yuboring."); return; }
    // Albom suratlari parallel keladi: shartli `push` — hech biri yo'qolmaydi, limitdan oshmaydi
    const n = await db.$executeRaw`
      UPDATE "RepairDraft" SET "photos" = array_append("photos", ${stored}), "photoIds" = array_append("photoIds", ${fileId}), "updatedAt" = now()
      WHERE "chatId" = ${chatId} AND "taskId" = ${d.taskId} AND "kind" = 'done' AND cardinality("photos") < ${MAX_PHOTOS}`;
    if (!n) { await sendMessage(chatId, `Ko'pi bilan ${MAX_PHOTOS} ta foto yoki video. Endi izoh yozing.`); return; }
    // Izoh so'rovi bir marta: birinchi suratdan keyin
    const cur = await db.repairDraft.findUnique({ where: { chatId }, select: { photos: true } });
    const caption = m.caption?.trim();
    if (caption && !m.media_group_id) { await finish(chatId, caption); return; }
    if (cur?.photos[0] === stored) await sendMessage(chatId, `${m.video ? "Video" : "Foto"} qabul qilindi. Yana foto yoki video yuborishingiz mumkin yoki *izoh yozing* — shundan keyin hisobot bosh mexanikka ketadi.`, { inline: CANCEL });
    return;
  }
  if (!text) { await sendMessage(chatId, d.kind === "done" ? (d.photos.length ? "Endi izohni matn bilan yozing." : "Bajarilgan ishning fotosi yoki videosini yuboring (fayl emas, oddiy foto yoki video).") : "Sababini matn bilan yozing.", { inline: CANCEL }); return; }
  if (d.kind === "done" && !d.photos.length) { await sendMessage(chatId, "Avval foto yoki video yuboring, keyin izoh yozasiz.", { inline: CANCEL }); return; }
  if (d.kind !== "done" && text.length < MIN_REASON) { await sendMessage(chatId, "Sababini to'liqroq yozing.", { inline: CANCEL }); return; }
  await finish(chatId, text);
}

/** Yozilayotgan hisobotni yakunlash. Yozuv o'chirib olinadi — ikki xabar bir vaqtda kelsa ham bitta hisobot ketadi. */
async function finish(chatId: string, note: string) {
  const d = await db.repairDraft.delete({ where: { chatId } }).catch(() => null);
  if (!d) return;
  if (d.kind === "return") {
    const user = await userByChat(chatId);
    const t = await db.repairTask.findUnique({ where: { id: d.taskId }, select: { assigneeId: true, no: true } });
    if (!user || !t || !d.reportId || !canDecide(user, t.assigneeId)) { await sendMessage(chatId, "Bu amal uchun ruxsatingiz yo'q."); return; }
    const r = await decideReport(d.reportId, user.id, false, note);
    if ("error" in r) { await sendMessage(chatId, r.error); return; }
    await sendMessage(chatId, `↩️ Vazifa №${t.no} qayta ishlashga yuborildi.`);
    await afterDecision(r.taskId);
    return;
  }
  const me = await employeeByChat(chatId);
  if (!me) { await sendMessage(chatId, "Siz botga ulanmagansiz. Administratordan ulanish havolasini oling."); return; }
  const r = await submitReport(d.taskId, me.id, { outcome: d.kind === "done" ? "DONE" : "FAILED", note, photos: d.photos });
  if ("error" in r) { await sendMessage(chatId, r.error); return; }
  const n = await sendForReview(r.reportId, d.photoIds.map((id, i) => ({ type: isRepairVideo(d.photos[i]) ? "video" : "photo", id })));
  await sendMessage(chatId, n ? "✅ Hisobot bosh mexanikka tekshirishga yuborildi." : "✅ Hisobot saqlandi. Bosh mexanik botga ulanmagan, u hisobotni ERP'da ko'radi.");
  await refreshPost(d.taskId);
}

/** Bir martalik havola bilan ulash. */
async function linkContact(chatId: string, key: string) {
  const c = await db.repairContact.findUnique({ where: { inviteKey: key }, include: { employee: { select: { fullName: true, isActive: true } } } });
  if (!c?.employee.isActive) { await sendMessage(chatId, "Havola eskirgan yoki ishlatilgan. Administratordan yangisini so'rang."); return; }
  const other = await db.repairContact.findUnique({ where: { chatId }, select: { employeeId: true } });
  if (other && other.employeeId !== c.employeeId) { await sendMessage(chatId, "Bu Telegram boshqa xodimga ulangan. Administratorga murojaat qiling."); return; }
  const r = await db.repairContact.updateMany({ where: { employeeId: c.employeeId, inviteKey: key }, data: { chatId, inviteKey: null, linkedAt: new Date() } });
  if (!r.count) return;
  await sendMessage(chatId, `*Ulandi:* ${escapeMd(c.employee.fullName)}\n\nSizga biriktirilgan remont vazifalari «Kunlik remont» guruhida chiqadi, hisobotni shu yerda yozasiz.\nVazifalaringiz: /remont`);
}

/** /remont — ishchiga o'z vazifalari, kuzatuvchiga statistika. */
async function menu(chatId: string) {
  const [me, user] = await Promise.all([employeeByChat(chatId), userByChat(chatId)]);
  const viewer = !!user && pathAllowed("/remont", user.role, user.perms);
  const today = tashkentIso();
  if (viewer) {
    const day = isoToDate(today), month = isoToDate(`${today.slice(0, 7)}-01`);
    const end = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0));
    await sendMessage(chatId, [`*Remont: bugun, ${dateRu(day)}*`, statsText((await repairStats(day, day)).all), "", "*Shu oy*", statsText((await repairStats(month, end)).all)].join("\n"));
  }
  const mine = me ? await db.repairTask.findMany({ where: { assigneeId: me.id, status: { in: OPEN }, date: { lte: isoToDate(today) } }, orderBy: [{ date: "asc" }, { no: "asc" }], take: 10, include: taskInclude }) : [];
  for (const t of mine) await sendMessage(chatId, taskText(t, today), { inline: taskButtons(t.id) });
  if (mine.length || viewer) return;
  if (!me) {
    const erp = await erpBotUsername();
    await sendMessage(chatId, `Siz hali ulanmagansiz.\n\nIshchi bo'lsangiz: administratordan ulanish havolasini oling.\nERP hisobingiz bo'lsa: avval ERP botiga${erp ? ` (@${escapeMd(erp)})` : ""} ulaning, keyin shu yerga qaytib /start bosing.`);
    return;
  }
  const next = await db.repairTask.findFirst({ where: { assigneeId: me.id, status: "PLANNED", date: { gt: isoToDate(today) } }, orderBy: { date: "asc" }, select: { date: true, equipment: true } });
  await sendMessage(chatId, `Bugun ochiq vazifangiz yo'q.${next ? ` Keyingisi: ${dateRu(next.date)}, ${escapeMd(next.equipment)}.` : ""}`);
}
