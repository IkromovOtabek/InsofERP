import Link from "next/link";
import { AlarmClock, CalendarClock } from "lucide-react";
import { EmptyState, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { crmOwnOnly } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { db } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { crmUsers } from "@/lib/crm/clients";
import { addDaysIso, todayIso, tzDateTime, tzTime } from "@/lib/crm/dates";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import { FilterSelect } from "../mijozlar/filters";
import { TaskActions } from "../mijozlar/[id]/card-ui";

type SP = { ustun?: string; kim?: string; xodim?: string };

const at = (iso: string) => new Date(`${iso}T00:00:00+05:00`);

/**
 * CRM vazifalari (amoCRM «Задачи» kabi): ochiq vazifalar ustunlarda — Muddati o'tgan · Bugun · Ertaga · Shu hafta ·
 * Keyingi hafta · Keyinroq. Xodim — o'zinikilar (xohlasa hammasi), menejer — hammasi yoki tanlangan xodim.
 */
/** Ustun rangi: sarlavha chizig'i, son belgisi va kartaning yengil foni bir xil rangda */
const TONES = {
  red: { head: "border-red-400 text-red-700", chip: "bg-red-100 text-red-700", card: "border-red-200 bg-red-50", empty: "border-red-200 bg-red-50/40 text-red-700" },
  blue: { head: "border-blue-400 text-blue-700", chip: "bg-blue-100 text-blue-700", card: "border-blue-200 bg-blue-50", empty: "border-blue-200 bg-blue-50/40 text-blue-700" },
  amber: { head: "border-amber-400 text-amber-700", chip: "bg-amber-100 text-amber-700", card: "border-amber-200 bg-amber-50", empty: "border-amber-200 bg-amber-50/40 text-amber-700" },
  violet: { head: "border-violet-400 text-violet-700", chip: "bg-violet-100 text-violet-700", card: "border-violet-200 bg-violet-50", empty: "border-violet-200 bg-violet-50/40 text-violet-700" },
  sky: { head: "border-sky-400 text-sky-700", chip: "bg-sky-100 text-sky-700", card: "border-sky-200 bg-sky-50", empty: "border-sky-200 bg-sky-50/40 text-sky-700" },
  emerald: { head: "border-emerald-400 text-emerald-700", chip: "bg-emerald-100 text-emerald-700", card: "border-emerald-200 bg-emerald-50", empty: "border-emerald-200 bg-emerald-50/40 text-emerald-700" },
};

/** Ustunda shuncha karta chiziladi, qolgani «Yana N ta» bosilganda (`?ustun=`) — yuzlab karta brauzerni sekinlashtirardi. */
const COL_LIMIT = 25;

export default async function CrmTasksPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm");
  const sp = await searchParams;
  const manager = canDo(s, "crm", "manage");
  const canTask = canDo(s, "crm", "task");
  const ownOnly = crmOwnOnly(s);
  const mine = ownOnly || sp.kim === "men" || (!manager && sp.kim !== "hammasi");
  const assigneeId = mine ? s.userId : manager && sp.xodim ? sp.xodim : undefined;
  const [tasks, users] = await Promise.all([
    db.crmTask.findMany({
      where: { doneAt: null, cancelledAt: null, ...(assigneeId ? { assigneeId } : {}) },
      orderBy: { dueAt: "asc" }, take: 500,
      include: { assignee: { select: { fullName: true } }, customer: { select: { id: true, name: true, phone: true } } },
    }),
    manager ? crmUsers() : Promise.resolve([]),
  ]);

  const today = todayIso();
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // dushanba = 0
  const b = {
    today: at(today), tomorrow: at(addDaysIso(today, 1)), after: at(addDaysIso(today, 2)),
    nextWeek: at(addDaysIso(today, 7 - dow)), weekAfter: at(addDaysIso(today, 14 - dow)),
  };
  const now = new Date();
  const cols = [
    { key: "late", title: "Muddati o'tgan", tone: TONES.red, rows: tasks.filter((t) => t.dueAt < now) },
    { key: "today", title: "Bugun", tone: TONES.blue, rows: tasks.filter((t) => t.dueAt >= now && t.dueAt < b.tomorrow) },
    { key: "tomorrow", title: "Ertaga", tone: TONES.amber, rows: tasks.filter((t) => t.dueAt >= b.tomorrow && t.dueAt < b.after) },
    { key: "week", title: "Shu hafta", tone: TONES.violet, rows: tasks.filter((t) => t.dueAt >= b.after && t.dueAt < b.nextWeek) },
    { key: "next", title: "Keyingi hafta", tone: TONES.sky, rows: tasks.filter((t) => t.dueAt >= b.nextWeek && t.dueAt < b.weekAfter) },
    { key: "later", title: "Keyinroq", tone: TONES.emerald, rows: tasks.filter((t) => t.dueAt >= b.weekAfter) },
  ];
  const q = (extra: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...extra }).filter((e): e is [string, string] => !!e[1]));
    return `/crm/vazifalar${p.size ? `?${p}` : ""}`;
  };

  return (
    <div className="w-full">
      <PageHeader title="Vazifalar" back={false} subtitle={`${tasks.length} ta ochiq vazifa`}
        info="Vazifa mijoz kartasida qo'yiladi (pastdagi «Vazifa» maydoni). Muddati yaqinlashganda mas'ulga bildirishnoma keladi. «Bajarildi» bosilganda natija yoziladi va mijoz tarixida ko'rinadi." />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {!ownOnly && <Tabs current={mine ? "men" : "hammasi"} scroll={false} items={[
          { key: "men", label: "Meniki", href: q({ kim: "men", xodim: undefined }) },
          { key: "hammasi", label: "Hammasi", href: q({ kim: "hammasi" }) },
        ]} />}
        {manager && !mine && <FilterSelect name="xodim" value={sp.xodim ?? ""} placeholder="Barcha xodimlar" options={users.map((u) => ({ id: u.id, label: u.fullName }))} />}
      </div>
      {tasks.length === 0 ? <EmptyState title="Ochiq vazifa yo'q" /> : (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
          {cols.map((c) => (
            <section key={c.key} className="min-w-0">
              <h2 className={cn("mb-2 flex items-center gap-1.5 border-b-2 pb-1.5 text-[12px] font-semibold uppercase tracking-wide", c.tone.head)}>
                <span className="truncate">{c.title}</span>
                <span className={cn("rounded-full px-1.5 text-[11px] font-semibold", c.tone.chip)}>{c.rows.length}</span>
              </h2>
              <ul className="grid min-w-0 gap-2">
                {(sp.ustun === c.key ? c.rows : c.rows.slice(0, COL_LIMIT)).map((t) => {
                  const late = t.dueAt < now;
                  return (
                    <li key={t.id} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border p-2.5", c.tone.card)}>
                      <Link href={`/crm/mijozlar/${t.customer.id}`} prefetch={false} className="block truncate text-[13px] font-semibold text-slate-900 hover:underline">{t.customer.name}</Link>
                      <div className="truncate text-[12px] tabular-nums text-slate-500">{t.customer.phone ? formatPhone(t.customer.phone) : "\u00a0"}</div>
                      <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
                        <span className={cn("inline-flex shrink-0 items-center gap-1 text-[12px] font-medium tabular-nums", late ? "text-red-700" : "text-slate-700")}>
                          {late ? <AlarmClock size={13} /> : <CalendarClock size={13} />}
                          {c.key === "today" || c.key === "tomorrow" ? tzTime(t.dueAt) : tzDateTime(t.dueAt)}
                        </span>
                      </div>
                      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px]">
                        <span className="shrink-0 rounded-full border border-slate-200 bg-white/70 px-1.5 font-medium text-slate-600">{TASK_KIND_LABEL[t.kind] ?? t.kind}</span>
                        {!mine && <span className="min-w-0 truncate text-slate-500" title={t.assignee.fullName}>{t.assignee.fullName}</span>}
                      </div>
                      <p className="mt-1 line-clamp-2 min-h-[2.5em] break-words text-[13px] leading-[1.25] text-slate-800" title={t.text}>{t.text}</p>
                      {canTask && (t.assigneeId === s.userId || manager) && <div className="mt-2 border-t border-slate-200/70 pt-2"><TaskActions id={t.id} /></div>}
                    </li>
                  );
                })}
                {c.rows.length > COL_LIMIT && (
                  <li>
                    <Link href={q({ ustun: sp.ustun === c.key ? undefined : c.key })} prefetch={false} scroll={false} className="block rounded-lg border border-slate-200 bg-white p-2 text-center text-[12px] font-medium text-slate-700 hover:bg-slate-50">
                      {sp.ustun === c.key ? "Yig'ish" : `Yana ${c.rows.length - COL_LIMIT} ta`}
                    </Link>
                  </li>
                )}
                {c.rows.length === 0 && <li className={cn("rounded-lg border border-dashed p-3 text-center text-[12px]", c.tone.empty)}>Yo&apos;q</li>}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
