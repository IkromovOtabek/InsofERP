import Anthropic from "@anthropic-ai/sdk";
import { Prisma, type Role } from "@/generated/prisma";
import { db } from "@/lib/db";
import { isTestMode } from "@/lib/test-mode";
import { ROLE_LABELS } from "@/lib/nav";
import { ENTITY } from "@/lib/mobile/director";
import { tashkentDay, tashkentHour } from "@/lib/nazorat/checks";
import type { CallAi } from "@/lib/crm/call-ai";

/**
 * Xodimlar bahosi (Tahlil → Xodimlar). Har xodim uchun oxirgi 7 kun faktlari kod bilan yig'iladi:
 *   kirishlar (veb · ECO ilova · ERP mobil), faol kunlar, sahifalar, amallar (`AuditLog`, bo'lim bo'yicha), CRM aloqalari va
 *   vazifalari, qo'ng'iroqlar (gaplashuv) va AI operator bahosi (`CrmCall.aiResult.operatorScore`), haydovchida — yetkazilgan reyslar.
 * Formula (0–100): faol kunlar 40 + ish hajmi 35 (shu rol medianasiga nisbatan) + vazifa intizomi 15 + operator muomalasi 10
 *   (qo'ng'iroq tahlili bo'lmasa — uning ulushi ish hajmiga).
 * AI agent (Claude) faktlar va formulaga qarab 1–10 baho va «nima uchun» izohini qo'yadi; kalit yo'q yoki xato — formula/10 va kod izohi.
 * Avtomatik: har soatda (07:00–22:00 Toshkent, `startStaffRatingWatch`) va sahifa ochilganda eskirgan bo'lsa — `StaffRating`
 * (kun + xodim unique; shu kunniki yangilanadi, `createdAt` = oxirgi baholash vaqti).
 */

/** Avto-baholash oynasi (Toshkent soati) va oraliq */
export const STAFF_RATING_FROM = 7;
export const STAFF_RATING_TO = 22;
export const STAFF_RATING_EVERY_MIN = 60;
const DAY = 86_400_000;
const WINDOW = 7;
const MODEL = "claude-sonnet-5-5";
/** Baholanmaydigan rollar: direktor (baholovchi) va IT */
const SKIP_ROLES: Role[] = ["DIRECTOR", "SUPERADMIN"];

const EXTRA_ENTITY: Record<string, string> = {
  CrmContact: "CRM aloqa", CrmTask: "CRM vazifa", CrmDeal: "sdelka", CrmNote: "CRM izoh", CustomerCrm: "mijoz holati",
  RealizationEntry: "realizatsiya", RealizationLine: "realizatsiya qatori", LogisticsEntry: "logistika yozuvi", LogisticsTx: "logistika kassasi",
  Tabel: "tabel", Waybill: "nakladnoy", AdvanceSheet: "avans varag'i", AdvanceLine: "avans qatori", CashCategory: "kassa manbasi",
  HrCallLog: "HR qo'ng'iroq", PayrollRun: "oylik hisobi", OrderItem: "zayavka qatori", CashTransfer: "perekit", BrigadeSheet: "brigada varag'i",
  Team: "komanda", Brigade: "brigada", OpeningBalance: "boshlang'ich qoldiq", PeriodClose: "oy yopish", CashImport: "kassa importi",
};
const entityLabel = (e: string) => EXTRA_ENTITY[e] ?? ENTITY[e] ?? e;

export type StaffFacts = {
  from: string; to: string; workDays: number;
  role: Role; roleLabel: string;
  logins: { web: number; eco: number; mobile: number };
  /** Faol kunlar (yyyy-mm-dd, Toshkent) */
  days: string[];
  pages: number;
  actions: number;
  actionsBy: { label: string; n: number }[];
  /** Ish birliklari = amallar + gaplashilgan qo'ng'iroqlar + yetkazilgan reyslar; shu rolning medianasi */
  units: number; roleMedian: number;
  lastSeen: string | null;
  crm: { contacts: number; tasksDone: number; tasksOverdue: number; calls: number; talkMin: number } | null;
  operator: { analyzed: number; avg: number; tips: string[]; calls: { id: string; score: number; summary: string; at: string }[] } | null;
  trips: number | null;
  parts: { presence: number; volume: number; discipline: number; operator: number | null };
};

