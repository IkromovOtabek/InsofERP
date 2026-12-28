import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { dateRu } from "@/lib/format";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { botUsername as erpBotUsername, type TgCallback, type TgMessage, type TgUpdate, type TgUser } from "@/lib/telegram/api";
import { escapeMd } from "@/lib/telegram/notify";
import { isRepairVideo, saveRepairMedia } from "@/lib/uploads";
import type { RepairTask } from "@/generated/prisma";
import { canDecide, createExtra, employeeByChat, isLinked, isoToDate, OPEN, repairStaff, repairStats, returnReport, startTask, submitReport, tashkentIso, taskInclude, userByChat } from "./core";
import { afterReturn, extraButton, postTask, refreshPost, sendReport, taskButtons, taskText } from "./post";
import { statsText } from "./report-text";
import { answerCallback, botUsername, downloadFile, editMessage, sendMessage } from "./tg";

/*
 * Remont nazorati boti (ERP botidan alohida bot, `./tg.ts`).
 *   Guruh: vazifa va 3 tugma. «Jarayonda» darhol yoziladi; «Bajarildi» / «Bajarilmadi» ulangan ustaga shaxsiy chatni ochadi,
 *   usta ulanmagan bo'lsa guruhning o'zida javob so'raydi. Vazifa xabariga javob qilingan foto/video ham hisobot bo'ladi.
 *   «Qo'shimcha ish» (/qoshimcha) — rejada yo'q ish: foto/video + nima qilingani + kim bajargani → yangi vazifa, darhol bajarilgan.
 *   Shaxsiy chatda ham /qoshimcha bor: ulangan usta o'ziga yozadi, bosh mexanik yoki rahbar ustani tanlaydi.
 *   Shaxsiy chat: foto, video yoki dumaloq video → vazifa darhol «Bajarildi» (tasdiq yo'q); bajarilmasa — sababi. Bosh mexanikka nusxasi boradi.
 *   Yozilayotgan hisobot bazada (`RepairDraft`).
 */

const MAX_PHOTOS = 10;
const MAX_MB = 20; // Telegram botga bundan katta faylni bermaydi
const DRAFT_TTL = 12 * 3_600_000;
const MIN_REASON = 3;
const ALBUM_WAIT = 4_000; // albom fayllari alohida xabar bo'lib keladi — oxirgisidan keyin shuncha kutiladi

/* Dumaloq video (`video_note`) belgi bilan saqlanadi: uni qayta yuborish usuli boshqa */
const NOTE = "vn:";
const fileOf = (m: TgMessage) => m.video?.file_id ?? (m.video_note ? NOTE + m.video_note.file_id : m.photo?.at(-1)?.file_id);
const sizeOf = (m: TgMessage) => (m.video ?? m.video_note)?.file_size ?? 0;
const rawId = (id: string) => (id.startsWith(NOTE) ? id.slice(NOTE.length) : id);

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
  if (s?.groupChatId === chatId && m.from && !m.from.is_bot && /^\/qoshimcha(@\w+)?\s*$/i.test(m.text?.trim() ?? "")) { await askExtra(chatId, m.from); return; }
  if (!/^\/remont_guruh(@\w+)?\s*$/i.test(m.text?.trim() ?? "")) return s?.groupChatId === chatId ? groupReport(m, chatId) : undefined;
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

/* ───────────── Guruhdan hisobot ───────────── */

