/**
 * QA (C) — Remont nazorati (`lib/remont`): alohida bot oqimi (ulanish, guruh, hisobot, tasdiq, qaytarish, ruxsatlar),
 * 08:00/16:00/18:00/oylik xabarlar bir marta ketishi, Google jadval, statistika.
 * Server kerak emas. Telegram va Google — soxta `fetch`, tashqariga hech narsa ketmaydi.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_remont npx tsx scripts/qa/c-remont.ts
 */
import { rm } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { check, section, done } from "./c-lib";
import { db } from "@/lib/db";
import { repairMediaPath } from "@/lib/uploads";
import { handleRepairUpdate } from "@/lib/remont/bot";
import { isoToDate, repairStats, returnReport, reviewers, submitReport, tashkentHour, tashkentIso } from "@/lib/remont/core";
import { equipmentLines } from "@/lib/remont/post";
import { registerCommands } from "@/lib/remont/tg";
import { remontTick } from "@/lib/remont/watch";
import { parseServiceAccount, sealSheetKey, syncSheet } from "@/lib/remont/sheets";
import type { TgUpdate } from "@/lib/telegram/api";

process.env.INSOF_ENV = ""; // chaqiruvlar pastdagi soxta fetch'ga yetib borsin
process.env.TELEGRAM_BOT_TOKEN = "";
process.env.REMONT_BOT_TOKEN = "222:remont-soxta";
process.env.APP_URL = "https://erp.test";

type Sent = { method: string; body: Record<string, unknown>; token: string };
const sent: Sent[] = [];
const sheet: { path: string; body: Record<string, unknown> }[] = [];
let fail: { method: string; code: number; times: number } | null = null;
let msgId = 100;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/videos/a.mp4")) return new Response(new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom"), ...Array(64).fill(1)]));
  if (url.startsWith("https://api.telegram.org/file/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(64).fill(1)]));
  const tg = url.match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/);
  if (tg) {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (fail?.method === tg[2] && fail.times-- > 0) return json({ ok: false, error_code: fail.code, description: "soxta xato" }, fail.code);
    sent.push({ token: tg[1], method: tg[2], body });
    const result = tg[2] === "getMe" ? { id: 222, username: "remont_test_bot" } : tg[2] === "getFile" ? { file_path: String(body.file_id).startsWith("V") ? "videos/a.mp4" : "photos/a.jpg" } : { message_id: ++msgId };
    return json({ ok: true, result });
  }
  if (url === "https://oauth2.googleapis.com/token") return json({ access_token: "t", expires_in: 3600 });
  if (url.startsWith("https://sheets.googleapis.com/")) {
    sheet.push({ path: url.split("/spreadsheets/")[1], body: init?.body ? JSON.parse(String(init.body)) : {} });
    return json(url.includes("?fields=") ? { sheets: [{ properties: { title: "Sheet1" } }] } : {});
  }
  throw new Error(`Kutilmagan so'rov: ${url}`);
}) as typeof fetch;

const take = () => sent.splice(0);
const texts = (l: Sent[], chat?: number | string) => l.filter((s) => s.method === "sendMessage" && (chat === undefined || String(s.body.chat_id) === String(chat))).map((s) => String(s.body.text));

