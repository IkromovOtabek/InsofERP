import Anthropic from "@anthropic-ai/sdk";
import { BOT_ALLOWED } from "@/lib/telegram/access";
import { db } from "@/lib/db";
import { isTestMode } from "@/lib/test-mode";
import { money } from "@/lib/format";
import { SITE_URL } from "@/lib/site";
import { addDaysIso, todayIso } from "@/lib/crm/dates";
import { tashkentHour } from "@/lib/nazorat/checks";
import { pbxEnabled } from "@/lib/pbx/onlinepbx";
import { INTEREST_LABEL, NEXT_LABEL, type CallAi } from "@/lib/crm/call-ai";

/**
 * Kunlik qo'ng'iroqlar hisoboti (3-bosqich) — Telegramga, belgilangan soatda (sukut 19:00, Toshkent):
 *   — direktorga: jami (kiruvchi/chiquvchi/o'tkazib yuborilgan, hal qilinmagan), operatorlar jadvali (soni, gaplashuv, AI bahosi),
 *     issiq/iliq mijozlar (ehtiyoj, taxminiy summa, keyingi qadam), AI kun xulosasi (umumiy e'tirozlar, yo'qotilgan imkoniyat, tavsiya);
 *   — har operatorga: o'z natijasi, ertangi AI vazifalari va AI maslahatlari.
 * PBX kuzatuvchisi har daqiqada `runDailyCallReport()` ni chaqiradi; kuniga bir marta (`crmAiReportDay` shartli yangilash bilan).
 */

type DayCall = {
  id: string; direction: string; talkSec: number; userId: string | null; handledAt: Date | null; aiStatus: string | null; aiResult: unknown; aiTaskId: string | null;
  user: { fullName: string } | null; customer: { name: string } | null; phone: string | null;
};

export type OperatorRow = { userId: string; name: string; out: number; outAnswered: number; in: number; talkSec: number; analyzed: number; score: number | null; hot: number };
export type HotLead = { callId: string; who: string; interest: CallAi["interest"]; need: string | null; sum: number | null; next: string | null; operator: string | null };

export type CallReport = {
  day: string;
  total: { in: number; out: number; outAnswered: number; missed: number; missedOpen: number; talkSec: number; analyzed: number; tasks: number; potential: number };
  operators: OperatorRow[];
  hot: HotLead[];
  objections: string[];
  tips: Map<string, string[]>;
  insight: string | null;
};