const iso = (d: Date) => new Date(d.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
const r2 = (v: number) => Math.round(v * 100) / 100;
function median(xs: number[]): number {
  const a = xs.filter((x) => x > 0).sort((p, q) => p - q);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

type Staff = { id: string; fullName: string; role: Role };

/** `day` (Toshkent kuni) bilan tugaydigan 7 kunlik oyna faktlari — baholanadigan barcha faol xodimlar uchun */
export async function collectStaffFacts(day: Date = new Date()): Promise<{ staff: Staff[]; facts: Map<string, StaffFacts>; formula: Map<string, number> }> {
  const end = new Date(tashkentDay(day).getTime() + DAY);
  const from = new Date(end.getTime() - WINDOW * DAY);
  const to = new Date(Math.min(end.getTime(), Date.now()));
  const staff = await db.user.findMany({ where: { isActive: true, role: { notIn: SKIP_ROLES } }, select: { id: true, fullName: true, role: true }, orderBy: { fullName: "asc" } });
  const ids = staff.map((u) => u.id);
  const empty = { staff, facts: new Map<string, StaffFacts>(), formula: new Map<string, number>() };
  if (!ids.length) return empty;

  let workDays = 0;
  for (let t = from.getTime(); t < to.getTime(); t += DAY) if (new Date(t + 5 * 3_600_000).getUTCDay() !== 0) workDays++;
  workDays = Math.max(1, workDays);

  const [logins, pages, dayRows, lastRows, audits, contacts, done, overdue, calls, emps] = await Promise.all([
    db.visitLog.findMany({ where: { userId: { in: ids }, kind: "LOGIN", superadmin: false, createdAt: { gte: from, lt: end } }, select: { userId: true, method: true, device: true } }),
    db.visitLog.groupBy({ by: ["userId"], where: { userId: { in: ids }, kind: "PAGE", superadmin: false, createdAt: { gte: from, lt: end } }, _count: { _all: true } }),
    db.$queryRaw<{ userId: string; d: string }[]>`
      SELECT "userId", to_char("createdAt" + interval '5 hours', 'YYYY-MM-DD') AS d FROM (
        SELECT "userId", "createdAt" FROM "VisitLog" WHERE "createdAt" >= ${from} AND "createdAt" < ${end} AND superadmin = false AND "userId" = ANY(${ids})
        UNION ALL
        SELECT "userId", "createdAt" FROM "AuditLog" WHERE "createdAt" >= ${from} AND "createdAt" < ${end} AND "userId" = ANY(${ids})
      ) x GROUP BY 1, 2`,
    db.$queryRaw<{ userId: string; last: Date }[]>`
      SELECT "userId", max(last) AS last FROM (
        SELECT "userId", max("createdAt") AS last FROM "VisitLog" WHERE superadmin = false AND "userId" = ANY(${ids}) AND "createdAt" < ${end} GROUP BY 1
        UNION ALL
        SELECT "userId", max("createdAt") AS last FROM "AuditLog" WHERE "userId" = ANY(${ids}) AND "createdAt" < ${end} GROUP BY 1
      ) x GROUP BY 1`,
    db.auditLog.groupBy({ by: ["userId", "entity"], where: { userId: { in: ids }, action: { not: "VIEW" }, createdAt: { gte: from, lt: end } }, _count: { _all: true } }),
    db.crmContact.groupBy({ by: ["userId"], where: { userId: { in: ids }, cancelledAt: null, createdAt: { gte: from, lt: end } }, _count: { _all: true } }),
    db.crmTask.groupBy({ by: ["doneById"], where: { doneById: { in: ids }, doneAt: { gte: from, lt: end } }, _count: { _all: true } }),
    db.crmTask.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: ids }, doneAt: null, cancelledAt: null, dueAt: { lt: to } }, _count: { _all: true } }),
    db.crmCall.findMany({
      where: { userId: { in: ids }, startedAt: { gte: from, lt: end }, direction: { not: "INTERNAL" } },
      select: { id: true, userId: true, talkSec: true, startedAt: true, aiStatus: true, aiResult: true }, orderBy: { startedAt: "desc" },
    }),
    db.employee.findMany({ where: { userId: { in: ids } }, select: { id: true, userId: true } }),
  ]);
  const delivered = emps.length
    ? await db.trip.groupBy({ by: ["driverId"], where: { driverId: { in: emps.map((e) => e.id) }, status: "DELIVERED", deliveredAt: { gte: from, lt: end } }, _count: { _all: true } })
    : [];
  const empOf = new Map(emps.map((e) => [e.id, e.userId!]));
  const tripsOf = new Map<string, number>();
  for (const t of delivered) { const u = empOf.get(t.driverId); if (u) tripsOf.set(u, (tripsOf.get(u) ?? 0) + t._count._all); }

  const count = <K extends string>(rows: ({ _count: { _all: number } } & Record<K, string | null>)[], key: K) => {
    const m = new Map<string, number>();
    for (const r of rows) if (r[key]) m.set(r[key] as string, (m.get(r[key] as string) ?? 0) + r._count._all);
    return m;
  };
  const pagesOf = count(pages, "userId"), contactsOf = count(contacts, "userId"), doneOf = count(done, "doneById"), overdueOf = count(overdue, "assigneeId");
  const daysOf = new Map<string, string[]>();
  for (const r of dayRows) daysOf.set(r.userId, [...(daysOf.get(r.userId) ?? []), r.d].sort());
  const lastOf = new Map(lastRows.map((r) => [r.userId, r.last]));
  const auditOf = new Map<string, { entity: string; n: number }[]>();
  for (const a of audits) auditOf.set(a.userId, [...(auditOf.get(a.userId) ?? []), { entity: a.entity, n: a._count._all }]);
  const loginOf = new Map<string, StaffFacts["logins"]>();
  for (const l of logins) {
    const o = loginOf.get(l.userId) ?? { web: 0, eco: 0, mobile: 0 };
    if (l.method === "eco") o.eco++;
    else if (l.device === "app" || l.method?.startsWith("mobil")) o.mobile++;
    else o.web++;
    loginOf.set(l.userId, o);
  }
  const callsOf = new Map<string, typeof calls>();
  for (const c of calls) if (c.userId) callsOf.set(c.userId, [...(callsOf.get(c.userId) ?? []), c]);

  // Ish birliklari va rol medianasi
  const unitsOf = new Map<string, number>();
  for (const u of staff) {
    const actions = (auditOf.get(u.id) ?? []).reduce((s, a) => s + a.n, 0);
    const talked = (callsOf.get(u.id) ?? []).filter((c) => c.talkSec > 0).length;
    unitsOf.set(u.id, actions + talked + (tripsOf.get(u.id) ?? 0));
  }
  const medOf = new Map<Role, number>();
  for (const role of new Set(staff.map((u) => u.role))) medOf.set(role, median(staff.filter((u) => u.role === role).map((u) => unitsOf.get(u.id) ?? 0)));

  const facts = new Map<string, StaffFacts>();
  const formula = new Map<string, number>();
  for (const u of staff) {
    const days = daysOf.get(u.id) ?? [];
    const audit = (auditOf.get(u.id) ?? []).sort((a, b) => b.n - a.n);
    const actions = audit.reduce((s, a) => s + a.n, 0);
    const byLabel = new Map<string, number>();
    for (const a of audit) byLabel.set(entityLabel(a.entity), (byLabel.get(entityLabel(a.entity)) ?? 0) + a.n);
    const cs = callsOf.get(u.id) ?? [];
    const scored = cs.flatMap((c) => {
      const ai = c.aiStatus === "DONE" ? (c.aiResult as unknown as CallAi | null) : null;
      return ai && typeof ai.operatorScore === "number" ? [{ c, ai }] : [];
    });
    const tasksDone = doneOf.get(u.id) ?? 0, tasksOverdue = overdueOf.get(u.id) ?? 0, contactsN = contactsOf.get(u.id) ?? 0;
    const hasCrm = cs.length > 0 || tasksDone + tasksOverdue + contactsN > 0;
    const units = unitsOf.get(u.id) ?? 0, med = medOf.get(u.role) ?? 0;
    const presence = Math.min(1, days.length / workDays);
    const volume = med > 0 ? Math.min(1, units / med) : presence;
    const discipline = tasksDone + tasksOverdue ? tasksDone / (tasksDone + tasksOverdue) : 1;
    const opAvg = scored.length ? scored.reduce((s, x) => s + x.ai.operatorScore, 0) / scored.length : null;
    const operator = opAvg == null ? null : opAvg / 10;
    const f = Math.round(100 * (0.4 * presence + (operator == null ? 0.45 : 0.35) * volume + 0.15 * discipline + (operator == null ? 0 : 0.1 * operator)));

    const tips = [...new Set(scored.flatMap((x) => x.ai.operatorTips ?? []))].slice(0, 4);
    const last = lastOf.get(u.id);
    facts.set(u.id, {
      from: iso(from), to: iso(new Date(end.getTime() - DAY)), workDays,
      role: u.role, roleLabel: ROLE_LABELS[u.role] ?? u.role,
      logins: loginOf.get(u.id) ?? { web: 0, eco: 0, mobile: 0 },
      days, pages: pagesOf.get(u.id) ?? 0, actions,
      actionsBy: [...byLabel].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 10),
      units, roleMedian: r2(med),
      lastSeen: last ? new Date(last).toISOString() : null,
      crm: hasCrm ? { contacts: contactsN, tasksDone, tasksOverdue, calls: cs.length, talkMin: Math.round(cs.reduce((s, c) => s + c.talkSec, 0) / 60) } : null,
      operator: opAvg == null ? null : {
        analyzed: scored.length, avg: r2(opAvg), tips,
        calls: scored.slice(0, 12).map(({ c, ai }) => ({ id: c.id, score: ai.operatorScore, summary: String(ai.summary ?? "").slice(0, 240), at: c.startedAt.toISOString() })),
      },
      trips: tripsOf.has(u.id) || u.role === "DRIVER" ? tripsOf.get(u.id) ?? 0 : null,
      parts: { presence: r2(presence), volume: r2(volume), discipline: r2(discipline), operator: operator == null ? null : r2(operator) },
    });
    formula.set(u.id, f);
  }
  return { staff, facts, formula };
}