const groupKey = (userId: number, taskId: string) => `g:${userId}:${taskId}`;
const senderName = (u: TgUser) => (u.is_bot ? "Guruh admini" : [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || "Noma'lum").slice(0, 120) + (u.username && !u.is_bot ? ` (@${u.username})` : "");
/** Guruhda kim hisobot bera oladi: ustaning o'zi; usta Telegram'ga ulanmagan bo'lsa — istalgan a'zo. */
const mayReport = async (meId: string | undefined, assigneeId: string) => meId === assigneeId || !(await isLinked(assigneeId));

/** Faylni yozilayotgan hisobotga qo'shish (guruh va shaxsiy chat). `null` — hisobotni boshqa (hali yuklanayotgan) fayl yakunlaydi yoki fayl olinmadi. */
async function storeGroupFile(m: TgMessage, file: string, at: { key: string; kind: "done" | "extra"; taskId: string }, text: string, warn: (s: string) => Promise<void>) {
  // Avval joy band qilinadi, keyin yuklab olinadi: albomning sekin yuklanayotgan fayli hisobotdan tushib qolmasin
  const mark = `…${file}`;
  await db.repairDraft.createMany({ data: [{ chatId: at.key, kind: at.kind, taskId: at.taskId, photos: [], photoIds: [], updatedAt: new Date() }], skipDuplicates: true });
  const n = await db.$executeRaw`
    UPDATE "RepairDraft" SET "photos" = array_append("photos", ${mark}), "photoIds" = array_append("photoIds", ${file}), "note" = COALESCE(${text || null}, "note"), "updatedAt" = ${new Date()}
    WHERE "chatId" = ${at.key} AND cardinality("photos") < ${MAX_PHOTOS}`;
  if (!n) { await warn(`Ko'pi bilan ${MAX_PHOTOS} ta foto yoki video.`); return null; }
  let stored: string | null = null;
  try { stored = await saveRepairMedia((await downloadFile(rawId(file))).bytes); } catch (e) { console.error("[remont] fayl olinmadi", e instanceof Error ? e.message : e); }
  await (stored
    ? db.$executeRaw`UPDATE "RepairDraft" SET "photos" = array_replace("photos", ${mark}, ${stored}), "updatedAt" = ${new Date()} WHERE "chatId" = ${at.key}`
    : db.$executeRaw`UPDATE "RepairDraft" SET "photos" = array_remove("photos", ${mark}), "photoIds" = array_remove("photoIds", ${file}), "updatedAt" = ${new Date()} WHERE "chatId" = ${at.key}`);
  if (!stored) await warn("Fayl saqlanmadi. Uni oddiy foto yoki video qilib qayta yuboring.");
  if (m.media_group_id) await new Promise((r) => setTimeout(r, ALBUM_WAIT));
  const cur = await db.repairDraft.findUnique({ where: { chatId: at.key } });
  if (!cur?.photos.length || cur.photos.some((p) => p.startsWith("…"))) return null; // qolgan fayl yuklanmoqda — hisobotni o'sha yakunlaydi
  return cur;
}

/** Bot xabariga («Vazifa №12») javob: foto/video — bajarildi, «Bajarilmadi» bosilgandan keyin matn — sababi. Boshqa yozishmaga aralashmaydi. */
async function groupReport(m: TgMessage, chatId: string): Promise<void> {
  const src = m.reply_to_message, file = fileOf(m);
  if (!m.from || !src?.from?.is_bot || src.from.username !== (await botUsername())) return;
  if (src.text?.startsWith(EXTRA)) return groupExtra(m, chatId);
  const no = Number(src.text?.match(/Vazifa №(\d{1,9})/)?.[1]);
  const t = no ? await db.repairTask.findUnique({ where: { no } }) : null;
  if (!t) return;
  const key = groupKey(m.from.id, t.id), text = (m.text ?? m.caption ?? "").trim();
  const reply = (s: string) => sendMessage(chatId, s, { replyTo: m.message_id });
  let d = await db.repairDraft.findUnique({ where: { chatId: key } });
  if (d && Date.now() - d.updatedAt.getTime() > DRAFT_TTL) { await db.repairDraft.deleteMany({ where: { chatId: key } }); d = null; }
  if (!file && !m.document && !d) return; // vazifa ostidagi oddiy suhbat
  // Albomning har fayliga alohida ogohlantirish yozilmaydi
  const warn = async (s: string) => {
    if (m.media_group_id && !(await db.repairNotice.createMany({ data: [{ key: `albom:${chatId}:${m.media_group_id}` }], skipDuplicates: true })).count) return;
    await reply(s);
  };
  if (!OPEN.includes(t.status)) return warn(`Vazifa №${no} bo'yicha hisobot allaqachon yuborilgan.`);
  const me = await employeeByChat(String(m.from.id));
  if (!(await mayReport(me?.id, t.assigneeId))) return warn(`Vazifa №${no} hisobotini mas'ul ustaning o'zi yuboradi.`);

  if (!file) {
    if (d?.kind === "failed" && text.length >= MIN_REASON) return finishGroup(m, t, key, text);
    return warn(d?.kind === "failed" ? `Vazifa №${no}: sababini matn bilan, to'liqroq yozing.` : `Vazifa №${no}: ish fotosi yoki videosini yuboring (fayl emas, oddiy foto yoki video).`);
  }
  if (sizeOf(m) > MAX_MB * 1024 * 1024) return warn(`Video ${MAX_MB} MB dan katta. Qisqaroq (1 daqiqagacha) video yuboring.`);
  const cur = await storeGroupFile(m, file, { key, kind: "done", taskId: t.id }, text, warn);
  if (!cur) return;
  if (cur.kind === "failed" && (cur.note ?? "").length < MIN_REASON) return warn(`Vazifa №${no}: foto olindi. Endi nega bajarilmaganini shu xabarga javob qilib yozing.`);
  await finishGroup(m, t, key, cur.note || "Guruhdan izohsiz yuborildi");
}

const doneText = (no: number, done: boolean) => (done ? `✅ Vazifa №${no} bajarildi. ERP'ga yozildi.` : `❌ Vazifa №${no} bajarilmadi deb ERP'ga yozildi.`);

/** Yozuv o'chirib olinadi — albom fayllari bir vaqtda yetib kelsa ham bitta hisobot ketadi. */
async function finishGroup(m: TgMessage, t: RepairTask, key: string, note: string) {
  const [d] = await db.$queryRaw<{ kind: string; photos: string[]; photoIds: string[] }[]>`DELETE FROM "RepairDraft" WHERE "chatId" = ${key} RETURNING "kind", "photos", "photoIds"`;
  if (!d || !m.from) return;
  const r = await submitReport(t.id, t.assigneeId, { outcome: d.kind === "failed" ? "FAILED" : "DONE", note, photos: d.photos, sender: senderName(m.from) });
  const say = (s: string) => sendMessage(String(m.chat.id), s, { replyTo: m.message_id });
  if ("error" in r) { await say(r.error); return; }
  await sendReport(r.reportId, mediaOf(d));
  await say(doneText(t.no, d.kind !== "failed"));
  await refreshPost(t.id);
}

/** «Bajarildi» / «Bajarilmadi» guruhda bosildi, usta ulanmagan: javob yozish maydoni shu odamga ochiladi. */
async function askInGroup(cb: TgCallback, chatId: string, t: RepairTask, done: boolean) {
  const key = groupKey(cb.from.id, t.id), kind = done ? "done" : "failed";
  const old = await db.repairDraft.findUnique({ where: { chatId: key } });
  const how = done ? "foto yoki video yuboring" : "nega bajarilmaganini yozing";
  if (old?.kind === kind && Date.now() - old.updatedAt.getTime() < 10 * 60_000) { await answerCallback(cb.id, `Vazifa xabariga javob (reply) qilib ${how}`, { alert: true }); return; }
  const data = { kind, taskId: t.id, reportId: null, photos: [], photoIds: [], note: null };
  await db.repairDraft.upsert({ where: { chatId: key }, update: data, create: { chatId: key, ...data } });
  await answerCallback(cb.id);
  await sendMessage(chatId, `${mention(cb.from)}, *Vazifa №${t.no}*: shu xabarga javob qilib ${how}.`, { keyboard: "reply" });
}

/* ───────────── Rejadan tashqari ish ───────────── */

const EXTRA = "➕ Qo'shimcha ish"; // shu so'z bilan boshlangan bot xabariga javob — qo'shimcha ish
const extraKey = (userId: number) => `g:${userId}:extra`;
const mention = (u: TgUser) => `[${(u.first_name ?? "").replace(/[[\]()_*`]/g, "").trim() || "Hurmatli hamkasb"}](tg://user?id=${u.id})`;
const askExtra = (chatId: string, u: TgUser) => sendMessage(chatId, `${EXTRA}. ${mention(u)}, shu xabarga javob qilib video yoki foto yuboring, izohiga nima ish qilinganini yozing.`, { keyboard: "reply" });

/** Bot so'roviga javob: foto/video va nima qilingani (bitta xabarda yoki alohida). Ikkalasi bo'lgach — kim bajargani. */
async function groupExtra(m: TgMessage, chatId: string): Promise<void> {
  if (!m.from) return;
  const key = extraKey(m.from.id), text = (m.text ?? m.caption ?? "").trim(), file = fileOf(m);
  const first = async (kind: string) => !m.media_group_id || (await db.repairNotice.createMany({ data: [{ key: `${kind}:${chatId}:${m.media_group_id}` }], skipDuplicates: true })).count > 0;
  const warn = async (s: string) => { if (await first("albom")) await sendMessage(chatId, `${EXTRA}: ${s}`, { replyTo: m.message_id }); };
  await db.repairDraft.deleteMany({ where: { chatId: key, updatedAt: { lt: new Date(Date.now() - DRAFT_TTL) } } });
  if (sizeOf(m) > MAX_MB * 1024 * 1024) return warn(`video ${MAX_MB} MB dan katta. Qisqaroq (1 daqiqagacha) video yuboring.`);
  let cur;
  if (file) {
    cur = await storeGroupFile(m, file, { key, kind: "extra", taskId: "extra" }, text, warn);
    if (!cur) return;
  } else {
    if (m.document) return warn("fayl emas, oddiy foto yoki video yuboring.");
    if (text.length < MIN_REASON) return text ? warn("nima ish qilinganini to'liqroq yozing.") : undefined;
    cur = await db.repairDraft.upsert({ where: { chatId: key }, update: { note: text }, create: { chatId: key, kind: "extra", taskId: "extra", photos: [], photoIds: [], note: text } });
    if (cur.photos.some((p) => p.startsWith("…"))) return; // fayl yuklanmoqda — davomini o'sha bajaradi
  }
  if (!cur.photos.length) return warn("endi shu xabarga javob qilib foto yoki video yuboring.");
  if ((cur.note ?? "").length < MIN_REASON) return warn("fayl olindi. Endi nima ish qilinganini shu xabarga javob qilib yozing.");
  const [staff, me] = await Promise.all([repairStaff(), employeeByChat(String(m.from.id))]);
  if (me && staff.some((e) => e.id === me.id)) { await finishExtra(key, me.id, chatId, senderName(m.from)); return; }
  if (!staff.length) return warn("remont ustalari topilmadi. Ishni ERP'da «Yangi vazifa» orqali kiriting.");
  if (await first("kim")) await sendMessage(chatId, `${EXTRA}. ${mention(m.from)}, ishni kim bajardi?`, { replyTo: m.message_id, inline: staffButtons(staff) });
}

const staffButtons = (staff: { id: string; fullName: string }[]) => staff.map((e) => [{ text: e.fullName, data: `rm:e:${e.id}` }]);

/** Yozuv o'chirib olinadi — ikki marta bosilsa ham bitta ish yoziladi. `false` — yozuv yo'q. */
async function finishExtra(key: string, employeeId: string, groupId: string | null, sender?: string): Promise<boolean> {
  const [d] = await db.$queryRaw<{ note: string; photos: string[]; photoIds: string[] }[]>`
    DELETE FROM "RepairDraft" WHERE "chatId" = ${key} AND "kind" = 'extra' AND "note" IS NOT NULL AND cardinality("photos") > 0 AND array_to_string("photos", ',') NOT LIKE '%…%' RETURNING "note", "photos", "photoIds"`;
  if (!d) return false;
  const r = await createExtra(employeeId, { note: d.note, photos: d.photos, sender });
  // Guruhga chiqmasa ish baribir saqlangan: xabarni keyingi daqiqada `remontTick` yuboradi
  if (groupId) await postTask(r.taskId, groupId).catch((e) => console.error("[remont] qo'shimcha ish yuborilmadi", e instanceof Error ? e.message : e));
  await sendReport(r.reportId, mediaOf(d));
  return true;
}

/* Shaxsiy chatda qo'shimcha ish */

/** `self` — ish shu xodimning o'ziga yoziladi; bo'sh bo'lsa (bosh mexanik, rahbar) kim bajargani so'raladi. */
async function extraAuthor(chatId: string) {
  const [me, user, staff] = await Promise.all([employeeByChat(chatId), userByChat(chatId), repairStaff()]);
  const viewer = !!user && pathAllowed("/remont", user.role, user.perms);
  return { allowed: !!me || viewer, self: me && (!viewer || staff.some((e) => e.id === me.id)) ? me : null, staff };
}

async function openExtra(chatId: string): Promise<void> {
  if (!(await extraAuthor(chatId)).allowed) {
    await sendMessage(chatId, "Siz bu yerda hali ulanmagansiz. Qo'shimcha ishni «Kunlik remont» guruhida /qoshimcha deb yozib yuboring yoki administratordan ulanish havolasini oling.");
    return;
  }
  const data = { kind: "extra", taskId: "extra", reportId: null, photos: [], photoIds: [], note: null };
  await db.repairDraft.upsert({ where: { chatId }, update: data, create: { chatId, ...data } });
  await sendMessage(chatId, `*${EXTRA}*\n\n🎥 Bajarilgan ishning videosini yoki fotosini yuboring (10 tagacha, video ${MAX_MB} MB gacha).`, { inline: CANCEL });
}

async function submitExtra(chatId: string, note: string): Promise<void> {
  if (note.length < MIN_REASON) { await sendMessage(chatId, "Nima ish qilinganini to'liqroq yozing.", { inline: CANCEL }); return; }
  const n = await db.repairDraft.updateMany({ where: { chatId, kind: "extra" }, data: { note } });
  if (!n.count) return;
  const { allowed, self, staff } = await extraAuthor(chatId);
  if (!allowed) { await sendMessage(chatId, "Siz botga ulanmagansiz. Administratordan ulanish havolasini oling."); return; }
  if (self) { await extraSaved(chatId, await finishExtra(chatId, self.id, await groupOf())); return; }
  if (!staff.length) { await sendMessage(chatId, "Remont ustalari topilmadi. Ishni ERP'da «Yangi vazifa» orqali kiriting."); return; }
  await sendMessage(chatId, `${EXTRA}: ishni kim bajardi?`, { inline: [...staffButtons(staff), ...CANCEL] });
}

const groupOf = async () => (await db.repairSettings.findUnique({ where: { id: "main" }, select: { groupChatId: true } }))?.groupChatId ?? null;
const extraSaved = async (chatId: string, ok: boolean) => { if (ok) await sendMessage(chatId, "✅ Qo'shimcha ish bajarildi. ERP'ga yozildi."); };

/* ───────────── Tugmalar ───────────── */

async function callback(cb: TgCallback): Promise<void> {
  const [, act, id] = (cb.data ?? "").match(/^rm:([pdfarxne]):?(.*)$/) ?? [];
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
  // Tasdiq so'ralgan davrdagi eski xabarlar tugmalari
  if (act === "a") { await answerCallback(cb.id, "Tasdiq endi kerak emas, hisobot o'zi yoziladi"); return; }
  if (act === "r") { await askReturn(cb, chatId, id); return; }

  // Ulangan guruhda usta ulanmagan bo'lsa ham ish to'xtamaydi: hisobotni guruh a'zosi beradi, ismi hisobotda qoladi
  const inGroup = !inPrivate && !!cb.message && (await db.repairSettings.count({ where: { id: "main", groupChatId: String(cb.message.chat.id) } })) > 0;
  if (inPrivate && act === "n") { await answerCallback(cb.id); await openExtra(chatId); return; }
  if (inPrivate && act === "e") {
    const { allowed, self, staff } = await extraAuthor(chatId);
    const who = allowed && !self ? staff.find((e) => e.id === id) : undefined;
    const ok = !!who && await finishExtra(chatId, who.id, await groupOf(), senderName(cb.from));
    await answerCallback(cb.id, ok ? "ERP'ga yozildi" : "Bu ish allaqachon yozilgan yoki bekor qilingan", { alert: !ok });
    await extraSaved(chatId, ok);
    return;
  }
  if (act === "n" || act === "e") {
    if (!inGroup || !cb.message) { await answerCallback(cb.id); return; }
    const groupId = String(cb.message.chat.id);
    if (act === "n") {
      // Har bosishda guruhga yangi so'rov yozilmasin
      const fresh = await db.repairNotice.createMany({ data: [{ key: `extra:${cb.from.id}:${Math.floor(Date.now() / 60_000)}` }], skipDuplicates: true });
      await answerCallback(cb.id, fresh.count ? undefined : "So'rov guruhga yozildi, o'sha xabarga javob qiling");
      if (fresh.count) await askExtra(groupId, cb.from);
      return;
    }
    const who = (await repairStaff()).find((e) => e.id === id);
    const ok = !!who && await finishExtra(extraKey(cb.from.id), who.id, groupId, senderName(cb.from));
    await answerCallback(cb.id, ok ? "ERP'ga yozildi" : "Ustani ishni yuborgan odam tanlaydi yoki ish allaqachon yozilgan", { alert: !ok });
    if (ok) await editMessage(groupId, cb.message.message_id, `${EXTRA}: ${escapeMd(who.fullName)}. ERP'ga yozildi.`, []).catch((e) => console.error("[remont]", e instanceof Error ? e.message : e));
    return;
  }

  const t = await db.repairTask.findUnique({ where: { id }, include: taskInclude });
  if (!t) { await answerCallback(cb.id, "Vazifa topilmadi", { alert: true }); return; }
  const me = await employeeByChat(chatId);
  const viaGroup = me?.id !== t.assigneeId && inGroup && await mayReport(me?.id, t.assigneeId);
  if (me?.id !== t.assigneeId && !viaGroup) {
    await answerCallback(cb.id, me ? `Bu vazifa sizga emas, ${t.assignee.fullName}ga biriktirilgan` : "Siz botga ulanmagansiz. Administratordan ulanish havolasini oling.", { alert: true });
    return;
  }
  if (!OPEN.includes(t.status)) { await answerCallback(cb.id, "Bu vazifa bo'yicha hisobot allaqachon yuborilgan", { alert: true }); return; }

  if (act === "p") {
    const r = await startTask(id, t.assigneeId);
    await answerCallback(cb.id, "ok" in r || t.status === "IN_PROGRESS" ? "Jarayonda deb belgilandi" : r.error);
    if ("ok" in r) await refreshPost(id);
    return;
  }
  if (viaGroup && cb.message) { await askInGroup(cb, String(cb.message.chat.id), t, act === "d"); return; }
  if (inPrivate) { await answerCallback(cb.id); await openDraft(chatId, t.id, act === "d"); return; }
  // Guruhdan shaxsiy chatga: Telegram faqat botning o'z `?start=` havolasini ochishga ruxsat beradi
  const bot = await botUsername();
  await answerCallback(cb.id, undefined, bot ? { url: `https://t.me/${bot}?start=rm_${act}_${id}` } : undefined);
}

async function askReturn(cb: TgCallback, chatId: string, reportId: string) {
  const rep = await db.repairReport.findUnique({ where: { id: reportId }, include: { task: true } });
  const user = await userByChat(chatId);
  if (!rep || !user || !canDecide(user, rep.task.assigneeId)) { await answerCallback(cb.id, "Hisobotni faqat bosh mexanik qaytaradi", { alert: true }); return; }
  if (rep.approved === false || rep.task.status === "CANCELLED") { await answerCallback(cb.id, "Bu hisobot allaqachon qaytarilgan yoki vazifa bekor qilingan", { alert: true }); return; }
  const data = { kind: "return", taskId: rep.taskId, reportId, photos: [], photoIds: [] };
  await db.repairDraft.upsert({ where: { chatId }, update: data, create: { chatId, ...data } });
  await answerCallback(cb.id);
  await sendMessage(chatId, `↩️ Vazifa №${rep.task.no}: nimani qayta ishlash kerak? Sababini yozing.`, { inline: CANCEL });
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
  await sendMessage(chatId, `*Vazifa №${t.no}*\n${escapeMd(t.equipment)} — ${escapeMd(t.title)}\n\n${done ? "📷 Bajarilgan ishning fotosi yoki videosini yuboring, shu bilan vazifa yopiladi. Bir nechta bo'lsa hammasini birga yuboring (10 tagacha)." : "❌ Nega bajarilmadi? Sababini yozing."}`, { inline: CANCEL });
}

async function privateChat(m: TgMessage): Promise<void> {
  const chatId = String(m.chat.id);
  await db.repairChat.createMany({ data: [{ chatId }], skipDuplicates: true });
  const text = (m.text ?? "").trim();

  const deep = text.match(/^\/start\s+rm_([df])_([a-z0-9]+)$/i);
  if (deep) return openDraft(chatId, deep[2], deep[1] === "d");
  const invite = text.match(/^\/start\s+remont_([A-Za-z0-9_-]{16,48})$/);
  if (invite) return linkContact(chatId, invite[1]);
  if (/^\/qoshimcha(@\w+)?$/i.test(text)) return openExtra(chatId);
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
      await sendMessage(chatId, "Avval vazifani tanlang: kerakli vazifa ostidagi «✅ Bajarildi» tugmasini bosing, keyin foto yoki videoni qayta yuboring. Rejada yo'q ish bo'lsa: /qoshimcha");
    }
  }
  await menu(chatId);
}

