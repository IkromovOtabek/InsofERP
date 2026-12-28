import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { ROLE_LABELS } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { dateTime } from "@/lib/format";
import { ISSUE_RULES, RULE_LABEL, answerOf, kindOf, type IssueDiff } from "@/lib/data-issues/kinds";
import { seesAll, visibleIssues } from "@/lib/data-issues/sync";
import { Badge, Card, EmptyState, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { Pager, pageOf } from "@/components/pager";
import { AnswerButtons, CheckButton, UndoButton } from "./buttons";

export const dynamic = "force-dynamic";

const TABS: { key: string; label: string; where: Prisma.DataIssueWhereInput }[] = [
  { key: "savol", label: "Savollar", where: { status: "OPEN", answer: null } },
  { key: "tuzatish", label: "Tuzatish kerak", where: { status: "OPEN", answer: { not: null } } },
  { key: "yopilgan", label: "Yopilgan", where: { status: { in: ["IGNORED", "RESOLVED"] } } },
];
const SIZE = 30;
/** Son va qisqa qiymat ikki qatorga bo'linmasin; uzun mijoz nomi — bo'linadi. */
const valueCls = (v = "") => `font-medium tabular text-slate-900 ${v.length <= 24 ? "whitespace-nowrap" : "[overflow-wrap:anywhere]"}`;

/** Nazorat agenti savollari (`lib/data-issues`): xodim — o'ziniki, direktor — hammasi. Agent hujjatni o'zgartirmaydi. */
export default async function FarqlarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const s = await requirePage("/farqlar");
  const sp = await searchParams;
  const all = seesAll(s), canAnswer = canDo(s, "farqlar", "answer");
  const tab = TABS.find((t) => t.key === sp.holat) ?? TABS[0];
  const rule = ISSUE_RULES.find((r) => r === sp.tur);
  const mine = visibleIssues(s);
  const where = (t: (typeof TABS)[number], r = rule): Prisma.DataIssueWhereInput => ({ AND: [mine, t.where, r ? { rule: r } : {}] });
  const [counts, byRule, run] = await Promise.all([
    Promise.all(TABS.map((t) => db.dataIssue.count({ where: where(t) }))),
    db.dataIssue.groupBy({ by: ["rule"], where: { AND: [mine, tab.where] }, _count: { _all: true } }),
    all ? db.dataIssueRun.findFirst({ orderBy: { ranAt: "desc" }, select: { ranAt: true } }) : null,
  ]);
  const total = counts[TABS.indexOf(tab)];
  const p = pageOf(sp.sahifa, total, false, SIZE);
  const rows = await db.dataIssue.findMany({
    where: where(tab), orderBy: tab.key === "yopilgan" ? [{ answeredAt: { sort: "desc", nulls: "last" } }, { resolvedAt: "desc" }, { id: "asc" }] : [{ severity: "asc" }, { docDate: "desc" }, { id: "asc" }],
    skip: p.from, take: SIZE, include: { assignee: { select: { fullName: true } }, answeredBy: { select: { fullName: true } } },
  });
  const href = (o: { holat?: string; tur?: string; sahifa?: number }) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ holat: tab.key, tur: rule, ...o })) if (v && v !== "savol") q.set(k, String(v));
    return `/farqlar${q.size ? `?${q}` : ""}`;
  };
  const ruleCount = new Map(byRule.map((g) => [g.rule, g._count._all]));
  const rules = ISSUE_RULES.filter((r) => ruleCount.has(r) || r === rule);

  return (
    <div>
      <PageHeader title="Farqlar" subtitle={run ? `Tekshirildi: ${dateTime(run.ranAt)}` : undefined} action={all ? <CheckButton /> : undefined}
        info={<>
          <p>Tizim har kecha hujjatlarni solishtiradi va farq topsa, mas&apos;ul xodimdan so&apos;raydi. Hujjatni o&apos;zi o&apos;zgartirmaydi.</p>
          <p>Javobdan keyin farq «Tuzatish kerak» bo&apos;limiga o&apos;tadi va hujjat tuzatilgach keyingi tekshiruvda o&apos;zi yopiladi.</p>
        </>} />
      <Tabs current={tab.key} items={TABS.map((t, i) => ({ key: t.key, label: t.label, count: counts[i], href: href({ holat: t.key }) }))} />
      {rules.length > 1 && (
        <Tabs current={rule ?? "hammasi"} items={[{ key: "hammasi", label: "Hammasi", href: href({ tur: undefined }) }, ...rules.map((r) => ({ key: r, label: RULE_LABEL[r], count: ruleCount.get(r) ?? 0, href: href({ tur: r }) }))]} />
      )}
      {rows.length === 0 ? <EmptyState icon={CheckCircle2} title="Farq yo'q" /> : (
        <div className="space-y-3">
          {rows.map((i) => {
            const kind = kindOf(i.kind), diffs = i.diffs as unknown as IssueDiff[], ans = answerOf(i.kind, i.answer);
            const two = !!kind?.columns, fix = ans?.fix === "b" ? i.hrefB ?? i.href : i.href;
            return (
              <Card key={i.id} className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center xl:gap-6">
                <div className="min-w-0">
                  <Link href={i.href} prefetch={false} className="font-semibold text-slate-900 [overflow-wrap:anywhere] hover:underline">{i.title}</Link>
                  <table className="mt-2 text-sm">
                    {two && <thead><tr className="text-left text-xs text-slate-500"><th /><th className="pr-6 font-medium">{kind!.columns![0]}</th><th className="font-medium">{kind!.columns![1]}</th></tr></thead>}
                    <tbody>
                      {diffs.map((d, n) => (
                        <tr key={n} className="align-top">
                          <th scope="row" className="pr-4 text-left font-normal text-slate-500 first-letter:uppercase">{d.field}</th>
                          <td className={`pr-6 ${valueCls(d.a)}`}>{d.a}</td>
                          {two && <td className={valueCls(d.b)}>{d.b}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {all && <div className="mt-2 text-xs text-slate-500">{i.assignee?.fullName ?? ROLE_LABELS[i.assigneeRole]}</div>}
                </div>
                <div className="space-y-2 xl:w-80">
                  <div className="text-sm font-medium text-slate-900">{kind?.question}</div>
                  {i.status === "RESOLVED" ? <Badge color="green">Tuzaldi</Badge> : ans ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge color={ans.closes ? "slate" : "amber"}>{ans.label}</Badge>
                      {ans.fix && <LinkButton size="sm" href={fix}>Tuzatish</LinkButton>}
                      {canAnswer && <UndoButton id={i.id} />}
                      {all && i.answeredBy && <span className="text-xs text-slate-500">{i.answeredBy.fullName}</span>}
                    </div>
                  ) : kind?.answers.length ? (canAnswer && <AnswerButtons id={i.id} hash={i.hash} answers={kind.answers} question={kind.question} />)
                    : <LinkButton size="sm" variant="secondary" href={i.href}>Ochish</LinkButton>}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <Pager p={p} total={total} href={(n) => href({ sahifa: n })} />
    </div>
  );
}