/** Formula → 1–10 */
export const formulaScore = (f: number) => Math.min(10, Math.max(1, Math.round(f / 10)));

/** AI bo'lmasa — faktlardan qisqa izoh */
export function codeNote(f: StaffFacts): string {
  const logins = f.logins.web + f.logins.eco + f.logins.mobile;
  const parts = [`${f.workDays} ish kunidan ${f.days.length} kun faol`, logins ? `${logins} marta kirdi` : "tizimga kirmadi"];
  if (f.actions) parts.push(`${f.actions} amal${f.actionsBy[0] ? ` (asosan ${f.actionsBy[0].label})` : ""}`);
  if (f.trips != null) parts.push(`${f.trips} reys yetkazdi`);
  if (f.crm?.tasksOverdue) parts.push(`${f.crm.tasksOverdue} vazifa muddati o'tgan`);
  if (f.operator) parts.push(`muomala bahosi ${f.operator.avg}/10`);
  return `${parts.join(", ")}.`;
}

/* ───────────── AI agent ───────────── */

const SCHEMA = {
  type: "object",
  properties: {
    ratings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          score: { type: "integer", description: "1–10: xodim tizimda o'z ishini qanchalik qilyapti" },
          note: { type: "string", description: "1–2 jumla: bahoning sababi — aniq faktlar (sonlar) bilan, o'zbekcha lotin" },
        },
        required: ["id", "score", "note"],
        additionalProperties: false,
      },
    },
  },
  required: ["ratings"],
  additionalProperties: false,
} as const;