async function main() {
  const tag = Date.now() % 1_000_000;
  const base = 7_000_000_000 + tag * 10;
  const [chWorker, chOther, chChief, chDir] = [base + 1, base + 2, base + 3, base + 4];
  const GROUP = -(base + 5);
  await db.repairDraft.deleteMany(); await db.repairNotice.deleteMany(); await db.repairTask.deleteMany(); await db.repairSettings.deleteMany();
  await db.telegramAccount.deleteMany({ where: { user: { login: { startsWith: "qa.rm." } } } }); // oldingi yuritishdan qolganlari

  const user = (role: "DIRECTOR" | "MECHANIC", chat: number, name: string) => db.user.create({ data: { login: `qa.rm.${chat}`, passwordHash: "x", fullName: name, role, telegram: { create: { chatId: String(chat), allowedAt: new Date() } } } });
  const dir = await user("DIRECTOR", chDir, "QA Direktor"), chief = await user("MECHANIC", chChief, "QA Bosh mexanik");
  const sample = await db.employee.findFirstOrThrow();
  const emp = (fullName: string, extra = {}) => db.employee.create({ data: { fullName, position: "Slesar", hiredAt: sample.hiredAt, isActive: true, ...extra } });
  const worker = await emp(`QA Ishchi_${tag}`), other = await emp(`QA Boshqa ${tag}`), chiefEmp = await emp(`QA Mexanik ${tag}`, { userId: chief.id });

  let uid = 1;
  const say = (chat: number, text?: string, extra: Record<string, unknown> = {}) => handleRepairUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat: { id: chat, type: "private" }, from: { id: chat, is_bot: false }, text, ...extra } } as TgUpdate);
  const press = (chat: number, data: string, inGroup = true) => handleRepairUpdate({ update_id: uid++, callback_query: { id: `c${uid}`, from: { id: chat, is_bot: false, first_name: "Ali", username: "ali_q" }, data, message: { message_id: 1, date: 0, chat: { id: inGroup ? GROUP : chat, type: inGroup ? "supergroup" : "private" } } } } as TgUpdate);
  const groupSay = (from: number, text: string) => handleRepairUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat: { id: GROUP, type: "supergroup", title: "Kunlik remont" }, from: { id: from, is_bot: false }, text } } as TgUpdate);
  const photo = (id: string, extra = {}) => ({ photo: [{ file_id: `${id}-kichik` }, { file_id: id }], ...extra });

  section("1. Vaqt va ulanish");
  check("Toshkent kuni: UTC 19:30 → ertangi", tashkentIso(new Date("2027-01-04T19:30:00Z")) === "2027-01-05" && tashkentHour(new Date("2027-01-04T03:00:00Z")) === 8);
  await say(chWorker, "/start");
  check("begona odamga faqat ulanish yo'li aytiladi", texts(take(), chWorker)[0]?.includes("ulanmagansiz"));
  const key = `k${tag}`.padEnd(24, "x");
  await db.repairContact.create({ data: { employeeId: worker.id, inviteKey: key } });
  await say(chWorker, `/start remont_${key}`);
  check("havola ishchini uladi", (await db.repairContact.findUnique({ where: { employeeId: worker.id } }))?.chatId === String(chWorker));
  take();
  await say(chOther, `/start remont_${key}`);
  check("havola ikkinchi marta ishlamaydi", texts(take(), chOther)[0]?.includes("eskirgan"));
  await db.repairContact.create({ data: { employeeId: other.id, chatId: String(chOther) } });

  section("2. Guruhni ulash");
  await groupSay(chWorker, "/remont_guruh");
  check("ishchi guruh ulay olmaydi", !(await db.repairSettings.findUnique({ where: { id: "main" } }))?.groupChatId && texts(take(), GROUP).length === 1);
  await groupSay(chDir, "/remont_guruh@remont_test_bot");
  check("direktor ulaydi", (await db.repairSettings.findUnique({ where: { id: "main" } }))?.groupChatId === String(GROUP));
  take();
  await groupSay(chWorker, "salom hammaga");
  check("guruhdagi boshqa yozishmaga javob yo'q", take().length === 0);

  section("3. 08:00 — vazifalar bir marta");
  const today = tashkentIso(), day = isoToDate(today), at = (h: number, iso = today) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + (h - 5) * 3_600_000 + 60_000);
  const mk = (title: string, assigneeId: string, date = day, line = "FBS sexi") => db.repairTask.create({ data: { date, line, equipment: "Press_1", title, assigneeId, createdById: dir.id } });
  const t1 = await mk("Moy *almashtirish*", worker.id), t2 = await mk("Remen", worker.id), t3 = await mk("Podshipnik", other.id), tChief = await mk("Tekshiruv", chiefEmp.id);
  const tomorrow = await mk("Ertangi", worker.id, new Date(day.getTime() + 86_400_000));
  await remontTick(at(7));
  check("07:00 da hech narsa ketmaydi", take().length === 0);
  await remontTick(at(8));
  let out = take();
  check("sarlavha («Qo'shimcha ish» tugmasi bilan) + 4 vazifa, tugmalar bilan", texts(out, GROUP).length === 5 && out.filter((s) => s.body.reply_markup).length === 5 && JSON.stringify(out[0].body.reply_markup).includes("rm:n"), texts(out));
  check("hammasi remont boti tokeni bilan ketdi", out.every((s) => s.token === "222:remont-soxta"));
  check("ertangi vazifa yuborilmadi", (await db.repairTask.findUniqueOrThrow({ where: { id: tomorrow.id } })).postedAt === null);
  await Promise.all([remontTick(at(9)), remontTick(at(9))]);
  check("qayta tekshiruvda takror yo'q", take().length === 0);
  const late = await mk("Kechikkan", other.id);
  fail = { method: "sendMessage", code: 429, times: 1 };
  await remontTick(at(9)); fail = null;
  check("Telegram rad etsa vazifa navbatda qoladi", (await db.repairTask.findUniqueOrThrow({ where: { id: late.id } })).postedAt === null);
  take(); await remontTick(at(9));
  check("keyingi daqiqada yetib boradi", texts(take(), GROUP).length === 1);

  section("4. Hisobot: foto yoki video kelsa bajarildi");
  await press(chOther, `rm:d:${t1.id}`);
  out = take();
  check("begona ishchi hisobot bera olmaydi", out.length === 1 && out[0].body.show_alert === true && (await db.repairDraft.count()) === 0, out);
  await press(chWorker, `rm:p:${t1.id}`);
  check("«Jarayonda» darhol yoziladi, guruh xabari yangilanadi", (await db.repairTask.findUniqueOrThrow({ where: { id: t1.id } })).status === "IN_PROGRESS" && take().some((s) => s.method === "editMessageText"));
  await press(chWorker, `rm:d:${t1.id}`);
  check("guruhdan shaxsiy chatga havola", take().find((x) => x.method === "answerCallbackQuery")?.body.url === `https://t.me/remont_test_bot?start=rm_d_${t1.id}`);
  await say(chOther, `/start rm_d_${t1.id}`);
  check("havolani boshqa ishchi ochsa ham ishlamaydi", (await db.repairDraft.count()) === 0);
  await say(chWorker, `/start rm_d_${t1.id}`);
  await say(chWorker, "izoh fotosiz");
  check("fotosiz matn qabul qilinmaydi", (await db.repairReport.count({ where: { taskId: t1.id } })) === 0);
  take();
  await say(chDir, "/start"); take();
  await Promise.all(["A", "B", "C"].map((x) => say(chWorker, undefined, photo(x, { media_group_id: "g1", ...(x === "B" ? { caption: "Moy almashtirildi" } : {}) }))));
  out = take();
  const r1 = await db.repairReport.findFirstOrThrow({ where: { taskId: t1.id } }), d1 = await db.repairTask.findUniqueOrThrow({ where: { id: t1.id } });
  check("albom kelishi bilan «Bajarildi»: tasdiqsiz, bitta hisobot, 3 foto", (await db.repairReport.count({ where: { taskId: t1.id } })) === 1 && r1.photos.length === 3 && r1.note === "Moy almashtirildi" && r1.approved === true && d1.status === "DONE" && !!d1.decidedAt && d1.decidedById === null, { r1, d1 });
  check("ishchiga bitta javob, guruh xabari «Bajarildi»", texts(out, chWorker).length === 1 && texts(out, chWorker)[0].includes("bajarildi") && out.some((s) => s.method === "editMessageText" && String(s.body.text).includes("✅ Bajarildi")), texts(out));
  const toDir = out.filter((s) => s.method === "sendMessage" && String(s.body.chat_id) === String(chDir));
  check("bosh mexanik botni ochmagan — nusxasi direktorga boradi, tasdiq so'ralmaydi", toDir.length === 1 && !toDir[0].body.reply_markup && texts(out, chChief).length === 0 && out.some((s) => s.method === "sendMediaGroup"), toDir);
  await say(chChief, "/start"); take();
  check("bosh mexanik ochgach — faqat unga", (await reviewers(worker.id)).map((u) => u.id).join() === chief.id);
  await press(chChief, `rm:a:${r1.id}`, false);
  check("eski «Tasdiqlash» tugmasi hech narsani buzmaydi", take().length === 1 && (await db.repairTask.findUniqueOrThrow({ where: { id: t1.id } })).status === "DONE");
  await press(chWorker, `rm:r:${r1.id}`, false);
  check("ishchi hisobotni qaytara olmaydi", (await db.repairDraft.count({ where: { chatId: String(chWorker) } })) === 0);
  await press(chChief, `rm:r:${r1.id}`, false);
  take(); await say(chChief, "Filtr ham almashsin"); out = take();
  const back = await db.repairTask.findUniqueOrThrow({ where: { id: t1.id } });
  check("noto'g'ri hisobot qaytarildi: «Jarayonda», sababi ishchiga bordi", back.status === "IN_PROGRESS" && back.decidedAt === null && back.returnNote === "Filtr ham almashsin" && texts(out, chWorker)[0]?.includes("Filtr ham almashsin"));
  check("qaytarilgan hisobot ikkinchi marta qaytarilmaydi", "error" in (await returnReport(r1.id, dir.id, "yana")) && "error" in (await returnReport(r1.id, dir.id, " ")));
  await press(chWorker, `rm:d:${t1.id}`, false); take();
  await say(chWorker, undefined, { video_note: { file_id: "VN1", duration: 4, file_size: 1000 } }); out = take();
  const r2 = await db.repairReport.findFirstOrThrow({ where: { taskId: t1.id, approved: true } });
  check("dumaloq video qabul qilinadi va vazifa yopiladi", r2.photos.length === 1 && r2.photos[0].endsWith(".mp4") && (await db.repairTask.findUniqueOrThrow({ where: { id: t1.id } })).status === "DONE" && out.some((s) => s.method === "getFile" && s.body.file_id === "VN1") && out.some((s) => s.method === "sendVideoNote" && s.body.video_note === "VN1"), { r2, m: out.map((s) => s.method) });
  const tOld = await mk("Eski tasdiq", worker.id);
  await db.repairTask.update({ where: { id: tOld.id }, data: { status: "REVIEW", outcome: "DONE", postedAt: new Date(), reports: { create: { outcome: "DONE", note: "eski", photos: ["rm-1-a.jpg"] } } } });
  await remontTick(at(9));
  const old1 = await db.repairTask.findUniqueOrThrow({ where: { id: tOld.id }, include: { reports: true } });
  check("tasdiq kutib qolgan eski hisobot o'zi yopiladi", old1.status === "DONE" && old1.reports[0].approved === true && !!old1.decidedAt);
  await db.repairTask.delete({ where: { id: tOld.id } }); take();

  section("4a. Video isbot, avval vazifa tanlanadi");
  await Promise.all(["A", "B"].map((x) => say(chOther, undefined, photo(x, { media_group_id: "g2" }))));
  out = take();
  check("vazifa tanlanmagan foto saqlanmaydi, eslatma bitta", texts(out, chOther).filter((t) => t.includes("Avval vazifani tanlang")).length === 1 && !out.some((s) => s.method === "getFile") && texts(out, chOther).some((t) => t.includes("Podshipnik")), texts(out));
  const tv = await mk("Video ish", other.id);
  await press(chOther, `rm:d:${tv.id}`, false); take();
  await say(chOther, undefined, { video: { file_id: "Vkatta", file_size: 21 * 1024 * 1024 } });
  out = take();
  check("20 MB dan katta video rad etiladi", texts(out, chOther)[0]?.includes("20 MB") && !out.some((s) => s.method === "getFile"));
  await Promise.all([say(chOther, undefined, { video: { file_id: "V1", file_size: 5_000_000 }, media_group_id: "g3" }), say(chOther, undefined, photo("E", { media_group_id: "g3" }))]); out = take();
  const rv = await db.repairReport.findFirstOrThrow({ where: { taskId: tv.id } });
  const album = out.find((s) => s.method === "sendMediaGroup")?.body.media as { type: string; media: string }[];
  check("video va foto tanlangan vazifaga yozildi, bosh mexanikka turi bilan bordi", rv.photos.length === 2 && rv.photos.some((p) => p.endsWith(".mp4")) && album?.map((x) => `${x.type}:${x.media}`).sort().join() === "photo:E,video:V1", { rv, album });
  for (const p of rv.photos) await rm(repairMediaPath(p)!, { force: true });
  await db.repairTask.delete({ where: { id: tv.id } });

  section("4b. Usta ulanmagan: hisobot guruhdan");
  const free = await emp(`QA Ulanmagan ${tag}`), chAny = base + 6;
  const re = (from: number, no: number, extra: Record<string, unknown>, bot = "remont_test_bot") => handleRepairUpdate({ update_id: uid++, message: { message_id: ++uid, date: 0, chat: { id: GROUP, type: "supergroup" }, from: { id: from, is_bot: false, first_name: "Ali", username: "ali_q" }, reply_to_message: { message_id: 5, date: 0, chat: { id: GROUP, type: "supergroup" }, from: { id: 222, is_bot: true, username: bot }, text: `🔧 Vazifa №${no}\n…` }, ...extra } } as TgUpdate);
  const g1 = await mk("Guruh ishi", free.id), g2 = await mk("Guruh rad", free.id);
  await remontTick(at(9));
  check("ulanmagan ustaning vazifasi guruhga chiqadi", texts(take(), GROUP).filter((t) => t.includes("Guruh ishi") || t.includes("Guruh rad")).length === 2);
  await re(chAny, g1.no, { text: "bugun qilamiz" }); await re(chAny, g1.no, photo("Z"), "boshqa_bot"); await groupSay(chAny, "oddiy gap");
  check("oddiy suhbat va boshqa botga javobga aralashmaydi", take().filter((s) => s.method !== "getMe").length === 0 && (await db.repairReport.count({ where: { taskId: g1.id } })) === 0);
  await re(chAny, t3.no, photo("Y"));
  check("ulangan ustaning vazifasini guruhda boshqasi yopa olmaydi", (await db.repairReport.count({ where: { taskId: t3.id } })) === 0 && texts(take(), GROUP)[0]?.includes("ustaning o'zi"));
  await press(chAny, `rm:p:${g1.id}`);
  check("«Jarayonda»ni guruh a'zosi bosadi", (await db.repairTask.findUniqueOrThrow({ where: { id: g1.id } })).status === "IN_PROGRESS");
  await press(chAny, `rm:d:${g1.id}`); take(); await press(chAny, `rm:d:${g1.id}`); out = take();
  check("qayta bosilsa guruhga takror so'rov yozilmaydi", texts(out, GROUP).length === 0 && out.some((s) => s.body.show_alert === true));
  await Promise.all([re(chAny, g1.no, photo("G1", { media_group_id: "g9", caption: "Boltlar qotirildi" })), re(chAny, g1.no, { video: { file_id: "V2", file_size: 1000 }, media_group_id: "g9" }), re(chAny, g1.no, photo("G3", { media_group_id: "g9" }))]);
  out = take();
  const gr = await db.repairReport.findMany({ where: { taskId: g1.id } });
  check("albom bitta hisobot: 3 fayl, izoh, yuboruvchi", gr.length === 1 && gr[0].photos.length === 3 && !gr[0].photos.some((p) => p.startsWith("…")) && gr[0].note === "Boltlar qotirildi" && gr[0].sender === "Ali (@ali_q)", gr);
  check("guruhga bitta javob, bosh mexanikka yuboruvchi ismi bilan", texts(out, GROUP).filter((t) => t.includes("ERP'ga yozildi")).length === 1 && texts(out, chChief).some((t) => t.includes("Yubordi: Ali")), texts(out));
  await re(chAny, g1.no, photo("K"));
  check("yuborilgan vazifaga ikkinchi hisobot yozilmaydi", (await db.repairReport.count({ where: { taskId: g1.id } })) === 1); take();
  await press(chChief, `rm:r:${gr[0].id}`, false); await say(chChief, "Yana bitta bolt bo'sh");
  check("qaytarilgani guruhda aytiladi", texts(take(), GROUP).some((t) => t.includes("Yana bitta bolt")));
  await re(chAny, g1.no, { video_note: { file_id: "VN2", duration: 4 } }); out = take();
  const again = await db.repairReport.findFirstOrThrow({ where: { taskId: g1.id, approved: true } });
  check("guruhda dumaloq video-javob: tugmasiz, izohsiz ham «Bajarildi»", again.photos.length === 1 && again.note.includes("izohsiz") && texts(out, GROUP)[0]?.includes("bajarildi") && ((await db.repairTask.findUniqueOrThrow({ where: { id: g1.id } })).status === "DONE"), texts(out));
  await press(chAny, `rm:f:${g2.id}`); await re(chAny, g2.no, { text: "Ehtiyot qism kelmadi" });
  const gf = await db.repairReport.findFirstOrThrow({ where: { taskId: g2.id } });
  check("«Bajarilmadi» sababi guruhdan yoziladi", gf.outcome === "FAILED" && gf.note === "Ehtiyot qism kelmadi" && (await db.repairDraft.count({ where: { chatId: { startsWith: "g:" } } })) === 0);
  for (const p of (await db.repairReport.findMany({ where: { taskId: g1.id } })).flatMap((r) => r.photos)) await rm(repairMediaPath(p)!, { force: true });
  await db.repairTask.deleteMany({ where: { id: { in: [g1.id, g2.id] } } }); take();

  section("4c. Uskuna raqamlanadi, rejadan tashqari ish");
  check("uskunalar raqamlanadi", equipmentLines("Boltlar,xodovoy mexanizm, kabel_troslari") === "\n1. Boltlar\n2. xodovoy mexanizm\n3. kabel\\_troslari", equipmentLines("Boltlar,xodovoy mexanizm, kabel_troslari"));
  check("bitta uskuna, qavs va kasr bo'linmaydi", equipmentLines("Press") === " Press" && equipmentLines("Press (katta, kichik)") === " Press (katta, kichik)" && equipmentLines("Nasos 0,5 kVt") === " Nasos 0,5 kVt");
  const reX = (from: number, extra: Record<string, unknown>, src = "➕ Qo'shimcha ish. Ali, shu xabarga javob qilib…") => handleRepairUpdate({ update_id: uid++, message: { message_id: ++uid, date: 0, chat: { id: GROUP, type: "supergroup" }, from: { id: from, is_bot: false, first_name: "Ali", username: "ali_q" }, reply_to_message: { message_id: 6, date: 0, chat: { id: GROUP, type: "supergroup" }, from: { id: 222, is_bot: true, username: "remont_test_bot" }, text: src }, ...extra } } as TgUpdate);
  const extras = () => db.repairTask.findMany({ where: { extra: true }, include: { reports: true }, orderBy: { no: "asc" } });
  await press(chAny, "rm:n"); await press(chAny, "rm:n"); await groupSay(chAny, "/qoshimcha@remont_test_bot"); out = take();
  check("tugma va /qoshimcha javob so'raydi, tugma takrori yozilmaydi", texts(out, GROUP).length === 2 && texts(out, GROUP).every((t) => t.startsWith("➕ Qo'shimcha ish")), texts(out));
  await Promise.all(["X1", "X2"].map((x, i) => reX(chAny, photo(x, { media_group_id: "gx", ...(i ? { caption: "Darvoza motori almashtirildi" } : {}) })))); out = take();
  const ask = out.filter((s) => (s.body.reply_markup as { inline_keyboard?: { callback_data: string }[][] })?.inline_keyboard?.flat().some((b) => b.callback_data.startsWith("rm:e:")));
  check("albom + izoh: kim bajargani bir marta so'raladi, hali yozilmaydi", ask.length === 1 && (await extras()).length === 0, texts(out));
  await press(chChief, `rm:e:${worker.id}`);
  check("ustani boshqa odam tanlay olmaydi", (await extras()).length === 0); take();
  await Promise.all([press(chAny, `rm:e:${worker.id}`), press(chAny, `rm:e:${worker.id}`)]); out = take();
  const x1 = (await extras())[0];
  check("ikki marta bosilsa ham bitta ish: 2 foto, bajarilgan, yuboruvchi", (await extras()).length === 1 && x1.status === "DONE" && x1.assigneeId === worker.id && x1.title === "Darvoza motori almashtirildi" && x1.reports[0].photos.length === 2 && x1.reports[0].sender === "Ali (@ali_q)" && x1.createdById === null, x1);
  check("guruhga chiqadi, bosh mexanikka boradi", texts(out, GROUP).filter((t) => t.includes("qo'shimcha ish") && t.includes("Darvoza motori")).length === 1 && texts(out, chChief).some((t) => t.includes("Darvoza motori")), texts(out));
  await reX(chAny, { text: "Shlang ulandi" }); await reX(chAny, photo("X3"), "➕ Qo'shimcha ish: endi shu xabarga javob qilib foto…"); take();
  await press(chAny, `rm:e:${other.id}`);
  check("matn va foto alohida yuborilsa ham yoziladi", (await extras()).some((x) => x.title === "Shlang ulandi" && x.assigneeId === other.id));
  await reX(chWorker, photo("X4", { caption: "Moy quyildi" }));
  check("ulangan usta yuborsa savolsiz o'ziga yoziladi", (await extras()).some((x) => x.title === "Moy quyildi" && x.assigneeId === worker.id));

  // Shaxsiy chat
  const before = (await extras()).length;
  await say(chAny, "/qoshimcha");
  check("ulanmagan odamga guruh yo'li aytiladi, yozuv ochilmaydi", texts(take(), chAny)[0]?.includes("guruhida /qoshimcha") && (await db.repairDraft.count({ where: { chatId: String(chAny) } })) === 0);
  await say(chWorker, "/qoshimcha"); await say(chWorker, "Avval matn");
  check("videosiz qo'shimcha ish yozilmaydi", (await extras()).length === before); take();
  await say(chWorker, undefined, { video: { file_id: "V7", file_size: 1000 } });
  check("video olingach nima qilingani so'raladi", texts(take(), chWorker)[0]?.includes("nima ish qilinganini"));
  await Promise.all([say(chWorker, "Nasos qopqog'i payvandlandi"), say(chWorker, "Nasos qopqog'i payvandlandi")]); out = take();
  const p1 = (await extras()).filter((x) => x.title.startsWith("Nasos"));
  check("usta shaxsiy chatdan: bitta ish, o'ziga, bajarilgan, video bilan", p1.length === 1 && p1[0].assigneeId === worker.id && p1[0].status === "DONE" && p1[0].reports[0].photos.length === 1 && p1[0].reports[0].sender === null, p1);
  check("guruhga va bosh mexanikka boradi", texts(out, GROUP).some((t) => t.includes("Nasos")) && texts(out, chChief).some((t) => t.includes("Nasos")) && out.some((s) => s.method.startsWith("send") && JSON.stringify(s.body).includes("V7")), texts(out));
  await press(chDir, "rm:n", false); await say(chDir, undefined, { video: { file_id: "V8", file_size: 1000 }, caption: "Tom yopildi" }); out = take();
  check("rahbardan kim bajargani so'raladi", texts(out, chDir).some((t) => t.includes("kim bajardi")) && !(await extras()).some((x) => x.title === "Tom yopildi"), texts(out));
  await press(chDir, `rm:e:${other.id}`, false); await press(chDir, `rm:e:${other.id}`, false); take();
  const p2 = (await extras()).filter((x) => x.title === "Tom yopildi");
  check("tanlangan ustaga bir marta yoziladi", p2.length === 1 && p2[0].assigneeId === other.id && !!p2[0].reports[0].sender, p2);
  await say(chWorker, "/qoshimcha"); await say(chWorker, "/bekor");
  check("/bekor qo'shimcha ishni ham bekor qiladi", (await db.repairDraft.count({ where: { chatId: String(chWorker) } })) === 0); take();
  await registerCommands(); out = take();
  const cmds = (s?: Sent) => (s?.body.commands as { command: string }[] | undefined)?.map((c) => c.command);
  check("«/» ro'yxatida qoshimcha bor, guruhda faqat u", cmds(out.find((s) => !s.body.scope))?.includes("qoshimcha") === true && cmds(out.find((s) => (s.body.scope as { type?: string })?.type === "all_group_chats"))?.join() === "qoshimcha", out);

  const sx = await repairStats(day, day), px = sx.all;
  check("jami ichida ko'rinadi, foizga kirmaydi", px.extra === 5 && px.done === px.planDone + 5 && px.pct === Math.round((px.planDone / px.due) * 100), px);
  take(); await remontTick(at(9));
  check("qo'shimcha ish guruhga takror chiqmaydi", texts(take(), GROUP).length === 0);
  for (const p of (await extras()).flatMap((x) => x.reports).flatMap((r) => r.photos)) await rm(repairMediaPath(p)!, { force: true });
  await db.repairTask.deleteMany({ where: { extra: true } }); take();

  section("5. «Bajarilmadi» va o'z vazifasi");
  await press(chWorker, `rm:f:${t2.id}`, false);
  await say(chWorker, "yo");
  check("juda qisqa sabab o'tmaydi", (await db.repairReport.count({ where: { taskId: t2.id } })) === 0);
  await say(chWorker, "Ehtiyot qism yo'q");
  const r3 = await db.repairReport.findFirstOrThrow({ where: { taskId: t2.id } });
  check("sabab bilan darhol «Bajarilmadi»", r3.outcome === "FAILED" && (await db.repairTask.findUniqueOrThrow({ where: { id: t2.id } })).status === "FAILED");
  check("sababsiz/fotosiz hisobot yadroda ham rad", "error" in (await submitReport(t3.id, other.id, { outcome: "FAILED", note: " ", photos: [] })) && "error" in (await submitReport(t3.id, other.id, { outcome: "DONE", note: "ok", photos: [] })));
  take(); await press(chChief, `rm:f:${tChief.id}`, false); await say(chChief, "Vaqt yetmadi"); out = take();
  const rc = await db.repairReport.findFirstOrThrow({ where: { taskId: tChief.id } });
  await press(chChief, `rm:r:${rc.id}`, false);
  check("bosh mexanikning o'z vazifasi direktorga boradi, o'zi qaytara olmaydi", texts(out, chDir).length === 1 && (await db.repairDraft.count({ where: { chatId: String(chChief) } })) === 0);

  section("6. 16:00, 18:00 va oylik");
  const old = await mk("Kechagi", other.id, new Date(day.getTime() - 86_400_000), "Beton uzeli");
  take(); await remontTick(at(9)); out = take();
  check("kechadan qolgan vazifa guruhga belgi bilan chiqadi", texts(out, GROUP).length === 1 && texts(out, GROUP)[0].includes("Kechagi") && texts(out, GROUP)[0].includes("Oldingi kundan qolgan"), texts(out));
  // Ishchi botni hali ochmagan holat: chat ma'lum, lekin /start yo'q
  await db.repairChat.delete({ where: { chatId: String(chOther) } });
  take(); await remontTick(at(16)); out = take();
  check("16:00 eslatma guruhga, faqat ochiq vazifalar", texts(out, GROUP).length === 1 && texts(out, GROUP)[0].includes("Podshipnik") && !texts(out, GROUP)[0].includes("Remen"), texts(out));
  check("botni ochmagan ishchiga yozilmaydi", texts(out, chOther).length === 0);
  await say(chOther, "/start"); take();
  await remontTick(at(17)); out = take();
  check("botni ochgach eslatma unga ham boradi, guruhga takror yo'q", texts(out, GROUP).length === 0 && texts(out, chOther).length === 1, texts(out));
  await remontTick(at(18)); out = take();
  check("18:00 hisobot: guruh, bosh mexanik, direktor", texts(out, GROUP).length === 1 && texts(out, chChief).length === 1 && texts(out, chDir).length === 1 && texts(out, GROUP)[0].includes("Kunlik remont hisoboti"), texts(out));
  await remontTick(at(19));
  check("19:00 da takror yo'q", take().length === 0);
  const tmr = new Date(day.getTime() + 86_400_000).toISOString().slice(0, 10);
  await remontTick(at(7, tmr));
  check("ertasi 07:00 da hech narsa ketmaydi", take().length === 0);
  await Promise.all([remontTick(at(8, tmr)), remontTick(at(8, tmr))]); await remontTick(at(9, tmr)); out = take();
  const g = texts(out, GROUP);
  check("ertasi 08:00: yangi vazifa + qolgan 3 ta bir martadan, sarlavhada soni", g.filter((t) => t.includes("Vazifa №")).length === 4 && g.some((t) => t.includes("Bugungi vazifalar: 1 ta") && t.includes("Oldingi kunlardan qolgan: 3 ta")), g);
  check("bajarilgan va tekshiruvdagi vazifa qayta chiqmaydi", !g.some((t) => t.includes("Remen") || t.includes("Moy") || t.includes("Tekshiruv")));
  check("eski xabar tugmalari olinadi", out.filter((s) => s.method === "editMessageText" && String(s.body.text).includes("qayta chiqarildi")).length === 3);
  const [y, m] = today.split("-").map(Number), next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  await remontTick(at(8, next));
  check("keyingi oy 1-sanasida oylik statistika", texts(take(), GROUP).filter((t) => t.includes("Oylik remont statistikasi")).length === 1);

  section("7. Statistika");
  const st = await repairStats(day, day);
  check("kunlik sonlar", st.all.total === 5 && st.all.done === 1 && st.all.failed === 2 && st.all.review === 0 && st.all.planned === 2 && st.all.pct === 20, st.all);
  const st2 = await repairStats(new Date(day.getTime() - 86_400_000), day);
  check("muddati o'tgan va yo'nalish kesimi", st2.all.overdue === 1 && st2.byLine.some((l) => l.name === "Beton uzeli" && l.overdue === 1), st2.byLine);

  section("8. Google jadval");
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const cred = parseServiceAccount(JSON.stringify({ type: "service_account", client_email: "x@y.iam.gserviceaccount.com", private_key: pem }));
  check("xizmat hisobi fayli o'qiladi, begona fayl — yo'q", !!cred && parseServiceAccount("{}") === null);
  const sealed = sealSheetKey(pem);
  check("kalit bazada ochiq turmaydi", !sealed.includes("PRIVATE KEY"));
  await db.repairSettings.update({ where: { id: "main" }, data: { sheetId: "a".repeat(30), sheetEmail: cred!.email, sheetKey: sealed } });
  sheet.length = 0;
  const res = await syncSheet(new Date());
  const upd = sheet.find((s) => s.path.endsWith("values:batchUpdate"))?.body as { valueInputOption: string; data: { values: unknown[][] }[] };
  const row = upd?.data[0].values.find((r) => r[0] === t1.no);
  check("varaqlar ochildi va qator to'liq", res.ok && sheet.some((s) => s.path.endsWith(":batchUpdate")) && upd.valueInputOption === "RAW" && row?.[5] === "Bajarildi" && String(row?.[6]).includes("https://erp.test/remont/surat/rm-") && row?.[8] === "" && !!row?.[9], { res, row });
  sheet.length = 0; await syncSheet(new Date());
  check("o'zgarish bo'lmasa so'rov ketmaydi", sheet.length === 0);
  await db.repairTask.update({ where: { id: old.id }, data: { line: "Yangi" } }); await syncSheet(new Date());
  check("o'zgargach yana yoziladi", sheet.length > 0);

  for (const r of await db.repairReport.findMany({ select: { photos: true } })) for (const p of r.photos) await rm(repairMediaPath(p)!, { force: true });
  await db.$disconnect();
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
