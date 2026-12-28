import type { Prisma, RepairOutcome, RepairStatus, Role } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";
import { effectiveRole } from "@/lib/tenant";

/*
 * Remont nazorati: vazifa → xodim hisoboti (bot) → vazifa darhol yopiladi, tasdiq so'ralmaydi (2026-12-28 qarori).
 * Noto'g'ri hisobotni bosh mexanik yoki rahbar keyin qayta ishlashga yuborishi mumkin.
 * Holat faqat shu fayldagi funksiyalar bilan o'zgaradi (shartli `updateMany`): guruhdagi, shaxsiy chatdagi va vebdagi
 * tugmalar bir vaqtda bosilsa ham bitta natija qoladi.
 */

const TZ = 5 * 3_600_000; // Asia/Tashkent, yozgi vaqt yo'q
/** Toshkent kuni («2027-01-04») va soati — server qaysi mintaqada bo'lishidan qat'i nazar. */
export const tashkentIso = (now = new Date()) => new Date(now.getTime() + TZ).toISOString().slice(0, 10);
export const tashkentHour = (now = new Date()) => new Date(now.getTime() + TZ).getUTCHours();
/** `RepairTask.date` (@db.Date) bilan solishtirish uchun */
export const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const dateToIso = (d: Date) => d.toISOString().slice(0, 10);
export function monthRange(ym: string): { from: Date; to: Date } {
  const [y, m] = ym.split("-").map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 0)) };
}

export const EXTRA_EQUIPMENT = "Qo'shimcha ish";
export const OPEN: RepairStatus[] = ["PLANNED", "IN_PROGRESS"];
export const isOverdue = (t: { status: RepairStatus; date: Date }, today = tashkentIso()) => OPEN.includes(t.status) && dateToIso(t.date) < today;

export const taskInclude = { assignee: { select: { id: true, fullName: true, userId: true } } } satisfies Prisma.RepairTaskInclude;
export type TaskFull = Prisma.RepairTaskGetPayload<{ include: typeof taskInclude }>;

/* ───────────── Kim yozyapti ───────────── */

/** Telegram chat egasi — faol xodim. Direktor bloklagan chat hisobga olinmaydi. */
export async function employeeByChat(chatId: string): Promise<{ id: string; fullName: string } | null> {
  const [acc, contact] = await Promise.all([
    db.telegramAccount.findUnique({ where: { chatId }, select: { isBlocked: true, user: { select: { isActive: true, employee: { select: { id: true, fullName: true, isActive: true } } } } } }),
    db.repairContact.findUnique({ where: { chatId }, select: { employee: { select: { id: true, fullName: true, isActive: true } } } }),
  ]);
  if (acc?.isBlocked) return null;
  const e = contact?.employee ?? (acc?.user?.isActive ? acc.user.employee : null);
  return e?.isActive ? { id: e.id, fullName: e.fullName } : null;
}

/** Usta Telegram'ga ulanganmi. Ulanmagan bo'lsa uning vazifasi bo'yicha guruhdan istalgan a'zo hisobot bera oladi. */
export async function isLinked(employeeId: string): Promise<boolean> {
  return (await db.employee.count({ where: { id: employeeId, OR: [{ repairContact: { chatId: { not: null } } }, { user: { isActive: true, telegram: { some: { isBlocked: false } } } }] } })) > 0;
}

/** Remont botini ochgan chatlar — faqat shularga yozish mumkin. */
export async function startedChats(ids: string[]): Promise<Set<string>> {
  return new Set((await db.repairChat.findMany({ where: { chatId: { in: ids } }, select: { chatId: true } })).map((c) => c.chatId));
}

/** Xodimga xabar yuboriladigan chat: remont havolasi bilan ulangani, bo'lmasa ERP hisobiga ulangani. */
export async function chatOf(employeeId: string): Promise<string | null> {
  const e = await db.employee.findUnique({
    where: { id: employeeId },
    select: { isActive: true, repairContact: { select: { chatId: true } }, user: { select: { isActive: true, telegram: { where: { isBlocked: false }, orderBy: { linkedAt: "desc" }, take: 1, select: { chatId: true } } } } },
  });
  if (!e?.isActive) return null;
  const chat = e.repairContact?.chatId ?? (e.user?.isActive ? e.user.telegram[0]?.chatId : null);
  return chat && (await startedChats([chat])).has(chat) ? chat : null;
}

export type BotUser = { id: string; fullName: string; role: Role; perms: ReturnType<typeof parsePerms>; employeeId: string | null; chatId: string };
const botUserSelect = { chatId: true, user: { select: { id: true, fullName: true, role: true, perms: true, isActive: true, employee: { select: { id: true } } } } } as const;
const allowed = { isBlocked: false, allowedAt: { not: null } } as const;
type AccRow = Prisma.TelegramAccountGetPayload<{ select: typeof botUserSelect }>;
const toUser = (a: AccRow): BotUser | null => a.user?.isActive
  ? { id: a.user.id, fullName: a.user.fullName, role: effectiveRole(a.user.role), perms: parsePerms(a.user.perms), employeeId: a.user.employee?.id ?? null, chatId: a.chatId } : null;