const HELP = [
  "*Insof Remont Nazorat*", "",
  "1. Vazifalar har kuni 08:00 da «Kunlik remont» guruhiga chiqadi, o'zingiznikini /remont orqali ham ko'rasiz.",
  "2. Avval vazifani tanlab «Bajarildi»ni bosasiz, keyin ish fotosi yoki videosini (20 MB gacha) yuborasiz. «Bajarilmadi» — sababini yozasiz.",
  "3. Foto yoki video kelishi bilan vazifa «Bajarildi» bo'ladi, tasdiq kutilmaydi. Hisobot noto'g'ri bo'lsa, sababi bilan qaytarilishi mumkin.", "4. Bajarilmay qolgan vazifa ertasi kuni ertalab guruhga qayta chiqadi.",
  "5. Rejada yo'q ish qilinsa, /qoshimcha ni bosib video yoki foto va nima qilinganini yuborasiz. Guruhda bo'lsa, bot xabariga javob qilib yuborasiz.", "",
  "Yozilayotgan hisobotni bekor qilish: /bekor",
].join("\n");

const mediaOf = (d: { photos: string[]; photoIds: string[] }) => d.photoIds.map((id, i) => ({ type: id.startsWith(NOTE) ? "video_note" as const : isRepairVideo(d.photos[i] ?? "") ? "video" as const : "photo" as const, id: rawId(id) }));

