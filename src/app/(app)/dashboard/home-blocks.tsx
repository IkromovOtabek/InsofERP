import Link from "next/link";
import { ArrowRight, Briefcase, ClipboardList, ListTodo, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, ShieldAlert } from "lucide-react";
import { db } from "@/lib/db";
import { callScope } from "@/lib/crm/scope";
import type { Session } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { pathAllowed } from "@/lib/nav";
import { canSeeLogiMoney } from "@/lib/logistics-finance";
import { formatPhone } from "@/lib/phone";
import { money } from "@/lib/format";
import { addDaysIso, shortIso, todayIso, tzDateTime } from "@/lib/crm/dates";
import { todayList } from "@/lib/crm/today";
import { telLink } from "@/lib/crm/clients";
import { canPbxCall } from "@/lib/pbx/me";
import { T, TASK_KIND_LABEL } from "@/lib/crm/labels";
import type { HomeBlockDef } from "@/lib/home-blocks";
import { Card, Empty, Section, StatCard } from "@/components/ui";
import { cn } from "@/lib/utils";
import { ClientAvatar } from "../crm/client-avatar";
import { CallButton } from "../crm/call-button";
import { ProductionHome } from "./production-home";
import { TodayHome } from "./today-home";
import { ProcurementHome } from "./procurement-home";
import { LogisticsHome } from "./logistics-home";
import { MechanicHome } from "./mechanic-home";
import { HrHome } from "./hr-home";
import { DispatcherHome } from "./dispatcher-home";
import { WarehouseHome } from "./warehouse-home";

type DaySp = { date?: string; drill?: string; dan?: string; gacha?: string };

/** Lavozim bosh sahifasi: belgilangan bloklar belgilangan tartibda (ruxsat `lib/home-blocks.ts` da tekshirilgan). */
export function PositionHome({ s, blocks, sp }: { s: Session; blocks: HomeBlockDef[]; sp?: DaySp }) {
  return <div className="space-y-2">{blocks.map((b) => <Block key={b.key} s={s} b={b} sp={sp} />)}</div>;
}

const more = (href: string, label = "Hammasi") => (
  <Link href={href} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">{label} <ArrowRight size={14} /></Link>
);

async function Block({ s, b, sp }: { s: Session; b: HomeBlockDef; sp?: DaySp }) {
  switch (b.key) {
    case "crm_due": return <CrmDue s={s} b={b} />;
    case "crm_tasks": return <CrmTasks s={s} b={b} />;
    case "crm_calls": return <CrmCalls s={s} b={b} />;
    case "crm_deals": return <CrmDeals s={s} b={b} />;
    case "orders_today": return <OrdersToday b={b} />;
    case "finance_today": return <Section title={b.label}><TodayHome date={sp?.date} drill={sp?.drill} allow={(href) => pathAllowed(href, s.role, s.perms)} /></Section>;
    case "production": return <Section title={b.label}><ProductionHome s={s} /></Section>;
    case "warehouse": return <Section title={b.label}><WarehouseHome s={s} /></Section>;
    case "procurement": return <Section title={b.label}><ProcurementHome /></Section>;
    case "logistics": return <Section title={b.label}><LogisticsHome money={canSeeLogiMoney(s)} /></Section>;
    case "mechanic": return <Section title={b.label}><MechanicHome sp={sp} /></Section>;
    case "dispatcher": return <Section title={b.label}><DispatcherHome /></Section>;
    case "hr": return <Section title={b.label}><HrHome /></Section>;
    default: return null;
  }
}

const dayStart = (iso: string) => new Date(`${iso}T00:00:00+05:00`);

