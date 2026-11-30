import Link from "next/link";
import { AlarmClock, CalendarClock } from "lucide-react";
import { Badge, EmptyState, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { db } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { crmUsers } from "@/lib/crm/clients";
import { addDaysIso, todayIso, tzDateTime, tzTime } from "@/lib/crm/dates";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import { FilterSelect } from "../mijozlar/filters";
import { TaskActions } from "../mijozlar/[id]/card-ui";

type SP = { kim?: string; xodim?: string };

const at = (iso: string) => new Date(`${iso}T00:00:00+05:00`);

/**
 * CRM vazifalari (amoCRM «Задачи» kabi): ochiq vazifalar ustunlarda — Muddati o'tgan · Bugun · Ertaga · Shu hafta ·
 * Keyingi hafta · Keyinroq. Xodim — o'zinikilar (xohlasa hammasi), menejer — hammasi yoki tanlangan xodim.
 */
export default async function CrmTasksPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm");
  const sp = await searchParams;
  const manager = canDo(s, "crm", "manage");
  const canTask = canDo(s, "crm", "task");
  const mine = sp.kim === "men" || (!manager && sp.kim !== "hammasi");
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
    { key: "late", title: "Muddati o'tgan", tone: "border-red-300", rows: tasks.filter((t) => t.dueAt < now) },
    { key: "today", title: "Bugun", tone: "border-blue-300", rows: tasks.filter((t) => t.dueAt >= now && t.dueAt < b.tomorrow) },
    { key: "tomorrow", title: "Ertaga", tone: "border-slate-300", rows: tasks.filter((t) => t.dueAt >= b.tomorrow && t.dueAt < b.after) },
    { key: "week", title: "Shu hafta", tone: "border-slate-300", rows: tasks.filter((t) => t.dueAt >= b.after && t.dueAt < b.nextWeek) },
    { key: "next", title: "Keyingi hafta", tone: "border-slate-300", rows: tasks.filter((t) => t.dueAt >= b.nextWeek && t.dueAt < b.weekAfter) },
    { key: "later", title: "Keyinroq", tone: "border-slate-300", rows: tasks.filter((t) => t.dueAt >= b.weekAfter) },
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
        <Tabs current={mine ? "men" : "hammasi"} scroll={false} items={[
          { key: "men", label: "Meniki", href: q({ kim: "men", xodim: undefined }) },
          { key: "hammasi", label: "Hammasi", href: q({ kim: "hammasi" }) },
        ]} />
        {manager && !mine && <FilterSelect name="xodim" value={sp.xodim ?? ""} placeholder="Barcha xodimlar" options={users.map((u) => ({ id: u.id, label: u.fullName }))} />}
      </div>
      {tasks.length === 0 ? <EmptyState title="Ochiq vazifa yo'q" /> : (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
          {cols.map((c) => (
            <section key={c.key} className="min-w-0">
              <h2 className={cn("mb-2 border-b-2 pb-1.5 text-[12px] font-semibold uppercase tracking-wide text-slate-600", c.tone)}>
                {c.title} <span className="font-normal text-slate-400">· {c.rows.length}</span>
              </h2>
              <ul className="grid gap-2">
                {c.rows.map((t) => {
                  const late = t.dueAt < now;
                  return (
                    <li key={t.id} className={cn("rounded-lg border bg-white p-2.5 shadow-sm", late ? "border-red-200" : "border-slate-200")}>
                      <Link href={`/crm/mijozlar/${t.customer.id}`} className="block truncate text-[13px] font-semibold text-slate-900 hover:underline">{t.customer.name}</Link>
                      {t.customer.phone && <div className="text-[12px] text-slate-500">{formatPhone(t.customer.phone)}</div>}
                      <div className={cn("mt-1 inline-flex items-center gap-1 text-[12px] font-medium", late ? "text-red-700" : "text-slate-600")}>
                        {late ? <AlarmClock size={13} /> : <CalendarClock size={13} />}
                        {c.key === "today" || c.key === "tomorrow" ? tzTime(t.dueAt) : tzDateTime(t.dueAt)}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge>{TASK_KIND_LABEL[t.kind] ?? t.kind}</Badge>
                        {!mine && <span className="truncate text-[12px] text-slate-500">{t.assignee.fullName}</span>}
                      </div>
                      <p className="mt-1 text-[13px] text-slate-800">{t.text}</p>
                      {canTask && (t.assigneeId === s.userId || manager) && <div className="mt-2"><TaskActions id={t.id} /></div>}
                    </li>
                  );
                })}
                {c.rows.length === 0 && <li className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-[12px] text-slate-400">Yo&apos;q</li>}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