/** Chat egasi — bot admini ruxsat bergan ERP foydalanuvchisi (bosh mexanik, administrator, rahbariyat). */
export async function userByChat(chatId: string): Promise<BotUser | null> {
  const a = await db.telegramAccount.findFirst({ where: { chatId, ...allowed }, select: botUserSelect });
  return a && toUser(a);
}

/** Shu amalga ruxsati bor, ERP botiga ulangan va remont botini ochgan foydalanuvchilar. IT hisobi (SUPERADMIN) kirmaydi. */
export async function usersWith(action: string): Promise<BotUser[]> {
  const rows = await db.telegramAccount.findMany({ where: { ...allowed, user: { isActive: true, role: { not: "SUPERADMIN" } } }, select: botUserSelect });
  const can = rows.map(toUser).filter((u): u is BotUser => !!u && canDo(u, "remont", action));
  const started = await startedChats(can.map((u) => u.chatId));
  return can.filter((u) => started.has(u.chatId));
}

/** Hisobotni qaytara oladimi: o'zinikini o'zi qaytarmaydi (direktordan tashqari). */
export const canDecide = (u: { role: Role; perms?: BotUser["perms"]; employeeId: string | null }, assigneeId: string) =>
  canDo(u, "remont", "approve") && (u.role === "DIRECTOR" || u.employeeId !== assigneeId);

/** Hisobot kimga ma'lumot uchun boradi: bosh mexanik(lar); ulangani bo'lmasa — direktor. */
export async function reviewers(assigneeId: string): Promise<BotUser[]> {
  const all = (await usersWith("approve")).filter((u) => canDecide(u, assigneeId));
  const chiefs = all.filter((u) => u.role !== "DIRECTOR");
  return chiefs.length ? chiefs : all;
}

/* ───────────── Holat o'tishlari ───────────── */

export type Result = { ok: true } | { error: string };

export async function startTask(taskId: string, employeeId: string): Promise<Result> {
  const r = await db.repairTask.updateMany({ where: { id: taskId, assigneeId: employeeId, status: "PLANNED" }, data: { status: "IN_PROGRESS" } });
  return r.count ? { ok: true } : { error: "Vazifa holati allaqachon o'zgargan" };
}

export async function submitReport(taskId: string, employeeId: string, p: { outcome: RepairOutcome; note: string; photos: string[]; sender?: string }): Promise<{ ok: true; reportId: string } | { error: string }> {
  if (!p.note.trim()) return { error: p.outcome === "DONE" ? "Izoh yozilmagan" : "Sabab yozilmagan" };
  if (p.outcome === "DONE" && !p.photos.length) return { error: "Foto yoki video yuborilmagan" };
  return db.$transaction(async (tx) => {
    const now = new Date();
    const r = await tx.repairTask.updateMany({
      where: { id: taskId, assigneeId: employeeId, status: { in: OPEN } },
      data: { status: p.outcome, outcome: p.outcome, returnNote: null, decidedAt: now, decidedById: null },
    });
    if (!r.count) return { error: "Bu vazifa bo'yicha hisobot allaqachon yuborilgan yoki vazifa yopilgan" };
    const rep = await tx.repairReport.create({ data: { taskId, outcome: p.outcome, note: p.note.trim().slice(0, 1000), photos: p.photos, sender: p.sender, approved: true, decidedAt: now } });
    return { ok: true as const, reportId: rep.id };
  });
}

/** Rejadan tashqari ish: vazifa va hisobot birga yaratiladi, darhol bajarilgan bo'ladi. */
export async function createExtra(employeeId: string, p: { note: string; photos: string[]; sender?: string }): Promise<{ taskId: string; reportId: string }> {
  const note = p.note.trim(), now = new Date();
  const t = await db.repairTask.create({
    data: {
      date: isoToDate(tashkentIso()), equipment: EXTRA_EQUIPMENT, title: note.slice(0, 500), assigneeId: employeeId, extra: true, status: "DONE", outcome: "DONE", decidedAt: now,
      reports: { create: { outcome: "DONE", note: note.slice(0, 1000), photos: p.photos, sender: p.sender, approved: true, decidedAt: now } },
    },
    select: { id: true, reports: { select: { id: true } } },
  });
  return { taskId: t.id, reportId: t.reports[0].id };
}

/** Remont ustalari: oxirgi 60 kunda yoki oldinda rejali vazifasi bor faol xodimlar. */
export const repairStaff = () => db.employee.findMany({
  where: { isActive: true, repairTasks: { some: { extra: false, status: { not: "CANCELLED" }, date: { gte: new Date(Date.now() - 60 * 86_400_000) } } } },
  orderBy: { fullName: "asc" }, take: 40, select: { id: true, fullName: true },
});

