import { db } from "@/lib/db";
import { ROLE_LABELS } from "@/lib/nav";
import { audit } from "@/lib/audit";
import { answerCallback, editMessage, sendMessage, type InlineButton, type TgCallback } from "./api";

/*
 * Botdan foydalanish ruxsati.
 *
 * Admin — botda birinchi bo'lib /start bosgan (hisobi ulangan) faol DIREKTOR. U har bir ulangan xodimga
 * «Ruxsat berish» / «Rad etish» bilan botni ochadi; ruxsat olgan xodim o'z lavozimi (roli va ruxsatlari) bo'yicha
 * ishlaydi — hisobot va bildirishnomalar rol ruxsati bilan cheklanadi (`reports-menu.ts`, `canDo`).
 * Ruxsatsiz xodimga faqat kirish va parol tiklash kodlari keladi (`notify.ts` → `linkedChatId`).
 */

/** Bot xabarlari (hisobot, eslatma, bildirishnoma) yuboriladigan chatlar sharti — `telegramAccount.findMany` where'iga qo'shiladi */
export const BOT_ALLOWED = { isBlocked: false, allowedAt: { not: null } } as const;

const isDirector = (u: { role: string; isActive: boolean } | null | undefined) => !!u && u.isActive && u.role === "DIRECTOR";

/** Joriy admin (userId) — admin bo'lgan login nofaol yoki direktor bo'lmay qolgan bo'lsa, admin yo'q hisoblanadi */
export async function botAdminId(): Promise<string | null> {
  const st = await db.companySettings.findUnique({ where: { id: "main" }, select: { tgBotAdminId: true } });
  if (!st?.tgBotAdminId) return null;
  const u = await db.user.findUnique({ where: { id: st.tgBotAdminId }, select: { role: true, isActive: true } });
  return isDirector(u) ? st.tgBotAdminId : null;
}

/** Adminning ulangan chati */
async function adminChat(): Promise<{ userId: string; chatId: string } | null> {
  const id = await botAdminId();
  if (!id) return null;
  const acc = await db.telegramAccount.findFirst({ where: { userId: id, isBlocked: false }, orderBy: { linkedAt: "desc" }, select: { chatId: true } });
  return acc ? { userId: id, chatId: acc.chatId } : null;
}

type Account = { id: string; chatId: string; userId: string | null; allowedAt: Date | null; requestedAt: Date | null; firstName: string | null; username: string | null };
type User = { id: string; fullName: string; role: string; isActive: boolean };

const who = (u: User, a: Pick<Account, "username" | "firstName">) =>
  `${u.fullName} — ${ROLE_LABELS[u.role as keyof typeof ROLE_LABELS] ?? u.role}${a.username ? ` · @${a.username}` : a.firstName ? ` · ${a.firstName}` : ""}`;

/**
 * Ulangan xodim botga yozganda chaqiriladi. `true` — botdan foydalanishi mumkin.
 * Admin yo'q bo'lsa va yozgan direktor bo'lsa — u admin bo'ladi (shartli yangilash: ikki direktor bir vaqtda bossa ham bittasi).
 * Ruxsati yo'q xodim uchun adminga so'rov yuboriladi (sutkada bir martadan ko'p emas).
 */