type Draft = { kind: string; taskId: string; reportId: string | null; photos: string[]; photoIds: string[] };

async function draftInput(m: TgMessage, chatId: string, d: Draft) {
  const text = (m.text ?? "").trim();
  const fileId = fileOf(m);

  const extra = d.kind === "extra";
  if (d.kind === "done" && fileId) {
    if (sizeOf(m) > MAX_MB * 1024 * 1024) { await sendMessage(chatId, `Video ${MAX_MB} MB dan katta. Qisqaroq (1 daqiqagacha) video yuboring.`, { inline: CANCEL }); return; }
    const cur = await storeGroupFile(m, fileId, { key: chatId, kind: "done", taskId: d.taskId }, m.caption?.trim() ?? "", (s) => sendMessage(chatId, s).then(() => {}));
    if (cur) await finish(chatId, cur.note || "Izohsiz yuborildi");
    return;
  }
  if (extra && fileId) {
    if (sizeOf(m) > MAX_MB * 1024 * 1024) { await sendMessage(chatId, `Video ${MAX_MB} MB dan katta. Qisqaroq (1 daqiqagacha) video yuboring.`, { inline: CANCEL }); return; }
    let stored: string | null = null;
    try { stored = await saveRepairMedia((await downloadFile(rawId(fileId))).bytes); } catch (e) { console.error("[remont] fayl olinmadi", e instanceof Error ? e.message : e); }
    if (!stored) { await sendMessage(chatId, "Fayl saqlanmadi. Uni oddiy foto yoki video qilib qayta yuboring."); return; }
    // Albom suratlari parallel keladi: shartli `push` — hech biri yo'qolmaydi, limitdan oshmaydi
    const n = await db.$executeRaw`
      UPDATE "RepairDraft" SET "photos" = array_append("photos", ${stored}), "photoIds" = array_append("photoIds", ${fileId}), "updatedAt" = now()
      WHERE "chatId" = ${chatId} AND "taskId" = ${d.taskId} AND "kind" = ${d.kind} AND cardinality("photos") < ${MAX_PHOTOS}`;
    if (!n) { await sendMessage(chatId, `Ko'pi bilan ${MAX_PHOTOS} ta foto yoki video. Endi izoh yozing.`); return; }
    // Izoh so'rovi bir marta: birinchi suratdan keyin
    const cur = await db.repairDraft.findUnique({ where: { chatId }, select: { photos: true } });
    const caption = m.caption?.trim();
    if (caption && !m.media_group_id) { await submitExtra(chatId, caption); return; }
    if (cur?.photos[0] === stored) await sendMessage(chatId, `${m.photo ? "Foto" : "Video"} qabul qilindi. Yana foto yoki video yuborishingiz mumkin yoki *nima ish qilinganini yozing* — shundan keyin ish ERP'ga yoziladi.`, { inline: CANCEL });
    return;
  }
  if (!text) { await sendMessage(chatId, d.kind === "done" || extra ? (d.photos.length ? "Endi nima ish qilinganini matn bilan yozing." : "Bajarilgan ishning fotosi yoki videosini yuboring (fayl emas, oddiy foto yoki video).") : "Sababini matn bilan yozing.", { inline: CANCEL }); return; }
  if (d.kind === "done" && d.photos.length && !d.photos.some((p) => p.startsWith("…"))) return finish(chatId, text); // yangilanishdan oldin boshlangan hisobot
  if (d.kind === "done" || (extra && !d.photos.length)) { await sendMessage(chatId, extra ? "Avval foto yoki video yuboring, keyin nima qilinganini yozasiz." : "Ishning fotosi yoki videosini yuboring.", { inline: CANCEL }); return; }
  if (extra) return submitExtra(chatId, text);
  if (text.length < MIN_REASON) { await sendMessage(chatId, "Sababini to'liqroq yozing.", { inline: CANCEL }); return; }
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
    const r = await returnReport(d.reportId, user.id, note);
    if ("error" in r) { await sendMessage(chatId, r.error); return; }
    await sendMessage(chatId, `↩️ Vazifa №${t.no} qayta ishlashga yuborildi.`);
    await afterReturn(r.taskId);
    return;
  }
  const me = await employeeByChat(chatId);
  if (!me) { await sendMessage(chatId, "Siz botga ulanmagansiz. Administratordan ulanish havolasini oling."); return; }
  const r = await submitReport(d.taskId, me.id, { outcome: d.kind === "done" ? "DONE" : "FAILED", note, photos: d.photos });
  if ("error" in r) { await sendMessage(chatId, r.error); return; }
  await sendReport(r.reportId, mediaOf(d));
  const t = await db.repairTask.findUniqueOrThrow({ where: { id: d.taskId }, select: { no: true } });
  await sendMessage(chatId, doneText(t.no, d.kind === "done"));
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
  await sendMessage(chatId, `Bugun ochiq vazifangiz yo'q.${next ? ` Keyingisi: ${dateRu(next.date)}, ${escapeMd(next.equipment)}.` : ""}`, { inline: extraButton });
}
