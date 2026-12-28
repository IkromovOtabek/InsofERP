import { db } from "@/lib/db";
import { tashkentDay, tashkentHour } from "@/lib/nazorat/checks";
import { notifyUsers } from "@/lib/notify";
import { publicOrigin } from "@/lib/public-url";
import { BOT_ALLOWED } from "@/lib/telegram/access";
import { botEnabled, sendMessage } from "@/lib/telegram/api";
import { pathAllowed } from "@/lib/nav";
import { parsePerms } from "@/lib/perms-parse";
import { FARQLAR, syncIssues } from "./sync";

/**
 * Nazorat agenti jadvali (Toshkent vaqti): 02:00 dan keyin — tekshiruv, 08:30 dan keyin — har mas'ulga BITTA qisqa xabar.
 * Takrorlanmaslik bazada: `DataIssueRun.day` unique (tekshiruv), `sentAt` shartli yangilash (xabar). `instrumentation.ts` dan.
 */
export const CHECK_HOUR = 2;
export const SEND_AT_MIN = 8 * 60 + 30;
/** Server kunduzi uzoq o'chiq turgan bo'lsa, xabar kechasi ketmasin */
const SEND_UNTIL_MIN = 20 * 60;
const TZ_MIN = 5 * 60;

const minuteOfDay = (d: Date) => (Math.floor(d.getTime() / 60_000) + TZ_MIN) % 1440;

export async function dataIssuesTick(now: Date = new Date()): Promise<{ opened: number | null; sent: number }> {
  const day = tashkentDay(now);
  let opened: number | null = null;
  let run = await db.dataIssueRun.findUnique({ where: { day }, select: { id: true, sentAt: true, rules: true } });
  if (!run && tashkentHour(now) >= CHECK_HOUR) {
    opened = (await syncIssues({ now, day }))?.opened ?? null;
    run = await db.dataIssueRun.findUnique({ where: { day }, select: { id: true, sentAt: true, rules: true } });
  }
  const m = minuteOfDay(now);
  // `rules` bo'sh — tekshiruv boshqa jarayonda hali ketyapti
  if (!run || run.sentAt || !run.rules.length || m < SEND_AT_MIN || m >= SEND_UNTIL_MIN) return { opened, sent: 0 };
  const u = await db.dataIssueRun.updateMany({ where: { id: run.id, sentAt: null }, data: { sentAt: now } });
  return { opened, sent: u.count ? await sendDigest(now) : 0 };
}

/** Xabari ketmagan ochiq farqlar mas'ullarga: xodimga bitta xabar. Qaytaradi — xabar olgan xodimlar soni. */
export async function sendDigest(now: Date): Promise<number> {
  const issues = await db.dataIssue.findMany({ where: { status: "OPEN", answer: null, notifiedAt: null }, select: { id: true, assigneeId: true, assigneeRole: true } });
  if (!issues.length) return 0;
  const users = (await db.user.findMany({ where: { isActive: true }, select: { id: true, role: true, perms: true } })).filter((u) => pathAllowed(FARQLAR, u.role, parsePerms(u.perms)));
  const count = new Map<string, number>();
  for (const i of issues) {
    const to = i.assigneeId ? users.filter((u) => u.id === i.assigneeId) : users.filter((u) => u.role === i.assigneeRole);
    // Bo'limda javob beradigan xodim yo'q — savol direktorga
    for (const u of to.length ? to : users.filter((x) => x.role === "DIRECTOR")) count.set(u.id, (count.get(u.id) ?? 0) + 1);
  }
  const origin = await publicOrigin().then((o) => o.origin).catch(() => "");
  const chats = botEnabled() ? await db.telegramAccount.findMany({ where: { ...BOT_ALLOWED, userId: { in: [...count.keys()] } }, orderBy: { linkedAt: "desc" }, select: { userId: true, chatId: true } }) : [];
  for (const [userId, n] of count) {
    const title = `${n} ta farq bor`;
    await notifyUsers([userId], { type: "DATA_ISSUES", title, body: "Javob bering", link: { key: "farqlar", id: "" } }).catch((e) => console.error("[farqlar] xabar", e));
    const chat = chats.find((c) => c.userId === userId);
    if (chat) await sendMessage(chat.chatId, `${title}\n${origin}${FARQLAR}`).catch((e) => console.error("[farqlar] telegram", e));
  }
  await db.dataIssue.updateMany({ where: { id: { in: issues.map((i) => i.id) } }, data: { notifiedAt: now } });
  return count.size;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startDataIssuesWatch(intervalMs = 5 * 60_000) {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    dataIssuesTick().then((r) => { if (r.opened !== null || r.sent) console.log(`[farqlar] yangi: ${r.opened ?? 0}, xabar: ${r.sent} xodim`); })
      .catch((e) => console.error("[farqlar]", e)).finally(() => { running = false; });
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 120_000).unref?.();
}
