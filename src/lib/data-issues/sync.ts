import type { Prisma } from "@/generated/prisma";
import { audit } from "@/lib/audit";
import type { Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";
import { ISSUE_RULES, answerOf, type IssueRule } from "./kinds";
import { RULES, type Found } from "./rules";

/**
 * Nazorat agenti, 1-bosqich (2026-12-28): topilgan farqlarni `DataIssue` bilan solishtiradi. Hujjatlarning o'ziga TEGMAYDI.
 *  · yangi farq → OPEN; topilmay qolgani → RESOLVED; qaytgani → yana OPEN (o'sha yozuv);
 *  · qiymat o'zgarsa (`hash`) — eski javob bekor, savol yangidan;
 *  · qoida birinchi marta ishlaganda topilgan eski farqlar xabarsiz yoziladi (`notifiedAt` darhol to'ladi).
 */
export const FARQLAR = "/farqlar";
const WINDOW_DAYS = 45;
const DAY = 86_400_000;

export type SyncResult = { found: number; opened: number; resolved: number; errors: string[] };

/** Qoidalarni yugurtiradi (faqat o'qiydi). Bittasi yiqilsa qolganlari ishlaydi — u qoidaning farqlari yopilmaydi. */
export async function collect(now: Date): Promise<{ found: Found[]; done: IssueRule[]; errors: string[] }> {
  const oldest = new Map((await db.dataIssue.groupBy({ by: ["rule"], where: { status: "OPEN" }, _min: { docDate: true } })).map((g) => [g.rule, g._min.docDate]));
  const found: Found[] = [], done: IssueRule[] = [], errors: string[] = [];
  for (const rule of ISSUE_RULES) {
    // Ochiq farq davrdan chiqib ketib «hal bo'ldi» deb yopilib qolmasin — davr eng eski ochiq farqgacha uzayadi
    const min = oldest.get(rule), start = now.getTime() - WINDOW_DAYS * DAY;
    try {
      found.push(...await RULES[rule](new Date(min ? Math.min(min.getTime(), start) : start)));
      done.push(rule);
    } catch (e) {
      console.error(`[farqlar] ${rule}`, e);
      errors.push(rule);
    }
  }
  return { found, done, errors };
}

/** `day` — tungi yugurish kuni (kuniga bitta, boshqa jarayon olgan bo'lsa null qaytadi); berilmasa — qo'lda. */
export async function syncIssues(opts: { now?: Date; day?: Date } = {}): Promise<SyncResult | null> {
  const now = opts.now ?? new Date();
  let run: { id: string };
  try {
    run = await db.dataIssueRun.create({ data: { day: opts.day ?? null, ranAt: now }, select: { id: true } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return null;
    throw e;
  }
  try {
    const { found, done, errors } = await collect(now);
    const users = new Map((await db.user.findMany({ where: { isActive: true, role: { notIn: ["DIRECTOR", "SUPERADMIN"] } }, select: { id: true, role: true, perms: true } }))
      .filter((u) => canDo({ role: u.role, perms: parsePerms(u.perms) }, "farqlar", "answer") && pathAllowed(FARQLAR, u.role, parsePerms(u.perms))).map((u) => [u.id, u]));
    const res = await db.$transaction(async (tx) => {
      // Qo'lda va tungi yugurish ustma-ust tushsa — navbat bilan
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('data-issues'))`;
      const past = new Set((await tx.dataIssueRun.findMany({ where: { id: { not: run.id } }, select: { rules: true }, orderBy: { ranAt: "desc" }, take: 60 })).flatMap((r) => r.rules));
      const old = new Map((await tx.dataIssue.findMany({ where: { rule: { in: done } } })).map((i) => [i.key, i]));
      let opened = 0;
      for (const f of found) {
        const assigneeId = f.people.find((p): p is string => !!p && users.has(p)) ?? null;
        const data = {
          rule: f.rule, kind: f.kind, severity: f.severity, title: f.title, href: f.href, hrefB: f.hrefB ?? null, diffs: f.diffs as unknown as Prisma.InputJsonValue,
          hash: f.hash, docDate: f.docDate, assigneeId, assigneeRole: f.role,
        };
        const was = old.get(f.key);
        if (!was) {
          await tx.dataIssue.create({ data: { key: f.key, ...data, firstSeenAt: now, notifiedAt: past.has(f.rule) ? null : now } });
          opened++;
        } else if (was.status === "RESOLVED" || was.hash !== f.hash) {
          // Javobsiz ochiq farqda qiymat o'zgarsa — savol yangilanadi, xabar takrorlanmaydi
          const again = was.status !== "OPEN" || !!was.answer;
          await tx.dataIssue.update({
            where: { id: was.id },
            data: { ...data, status: "OPEN", answer: null, answeredById: null, answeredAt: null, resolvedAt: null, ...(again ? { notifiedAt: null, firstSeenAt: now } : {}) },
          });
          if (again) opened++;
        } else if (was.status === "OPEN" && (was.assigneeId !== assigneeId || was.title !== f.title || was.href !== f.href || was.hrefB !== data.hrefB || JSON.stringify(was.diffs) !== JSON.stringify(f.diffs))) {
          await tx.dataIssue.update({ where: { id: was.id }, data });
        }
      }
      const keys = new Set(found.map((f) => f.key));
      const gone = [...old.values()].filter((i) => i.status === "OPEN" && !keys.has(i.key)).map((i) => i.id);
      if (gone.length) await tx.dataIssue.updateMany({ where: { id: { in: gone } }, data: { status: "RESOLVED", resolvedAt: now } });
      await tx.dataIssueRun.update({ where: { id: run.id }, data: { rules: done, found: found.length, opened } });
      return { found: found.length, opened, resolved: gone.length, errors };
    }, { timeout: 60_000 });
    return res;
  } catch (e) {
    // Yiqilgan yugurish kunni band qilib qo'ymasin — keyingi urinish qayta tekshiradi
    await db.dataIssueRun.delete({ where: { id: run.id } }).catch(() => {});
    throw e;
  }
}

type Who = Pick<Session, "role" | "perms" | "userId">;
export const seesAll = (s: Who) => canDo(s, "farqlar", "view_all");
/** Xodim — o'ziga biriktirilgani va o'z bo'limining egasiz farqlari; direktor — hammasi. */
export const visibleIssues = (s: Who): Prisma.DataIssueWhereInput => (seesAll(s) ? {} : { OR: [{ assigneeId: s.userId }, { assigneeId: null, assigneeRole: s.role }] });

/** Tugma bosildi. `hash` — ekrandagi qiymatlar izi: savol orada o'zgargan bo'lsa javob yozilmaydi. */
export async function answerIssue(s: Who, id: string, hash: string, key: string): Promise<{ error?: string }> {
  const i = await db.dataIssue.findFirst({ where: { AND: [{ id }, visibleIssues(s)] }, select: { kind: true, answer: true, status: true } });
  if (!i) return { error: "Farq topilmadi" };
  const a = answerOf(i.kind, key);
  if (!a) return { error: "Noto'g'ri javob" };
  return db.$transaction(async (tx) => {
    const status = a.closes ? "IGNORED" as const : "OPEN" as const;
    const u = await tx.dataIssue.updateMany({ where: { id, hash, status: "OPEN", answer: null }, data: { answer: a.key, answeredById: s.userId, answeredAt: new Date(), status } });
    if (!u.count) return { error: "O'zgargan — sahifani yangilang" };
    await audit(tx, s.userId, "STATUS_CHANGE", "DataIssue", id, { status: i.status, answer: null }, { status, answer: a.key });
    return {};
  });
}

/** Javobni qaytarib olish: savol yana ochiladi. */
export async function undoAnswer(s: Who, id: string): Promise<{ error?: string }> {
  const i = await db.dataIssue.findFirst({ where: { AND: [{ id }, visibleIssues(s)] }, select: { answer: true, status: true } });
  if (!i?.answer || i.status === "RESOLVED") return { error: "Javob topilmadi" };
  return db.$transaction(async (tx) => {
    const u = await tx.dataIssue.updateMany({ where: { id, status: i.status, answer: i.answer }, data: { answer: null, answeredById: null, answeredAt: null, status: "OPEN" } });
    if (!u.count) return { error: "O'zgargan — sahifani yangilang" };
    await audit(tx, s.userId, "STATUS_CHANGE", "DataIssue", id, { status: i.status, answer: i.answer }, { status: "OPEN", answer: null });
    return {};
  });
}