/** Aloqa qilish kerak: bugun va muddati o'tgan (menejer — hammasi, operator — o'z mijozlari) */
async function CrmDue({ s, b }: { s: Session; b: HomeBlockDef }) {
  const [{ today, rows, counts }, pbx] = await Promise.all([
    todayList({ ownerId: canDo(s, "crm", "manage") ? null : s.userId }), canPbxCall(s.userId),
  ]);
  const due = rows.filter((r) => r.bucket === "overdue" || r.bucket === "today");
  return (
    <Section title={`${b.label} · ${counts.overdue + counts.today}`} action={more("/crm/jurnal")}>
      {due.length === 0 ? <Empty text={T.today.empty} /> : (
        <Card padded={false}>
          <ul className="divide-y divide-slate-100">
            {due.slice(0, 8).map((r) => {
              const tel = telLink(r.phone);
              return (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                  <ClientAvatar />
                  <Link href={`/crm/mijozlar/${r.id}`} prefetch={false} className="min-w-0 flex-1 hover:underline">
                    <span className="block truncate font-medium text-slate-900">{r.name}</span>
                    <span className="block truncate text-[13px] text-slate-500">
                      {[r.phone ? formatPhone(r.phone) : null, r.bucket === "overdue" ? T.today.overdueAt(shortIso(r.next, today)) : T.today.today, r.lastLabel].filter(Boolean).join(" · ")}
                    </span>
                  </Link>
                  <CallButton customerId={r.id} tel={tel} pbx={pbx && !!tel} variant="round" label={`Qo'ng'iroq: ${r.name}`} />
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </Section>
  );
}

/** Mening CRM vazifalarim (bajarilmagan, muddati bo'yicha) */
async function CrmTasks({ s, b }: { s: Session; b: HomeBlockDef }) {
  const now = new Date();
  const tasks = await db.crmTask.findMany({
    where: { assigneeId: s.userId, doneAt: null, cancelledAt: null, dueAt: { lt: dayStart(addDaysIso(todayIso(), 2)) } },
    orderBy: { dueAt: "asc" }, take: 8,
    select: { id: true, kind: true, text: true, dueAt: true, customer: { select: { id: true, name: true } } },
  });
  return (
    <Section title={b.label} action={more("/crm/vazifalar")}>
      {tasks.length === 0 ? <Empty text="Bugun va ertaga vazifa yo'q" /> : (
        <Card padded={false}>
          <ul className="divide-y divide-slate-100">
            {tasks.map((t) => (
              <li key={t.id}>
                <Link href={`/crm/mijozlar/${t.customer.id}`} prefetch={false} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50">
                  <ListTodo size={18} className="shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-900">{t.customer.name} · {t.text}</span>
                    <span className={cn("block text-[13px]", t.dueAt < now ? "font-medium text-red-600" : "text-slate-500")}>{TASK_KIND_LABEL[t.kind] ?? t.kind} · {tzDateTime(t.dueAt)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Section>
  );
}

/** Bugungi qo'ng'iroqlar: o'ziniki (o'tkazib yuborilganlar — hammaniki) */
async function CrmCalls({ s, b }: { s: Session; b: HomeBlockDef }) {
  const today = todayIso();
  const calls = await db.crmCall.findMany({
    where: { startedAt: { gte: dayStart(today), lt: dayStart(addDaysIso(today, 1)) }, direction: { not: "INTERNAL" }, OR: [{ userId: s.userId }, { direction: "MISSED" }], AND: [callScope(s)] },
    select: { direction: true, talkSec: true },
  });
  const n = (f: (c: (typeof calls)[number]) => boolean) => calls.filter(f).length;
  return (
    <Section title={b.label} action={more("/crm/jurnal")}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Chiquvchi" value={n((c) => c.direction === "OUT")} icon={PhoneOutgoing} tone="info" href="/crm/jurnal?q=out" />
        <StatCard label="Kiruvchi" value={n((c) => c.direction === "IN")} icon={PhoneIncoming} tone="success" href="/crm/jurnal?q=in" />
        <StatCard label="O'tkazib yuborilgan" value={n((c) => c.direction === "MISSED")} icon={PhoneMissed} tone="danger" href="/crm/jurnal?q=missed" />
        <StatCard label="Gaplashildi" value={n((c) => c.talkSec > 0)} icon={PhoneCall} tone="brand" href="/crm/jurnal?q=talk" />
      </div>
    </Section>
  );
}

/** Ochiq sdelkalar (menejer — hammasi, operator — o'ziniki) */
async function CrmDeals({ s, b }: { s: Session; b: HomeBlockDef }) {
  const where = { closedAt: null, ...(canDo(s, "crm", "manage") ? {} : { ownerId: s.userId }) };
  const [agg, stale] = await Promise.all([
    db.crmDeal.aggregate({ where, _count: { _all: true }, _sum: { amount: true } }),
    db.crmDeal.count({ where: { ...where, stageChangedAt: { lt: new Date(Date.now() - 7 * 86_400_000) } } }),
  ]);
  return (
    <Section title={b.label} action={more("/crm/sdelkalar")}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label="Ochiq sdelkalar" value={agg._count._all} icon={Briefcase} tone="brand" href="/crm/sdelkalar" />
        <StatCard label="Summa" value={money(agg._sum.amount ?? 0)} tone="info" href="/crm/sdelkalar" />
        <StatCard label="7 kundan beri harakatsiz" value={stale} tone={stale ? "warning" : "default"} href="/crm/sdelkalar" />
      </div>
    </Section>
  );
}

/** Bugungi zayavkalar va bloklanganlar */
async function OrdersToday({ b }: { b: HomeBlockDef }) {
  const today = todayIso();
  const [todayN, blocked] = await Promise.all([
    db.order.count({ where: { deliveryDate: { gte: dayStart(today), lt: dayStart(addDaysIso(today, 1)) }, status: { notIn: ["CANCELLED", "DRAFT"] } } }),
    db.order.count({ where: { status: "BLOCKED" } }),
  ]);
  return (
    <Section title={b.label} action={more("/orders")}>
      <div className="grid grid-cols-2 gap-3">
        <StatCard label="Bugun yetkaziladi" value={todayN} icon={ClipboardList} tone="info" href="/orders" />
        <StatCard label="Bloklangan" value={blocked} hint="kredit limit" icon={ShieldAlert} tone={blocked ? "danger" : "default"} href="/orders?status=BLOCKED" />
      </div>
    </Section>
  );
}