const SYSTEM = `Sen beton zavodi direktorining yordamchisisan. Har xodim Insof ERP (veb, mobil) yoki Insof ECO (haydovchi ilovasi) ga kirib o'z ishini qilyaptimi — shunga 1–10 baho qo'yasan.
Har xodim uchun oxirgi 7 kun faktlari beriladi: faol kunlar / ish kunlari, kirishlar (veb, ECO, mobil), amallar soni va turlari, shu rol medianasi (units / roleMedian), CRM aloqa va vazifalari (muddati o'tgani), qo'ng'iroqlar va AI operator muomala bahosi (1–10), haydovchida yetkazilgan reyslar, hamda kod formulasi (0–100).
Qoidalar: rolga qarab bahola — har rolning ishi har xil (haydovchi uchun ECO kirishi va reyslar, operator uchun qo'ng'iroq va muomala, buxgalter uchun kassa yozuvlari). Formula — asosiy mo'ljal, undan 2 balldan ko'p uzoqlashma; faqat aniq sabab bo'lsa (masalan, amallar ko'p, lekin muomala past).
Umuman kirmagan xodim — 1–2. Izohda aniq raqam ayt («7 kundan 2 kun kirdi, 3 ta zayavka», «muomala bahosi 4/10 — e'tirozlarga javob bermagan»). O'ylab topma, faqat faktlarga tayan. JSON sxemasi bo'yicha qaytar.`;

type AiRating = { id: string; score: number; note: string };