export async function ensureBotAccess(account: Account, user: User, chatId: number): Promise<boolean> {
  if (account.allowedAt) return true;

  let admin = await botAdminId();
  if (!admin && isDirector(user)) {
    await db.companySettings.upsert({ where: { id: "main" }, update: {}, create: { id: "main" } });
    // Eski (nofaol/direktor bo'lmagan) admin ham almashtiriladi
    const cur = await db.companySettings.findUnique({ where: { id: "main" }, select: { tgBotAdminId: true } });
    const claim = await db.companySettings.updateMany({ where: { id: "main", tgBotAdminId: cur?.tgBotAdminId ?? null }, data: { tgBotAdminId: user.id } });
    if (claim.count) {
      await db.telegramAccount.update({ where: { id: account.id }, data: { allowedAt: new Date(), allowedById: user.id } });
      await audit(db, user.id, "UPDATE", "CompanySettings", "main", { tgBotAdminId: cur?.tgBotAdminId ?? null }, { tgBotAdminId: user.id, sabab: "botda birinchi /start bosgan direktor" });
      await sendMessage(chatId, [
        "*Siz bot adminisiz.*",
        "",
        "Botdan qaysi xodimlar foydalanishini siz tanlaysiz: xodim botga ulanganda shu yerga so'rov keladi — «Ruxsat berish» yoki «Rad etish».",
        "Ruxsat olgan xodim o'z lavozimi bo'yicha ishlaydi: faqat o'z bo'limiga ruxsat etilgan hisobot va xabarlarni ko'radi.",
        "",
        "Ro'yxat va ruxsatni olib qo'yish: /xodimlar",
      ].join("\n"));
      await requestPending(); // admin paydo bo'lguncha kutib qolgan so'rovlar
      return true;
    }
    admin = await botAdminId();
  }
  if (admin === user.id) {
    await db.telegramAccount.update({ where: { id: account.id }, data: { allowedAt: new Date(), allowedById: user.id } });
    return true;
  }

  const fresh = account.requestedAt && Date.now() - account.requestedAt.getTime() < 24 * 3600_000;
  if (!fresh) await requestAccess(account, user);
  await sendMessage(chatId, admin
    ? "Botdan foydalanish uchun ruxsat kerak. So'rov bot adminiga (direktorga) yuborildi — ruxsat berilgach shu yerga xabar keladi.\n\nKirish va parol tiklash kodlari ruxsatsiz ham keladi."
    : "Botdan foydalanish uchun ruxsat kerak. Bot admini hali tayinlanmagan — direktor botga /start bosgach, so'rovingiz unga yuboriladi.\n\nKirish va parol tiklash kodlari ruxsatsiz ham keladi.");
  return false;
}

const decisionRows = (accountId: string): InlineButton[][] => [[
  { text: "Ruxsat berish", data: `ba:${accountId}` },
  { text: "Rad etish", data: `bd:${accountId}` },
]];

/** Adminga so'rov. Admin chati yo'q bo'lsa — keyin (`requestPending`) yuboriladi */
async function requestAccess(account: Account, user: User): Promise<void> {
  const admin = await adminChat();
  if (!admin) return;
  try {
    await sendMessage(Number(admin.chatId), `*Botdan foydalanish so'rovi*\n${who(user, account)}\n\nRuxsat berilsa — o'z lavozimi bo'yicha hisobot va xabarlarni oladi.`, { inline: decisionRows(account.id) });
    await db.telegramAccount.update({ where: { id: account.id }, data: { requestedAt: new Date() } });
  } catch (e) {
    console.error("[telegram][access] so'rov", e instanceof Error ? e.message : e);
  }
}

/** Admin endi paydo bo'ldi — ulangan, lekin ruxsati yo'q xodimlarning so'rovlari unga yuboriladi */
async function requestPending(): Promise<void> {
  const rows = await db.telegramAccount.findMany({
    where: { userId: { not: null }, isBlocked: false, allowedAt: null, user: { isActive: true } },
    include: { user: true }, orderBy: { linkedAt: "asc" }, take: 30,
  });
  for (const r of rows) if (r.user) await requestAccess(r, r.user);
}