const md = (s: string) => s.replace(/([_*`[])/g, "\\$1");
const hm = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} soat ${Math.floor((sec % 3600) / 60)} daq` : `${Math.floor(sec / 60)} daq`);
const ddmm = (iso: string) => iso.split("-").reverse().join(".");
const aiOf = (c: DayCall) => (c.aiStatus === "DONE" && c.aiResult && typeof c.aiResult === "object" ? (c.aiResult as CallAi) : null);
const sumOf = (ai: CallAi) => ai.products.reduce((s, p) => s + (p.total ?? 0), 0) || null;

/** Kun hisobotini yig'ish (yuborishdan oldin — «Ko'rib chiqish» va sinov ham shundan) */
export async function buildCallReport(day: string = todayIso(), opts: { insight?: boolean } = {}): Promise<CallReport> {
  const from = new Date(`${day}T00:00:00+05:00`);
  const to = new Date(`${addDaysIso(day, 1)}T00:00:00+05:00`);
  const calls: DayCall[] = await db.crmCall.findMany({
    where: { startedAt: { gte: from, lt: to }, direction: { not: "INTERNAL" }, state: "ENDED" },
    orderBy: { startedAt: "asc" },
    select: {
      id: true, direction: true, talkSec: true, userId: true, handledAt: true, aiStatus: true, aiResult: true, aiTaskId: true, phone: true,
      user: { select: { fullName: true } }, customer: { select: { name: true } },
    },
  });

  const total = { in: 0, out: 0, outAnswered: 0, missed: 0, missedOpen: 0, talkSec: 0, analyzed: 0, tasks: 0, potential: 0 };
  const ops = new Map<string, OperatorRow & { scores: number[] }>();
  const hot: HotLead[] = [];
  const objections: string[] = [];
  const tips = new Map<string, string[]>();

  for (const c of calls) {
    if (c.direction === "MISSED") { total.missed++; if (!c.handledAt) total.missedOpen++; continue; }
    if (c.direction === "IN") total.in++; else { total.out++; if (c.talkSec > 0) total.outAnswered++; }
    total.talkSec += c.talkSec;
    const ai = aiOf(c);
    if (ai) total.analyzed++;
    if (c.aiTaskId) total.tasks++;

    if (c.userId) {
      const o = ops.get(c.userId) ?? { userId: c.userId, name: c.user?.fullName ?? "—", out: 0, outAnswered: 0, in: 0, talkSec: 0, analyzed: 0, score: null, hot: 0, scores: [] };
      if (c.direction === "IN") o.in++; else { o.out++; if (c.talkSec > 0) o.outAnswered++; }
      o.talkSec += c.talkSec;
      if (ai) { o.analyzed++; o.scores.push(ai.operatorScore); if (ai.interest === "HOT" || ai.interest === "WARM") o.hot++; }
      ops.set(c.userId, o);
      if (ai?.operatorTips.length) tips.set(c.userId, [...(tips.get(c.userId) ?? []), ...ai.operatorTips]);
    }
    if (ai) {
      objections.push(...ai.objections);
      if (ai.interest === "HOT" || ai.interest === "WARM") {
        const sum = sumOf(ai);
        if (sum) total.potential += sum;
        hot.push({
          callId: c.id, who: c.customer?.name ?? c.phone ?? "Noma'lum", interest: ai.interest, need: ai.need, sum,
          next: ai.next ? `${NEXT_LABEL[ai.next.kind]} ${ddmm(ai.next.date)}` : null, operator: c.user?.fullName ?? null,
        });
      }
    }
  }
  const operators = [...ops.values()]
    .map(({ scores, ...o }) => ({ ...o, score: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null }))
    .sort((a, b) => b.out + b.in - (a.out + a.in));
  hot.sort((a, b) => (a.interest === b.interest ? (b.sum ?? 0) - (a.sum ?? 0) : a.interest === "HOT" ? -1 : 1));

  const report: CallReport = { day, total, operators, hot, objections, tips, insight: null };
  if (opts.insight !== false) report.insight = await dayInsight(calls).catch((e) => { console.error("[call-report] xulosa", e instanceof Error ? e.message : e); return null; });
  return report;
}

/** AI kun xulosasi: tahlil qilingan suhbatlar xulosalaridan 3–5 band (≥ 3 ta tahlil bo'lsa) */
async function dayInsight(calls: DayCall[]): Promise<string | null> {
  if (isTestMode() || !process.env.ANTHROPIC_API_KEY) return null;
  const rows = calls.map((c) => ({ c, ai: aiOf(c) })).filter((x): x is { c: DayCall; ai: CallAi } => !!x.ai);
  if (rows.length < 3) return null;
  const text = rows.slice(-80).map(({ c, ai }, i) =>
    `${i + 1}. [${c.user?.fullName ?? "?"} · ${INTEREST_LABEL[ai.interest]} · baho ${ai.operatorScore}] ${ai.summary}${ai.objections.length ? ` E'tiroz: ${ai.objections.join("; ")}` : ""}`).join("\n");
  const res = await new Anthropic().messages.create({
    model: process.env.CRM_AI_MODEL || "claude-sonnet-5-5",
    max_tokens: 700,
    system: "Sen beton zavodi sotuv bo'limi rahbarining tahlilchisisan. Kunlik qo'ng'iroqlar xulosalaridan direktor uchun 3–5 ta qisqa band yoz: eng ko'p uchragan e'tirozlar va so'rovlar, yo'qotilayotgan imkoniyatlar, qaysi operatorga nima yetishmayapti, ertaga nima qilish kerak. Faqat berilgan ma'lumotga tayan. O'zbek tilida, lotin. Har band \"• \" bilan, sarlavhasiz, formatlashsiz (yulduzcha, # yo'q).",
    messages: [{ role: "user", content: text }],
  });
  const out = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  return out || null;
}

const link = () => `${SITE_URL.replace(/\/+$/, "")}/crm/callcenter`;

export function directorText(r: CallReport): string {
  const t = r.total;
  const lines = [
    `*Qo'ng'iroqlar hisoboti · ${ddmm(r.day)}*`,
    `Chiquvchi: ${t.out} (javob: ${t.outAnswered}) · Kiruvchi: ${t.in} · O'tkazib yuborilgan: ${t.missed}${t.missedOpen ? ` (hal qilinmagan: *${t.missedOpen}*)` : ""}`,
    `Gaplashuv: ${hm(t.talkSec)} · AI tahlil: ${t.analyzed} · AI vazifa: ${t.tasks}${t.potential ? ` · Potensial: ≈ ${money(t.potential)}` : ""}`,
  ];
  if (r.operators.length) {
    lines.push("", "*Operatorlar*");
    for (const o of r.operators) {
      lines.push(`• ${md(o.name)}: ${o.out} chiq. (${o.outAnswered} javob) · ${o.in} kir. · ${hm(o.talkSec)}${o.score != null ? ` · baho ${o.score}/10` : ""}${o.hot ? ` · issiq ${o.hot}` : ""}`);
    }
  }
  if (r.hot.length) {
    lines.push("", "*Issiq va iliq mijozlar*");
    for (const h of r.hot.slice(0, 10)) {
      lines.push(`• ${md(h.who)} — ${INTEREST_LABEL[h.interest]}${h.need ? `: ${md(h.need)}` : ""}${h.sum ? ` ≈ ${money(h.sum)}` : ""}${h.next ? ` · ${h.next}` : ""}${h.operator ? ` (${md(h.operator)})` : ""}`);
    }
    if (r.hot.length > 10) lines.push(`… yana ${r.hot.length - 10} ta`);
  }
  if (r.insight) lines.push("", "*AI xulosasi*", md(r.insight));
  else if (r.objections.length) {
    const freq = new Map<string, number>();
    for (const o of r.objections) freq.set(o.toLowerCase(), (freq.get(o.toLowerCase()) ?? 0) + 1);
    const top = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 5);
    lines.push("", "*E'tirozlar*", ...top.map(([k, n]) => `• ${md(k)}${n > 1 ? ` (${n})` : ""}`));
  }
  lines.push("", link());
  return lines.join("\n");
}

export function operatorText(r: CallReport, userId: string, tasksTomorrow: string[]): string | null {
  const o = r.operators.find((x) => x.userId === userId);
  if (!o) return null;
  const lines = [
    `*Sizning kuningiz · ${ddmm(r.day)}*`,
    `Chiquvchi: ${o.out} (javob: ${o.outAnswered}) · Kiruvchi: ${o.in} · Gaplashuv: ${hm(o.talkSec)}${o.score != null ? ` · AI bahosi: ${o.score}/10` : ""}`,
  ];
  const tips = [...new Set(r.tips.get(userId) ?? [])].slice(0, 3);
  if (tips.length) lines.push("", "*Maslahat*", ...tips.map((x) => `• ${md(x)}`));
  if (tasksTomorrow.length) lines.push("", "*Ertangi AI vazifalari*", ...tasksTomorrow.slice(0, 10).map((x) => `• ${md(x)}`));
  return lines.join("\n");
}

export type ReportResult = {
  sent: number; planned: number; calls: number; skipped?: "DISABLED" | "ALREADY_SENT" | "EMPTY" | "NOT_YET"; noBot?: boolean;
  /** Kimga ketgani / nega ketmagani: botga ulangan direktorlar, bugun qo'ng'iroq qilgan operatorlar va ulardan botga ulanmaganlari */
  diag?: { directors: number; operators: number; operatorsLinked: number; unlinked: string[] };
};

/** Hisobotni yuborish. `manual` — sozlamadagi tugma: soat va «bugun yuborildi» belgisiga qaramaydi, belgini o'zgartirmaydi */
export async function sendCallReport(opts: { manual?: boolean; now?: Date } = {}): Promise<ReportResult> {
  const now = opts.now ?? new Date();
  const day = todayIso(now);
  if (!opts.manual) {
    const st = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmAiReport: true, crmAiReportHour: true, crmAiReportDay: true } });
    if (!st?.crmAiReport) return { sent: 0, planned: 0, calls: 0, skipped: "DISABLED" };
    if (tashkentHour(now) < st.crmAiReportHour) return { sent: 0, planned: 0, calls: 0, skipped: "NOT_YET" };
    if (st.crmAiReportDay === day) return { sent: 0, planned: 0, calls: 0, skipped: "ALREADY_SENT" };
    // Avval belgi (shartli) — ikkinchi jarayon / qayta ishga tushish shu kunni takror yubormasin
    const claim = await db.companySettings.updateMany({
      where: { id: "main", OR: [{ crmAiReportDay: null }, { crmAiReportDay: { not: day } }] },
      data: { crmAiReportDay: day },
    });
    if (!claim.count) return { sent: 0, planned: 0, calls: 0, skipped: "ALREADY_SENT" };
  }

  const r = await buildCallReport(day);
  const calls = r.total.in + r.total.out + r.total.missed;
  if (!calls) return { sent: 0, planned: 0, calls: 0, skipped: "EMPTY" };

  // Ertangi AI vazifalari (operator bo'yicha)
  const tomorrow = addDaysIso(day, 1);
  const tasks = await db.crmTask.findMany({
    where: {
      doneAt: null, cancelledAt: null, text: { startsWith: "AI:" },
      dueAt: { gte: new Date(`${tomorrow}T00:00:00+05:00`), lt: new Date(`${addDaysIso(tomorrow, 1)}T00:00:00+05:00`) },
    },
    select: { assigneeId: true, text: true, customer: { select: { name: true } } },
  });
  const tasksOf = (uid: string) => tasks.filter((t) => t.assigneeId === uid).map((t) => `${t.customer.name}: ${t.text.replace(/^AI:\s*/, "")}`);

  const accounts = await db.telegramAccount.findMany({
    where: { ...BOT_ALLOWED, userId: { not: null }, user: { isActive: true } },
    select: { chatId: true, userId: true, user: { select: { role: true } } },
    orderBy: { linkedAt: "desc" },
  });
  const director = directorText(r);
  const plan: { chatId: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const a of accounts) {
    if (!a.userId || !a.user || seen.has(a.userId)) continue; // xodimning eng oxirgi ulangan chati
    seen.add(a.userId);
    if (a.user.role === "DIRECTOR" || a.user.role === "SUPERADMIN") plan.push({ chatId: a.chatId, text: director });
    else {
      const t = operatorText(r, a.userId, tasksOf(a.userId));
      if (t) plan.push({ chatId: a.chatId, text: t });
    }
  }

  const { botEnabled, sendMessage } = await import("@/lib/telegram/api");
  const linked = new Set(accounts.filter((a) => a.userId && a.user).map((a) => a.userId as string));
  const diag = {
    directors: accounts.filter((a, i, all) => a.user && (a.user.role === "DIRECTOR" || a.user.role === "SUPERADMIN") && all.findIndex((b) => b.userId === a.userId) === i).length,
    operators: r.operators.length,
    operatorsLinked: r.operators.filter((o) => linked.has(o.userId)).length,
    unlinked: r.operators.filter((o) => !linked.has(o.userId)).map((o) => o.name),
  };
  if (!botEnabled()) return { sent: 0, planned: plan.length, calls, noBot: true, diag };
  let sent = 0;
  for (const p of plan) {
    try { await sendMessage(p.chatId, p.text); sent++; } catch (e) { console.error("[call-report] yuborilmadi", p.chatId, e instanceof Error ? e.message : e); }
  }
  return { sent, planned: plan.length, calls, diag };
}

/** PBX kuzatuvchisidan (har daqiqa): onlinePBX ulangan korxonada, belgilangan soatdan keyin kuniga bir marta */
export async function runDailyCallReport(now: Date = new Date()): Promise<void> {
  if (!pbxEnabled()) return;
  const r = await sendCallReport({ now });
  if (r.sent || r.noBot) console.log(`[call-report] yuborildi: ${r.sent}/${r.planned} (${r.calls} qo'ng'iroq)${r.noBot ? " — bot ulanmagan" : ""}`);
}