async function aiRate(staff: Staff[], facts: Map<string, StaffFacts>, formula: Map<string, number>): Promise<Map<string, AiRating>> {
  const out = new Map<string, AiRating>();
  if (isTestMode() || !process.env.ANTHROPIC_API_KEY || !staff.length) return out;
  const client = new Anthropic();
  for (let i = 0; i < staff.length; i += 30) {
    const chunk = staff.slice(i, i + 30);
    const payload = chunk.map((u) => {
      const f = facts.get(u.id)!;
      return {
        id: u.id, name: u.fullName, role: f.roleLabel, formula: formula.get(u.id),
        activeDays: `${f.days.length}/${f.workDays}`, logins: f.logins, pages: f.pages, actions: f.actions, actionsBy: f.actionsBy.slice(0, 6),
        units: f.units, roleMedian: f.roleMedian, crm: f.crm, trips: f.trips,
        operator: f.operator ? { analyzed: f.operator.analyzed, avg: f.operator.avg, tips: f.operator.tips } : null,
        lastSeen: f.lastSeen,
      };
    });
    try {
      const res = await client.messages.create({
        model: process.env.STAFF_AI_MODEL || MODEL,
        max_tokens: 8192,
        system: SYSTEM,
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
        messages: [{ role: "user", content: `XODIMLAR (JSON):\n${JSON.stringify(payload)}` }],
      });
      const text = res.stop_reason === "end_turn" ? res.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text : undefined;
      if (!text) throw new Error(`AI javob bermadi (${res.stop_reason})`);
      const j = JSON.parse(text) as { ratings?: AiRating[] };
      const known = new Set(chunk.map((u) => u.id));
      for (const r of j.ratings ?? []) {
        if (!known.has(r.id) || !r.note?.trim()) continue;
        out.set(r.id, { id: r.id, score: Math.min(10, Math.max(1, Math.round(Number(r.score) || 1))), note: r.note.trim().slice(0, 600) });
      }
    } catch (e) {
      console.error("[staff-rating] AI", e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/** Baholash: faktlar → AI (yoki formula) → `StaffRating` (shu kun uchun almashtiriladi) */
export async function rateStaff(opts: { now?: Date } = {}): Promise<{ day: Date; rated: number; byAi: number }> {
  const now = opts.now ?? new Date();
  const day = tashkentDay(now);
  const dayDb = new Date(`${iso(day)}T00:00:00Z`);
  const { staff, facts, formula } = await collectStaffFacts(now);
  const ai = await aiRate(staff, facts, formula);
  let byAi = 0;
  for (const u of staff) {
    const f = facts.get(u.id)!;
    const a = ai.get(u.id);
    if (a) byAi++;
    const data = {
      score: a?.score ?? formulaScore(formula.get(u.id) ?? 0), formula: formula.get(u.id) ?? 0, createdAt: now,
      note: a?.note ?? codeNote(f), facts: f as unknown as Prisma.InputJsonValue, byAi: !!a,
    };
    await db.staffRating.upsert({ where: { day_userId: { day: dayDb, userId: u.id } }, update: data, create: { day: dayDb, userId: u.id, ...data } });
  }
  return { day: dayDb, rated: staff.length, byAi };
}

/* ───────────── Avtomatik baholash (har soat) ───────────── */

let timer: NodeJS.Timeout | null = null;
let running: Promise<unknown> | null = null;

/** Bugungi baho eskirganmi: yo'q yoki oxirgisi `STAFF_RATING_EVERY_MIN` dan eski (ish soatlari tashqarisida — faqat yo'q bo'lsa) */
async function staleToday(now: Date): Promise<boolean> {
  const dayDb = new Date(`${iso(tashkentDay(now))}T00:00:00Z`);
  const last = await db.staffRating.findFirst({ where: { day: dayDb }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (!last) return true;
  const h = tashkentHour(now);
  if (h < STAFF_RATING_FROM || h >= STAFF_RATING_TO) return false;
  return now.getTime() - last.createdAt.getTime() >= STAFF_RATING_EVERY_MIN * 60_000;
}

export async function staffRatingTick(now: Date = new Date()) {
  if (!(await staleToday(now))) return null;
  return rateStaff({ now });
}

/** Bitta jarayonda bir vaqtda bitta baholash; natijani kutmaydi */
export function kickStaffRating(): void {
  if (running) return;
  running = staffRatingTick()
    .then((r) => { if (r) console.log(`[staff-rating] ${r.rated} xodim baholandi (AI: ${r.byAi})`); })
    .catch((e) => console.error("[staff-rating]", e))
    .finally(() => { running = null; });
}

export function startStaffRatingWatch(intervalMs = 5 * 60_000) {
  if (timer) return;
  timer = setInterval(kickStaffRating, intervalMs);
  timer.unref?.();
  setTimeout(kickStaffRating, 120_000).unref?.();
}

/* ───────────── Ko'rinish: rang va belgi ───────────── */

/** 1 — qizil, 5–6 — sariq, 10 — yashil (HSL 0°→120°, RGB) */
export function scoreRgb(score: number): [number, number, number] {
  const h = (Math.min(10, Math.max(1, score)) - 1) / 9 * 120, s = 0.72, l = 0.44;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}
export const scoreLabel = (s: number) => (s >= 9 ? "A'lo" : s >= 7 ? "Yaxshi" : s >= 5 ? "O'rtacha" : s >= 3 ? "Past" : "Juda past");