/** Noto'g'ri hisobotni qaytarish: vazifa yana ochiladi. Ruxsatni chaqiruvchi `canDecide` bilan tekshiradi. */
export async function returnReport(reportId: string, userId: string, note?: string | null): Promise<{ ok: true; taskId: string } | { error: string }> {
  const text = note?.trim().slice(0, 1000) || null;
  if (!text) return { error: "Qaytarish sababini yozing" };
  return db.$transaction(async (tx) => {
    // Qaytarilgan hisobotda `approved = false` — eskisi ikkinchi marta qaytarilmaydi
    const claim = await tx.repairReport.updateMany({
      where: { id: reportId, OR: [{ approved: null }, { approved: true }], task: { status: { in: ["REVIEW", "DONE", "FAILED"] } } },
      data: { approved: false, decidedAt: new Date(), decidedById: userId, decisionNote: text },
    });
    if (!claim.count) return { error: "Bu hisobot allaqachon qaytarilgan" };
    const { taskId, outcome } = await tx.repairReport.findUniqueOrThrow({ where: { id: reportId }, select: { taskId: true, outcome: true } });
    await tx.repairTask.update({ where: { id: taskId }, data: { status: "IN_PROGRESS", outcome: null, returnNote: text, decidedAt: null, decidedById: null } });
    await audit(tx, userId, "STATUS_CHANGE", "RepairTask", taskId, { status: outcome }, { status: "IN_PROGRESS", izoh: text });
    return { ok: true as const, taskId };
  });
}

/** Tasdiq bekor qilinishidan oldin «Tasdiq kutilmoqda»da qolgan hisobotlarni yopish. Qaytaradi: yopilgan vazifalar. */
export async function closePending(): Promise<string[]> {
  const rows = await db.repairReport.findMany({ where: { approved: null, task: { status: "REVIEW" } }, select: { id: true, taskId: true, outcome: true, createdAt: true } });
  const closed: string[] = [];
  for (const r of rows) await db.$transaction(async (tx) => {
    const claim = await tx.repairReport.updateMany({ where: { id: r.id, approved: null }, data: { approved: true, decidedAt: r.createdAt } });
    if (!claim.count) return;
    await tx.repairTask.updateMany({ where: { id: r.taskId, status: "REVIEW" }, data: { status: r.outcome, returnNote: null, decidedAt: r.createdAt } });
    closed.push(r.taskId);
  });
  return closed;
}

/* ───────────── Statistika ───────────── */

export type Stat = { total: number; done: number; failed: number; progress: number; review: number; planned: number; overdue: number; due: number; pct: number | null; /** rejadan tashqari ishlar (total ichida) */ extra: number; /** rejadagidan bajarilgani — foiz shundan */ planDone: number };
export type RepairStats = { all: Stat; byEmployee: (Stat & { name: string })[]; byLine: (Stat & { name: string })[] };

type StatRow = { extra: boolean; status: RepairStatus; date: Date; line: string | null; assigneeId: string; assignee: { fullName: string } };

export function statOf(rows: StatRow[], today = tashkentIso()): Stat {
  const n = (s: RepairStatus) => rows.filter((r) => r.status === s).length;
  // Foiz — kuni kelgan vazifalardan: oy boshida kelajakdagi vazifalar xodim foizini tushirmasin
  // Rejadan tashqari ish foizni ko'tarmaydi ham, tushirmaydi ham
  const plan = rows.filter((r) => !r.extra);
  const due = plan.filter((r) => dateToIso(r.date) <= today || r.status === "DONE" || r.status === "FAILED").length;
  const done = n("DONE"), planDone = plan.filter((r) => r.status === "DONE").length;
  return {
    total: rows.length, done, failed: n("FAILED"), progress: n("IN_PROGRESS"), review: n("REVIEW"), planned: n("PLANNED"),
    overdue: rows.filter((r) => isOverdue(r, today)).length, due, pct: due ? Math.round((planDone / due) * 100) : null, extra: rows.length - plan.length, planDone,
  };
}

/** `from`…`to` (kunlar, ikkalasi ham kiradi). Bekor qilingan vazifalar hisobga olinmaydi. */
export async function repairStats(from: Date, to: Date, now = new Date()): Promise<RepairStats> {
  const today = tashkentIso(now);
  const rows = await db.repairTask.findMany({
    where: { date: { gte: from, lte: to }, status: { not: "CANCELLED" } },
    select: { extra: true, status: true, date: true, line: true, assigneeId: true, assignee: { select: { fullName: true } } },
  });
  const group = (key: (r: StatRow) => string, name: (r: StatRow) => string) => {
    const m = new Map<string, StatRow[]>();
    for (const r of rows) { const k = key(r); const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); }
    return [...m.values()].map((l) => ({ name: name(l[0]), ...statOf(l, today) })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  };
  const line = (r: StatRow) => r.line || (r.extra ? EXTRA_EQUIPMENT : "Yo'nalishsiz");
  return { all: statOf(rows, today), byEmployee: group((r) => r.assigneeId, (r) => r.assignee.fullName), byLine: group(line, line) };
}