/** Admin tugmalari: `ba:` ruxsat, `bd:` rad, `bx:` ruxsatni olib qo'yish. `true` — callback shu yerga tegishli edi */
export async function handleAccessCallback(cb: TgCallback): Promise<boolean> {
  const data = cb.data ?? "";
  const m = data.match(/^b([adx]):(.+)$/);
  if (!m) return false;
  const chatId = cb.message?.chat.id;
  const admin = await adminChat();
  if (typeof chatId !== "number" || !admin || admin.chatId !== String(chatId)) { await answerCallback(cb.id, "Faqat bot admini"); return true; }

  const [, act, accountId] = m;
  const acc = await db.telegramAccount.findUnique({ where: { id: accountId }, include: { user: true } });
  if (!acc?.user) { await answerCallback(cb.id, "Xodim botdan uzilgan"); return true; }
  if (acc.user.id === admin.userId) { await answerCallback(cb.id, "O'zingizning ruxsatingiz o'zgarmaydi"); return true; }

  const allow = act === "a";
  const before = acc.allowedAt;
  // Shartli yangilash: ikki marta bosilsa takror xabar ketmasin
  const r = await db.telegramAccount.updateMany({
    where: { id: acc.id, allowedAt: allow ? null : { not: null } },
    data: allow ? { allowedAt: new Date(), allowedById: admin.userId } : { allowedAt: null, allowedById: null, requestedAt: act === "d" ? new Date() : null },
  });
  const line = who(acc.user, acc);
  if (r.count) {
    await audit(db, admin.userId, "UPDATE", "TelegramAccount", acc.id, { allowedAt: before }, { ruxsat: allow, xodim: acc.user.fullName, kanal: "telegram-bot" });
    await sendMessage(Number(acc.chatId), allow
      ? `*Ruxsat berildi.* Bot sizning lavozimingiz bo'yicha ishlaydi (${ROLE_LABELS[acc.user.role]}).\n\nHisobotlar: /hisobot · Yordam: /yordam`
      : act === "x"
        ? "Bot admini botdan foydalanish ruxsatingizni olib qo'ydi. Kirish va parol kodlari avvalgidek keladi."
        : "Bot admini botdan foydalanish so'rovingizni rad etdi. Kirish va parol kodlari avvalgidek keladi.").catch(() => {});
  }
  await answerCallback(cb.id, r.count ? (allow ? "Ruxsat berildi" : act === "x" ? "Ruxsat olindi" : "Rad etildi") : "Holat allaqachon o'zgargan");
  const fromList = (cb.message?.text ?? "").startsWith("Botdan foydalanuvchilar");
  if (cb.message && act !== "x" && !fromList) {
    await editMessage(chatId, cb.message.message_id, `*Botdan foydalanish so'rovi*\n${line}\n\n${allow ? "Ruxsat berildi" : "Rad etildi"}`);
  } else if (cb.message) {
    const l = await staffList();
    await editMessage(chatId, cb.message.message_id, l.text, l.rows);
  }
  return true;
}

/** /xodimlar — admin uchun ulangan xodimlar va ruxsat holati */
async function staffList(): Promise<{ text: string; rows: InlineButton[][] }> {
  const admin = await botAdminId();
  const accs = await db.telegramAccount.findMany({
    where: { userId: { not: null }, isBlocked: false, user: { isActive: true } },
    include: { user: true }, orderBy: [{ allowedAt: { sort: "desc", nulls: "last" } }, { linkedAt: "desc" }], take: 40,
  });
  const allowed = accs.filter((a) => a.allowedAt);
  const waiting = accs.filter((a) => !a.allowedAt);
  const text = [
    "*Botdan foydalanuvchilar*",
    allowed.length ? allowed.map((a) => `• ${who(a.user!, a)}${a.userId === admin ? " (admin)" : ""}`).join("\n") : "— hali yo'q",
    "",
    `*Ruxsat kutayotganlar:* ${waiting.length}`,
    waiting.length ? waiting.map((a) => `• ${who(a.user!, a)}`).join("\n") : "",
    "",
    "Tugma bilan ruxsat beriladi yoki olib qo'yiladi.",
  ].filter((s, i, arr) => s !== "" || arr[i - 1] !== "").join("\n");
  const rows: InlineButton[][] = [
    ...waiting.slice(0, 20).map((a) => [{ text: `+ ${a.user!.fullName}`.slice(0, 60), data: `ba:${a.id}` }]),
    ...allowed.filter((a) => a.userId !== admin).slice(0, 20).map((a) => [{ text: `− ${a.user!.fullName}`.slice(0, 60), data: `bx:${a.id}` }]),
  ];
  return { text, rows };
}

export async function sendStaffList(chatId: number, userId: string): Promise<void> {
  if ((await botAdminId()) !== userId) { await sendMessage(chatId, "Bu buyruq faqat bot admini (direktor) uchun."); return; }
  const l = await staffList();
  await sendMessage(chatId, l.text, { inline: l.rows });
}
