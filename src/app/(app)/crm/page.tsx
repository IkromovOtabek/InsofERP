import Link from "next/link";
import { AlarmClock, CalendarClock, CheckCheck, CircleDashed, Handshake, ListX, MessageSquareText, PhoneIncoming, PhoneMissed, PhoneOutgoing, ThumbsDown, Trophy } from "lucide-react";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { addDaysIso, fullIso, period, todayIso } from "@/lib/crm/dates";
import { deskStats } from "@/lib/crm/desk";
import { crmOwnOnly } from "@/lib/crm/scope";
import { dealDesk, stageColor } from "@/lib/crm/deals";
import { moneyShort } from "@/lib/format";
import { STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import { mmss } from "@/lib/pbx/me";
import { PeriodForm } from "./voronka/period-form";

type SP = { davr?: string; dan?: string; gacha?: string; kim?: string };

/**
 * Sotuv CRM bosh sahifasi (amoCRM «Рабочий стол» kabi): davr va «Hammasi / Meniki» bo'yicha aloqa rejalari, mijozlar holat va
 * xodimlar kesimida, qo'ng'iroqlar, izohlar, yutuqlar va xodimlar faolligi. Raqam bosilsa — tegishli ro'yxat.
 */
export default async function CrmDesk({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm");
  const sp = await searchParams;
  const today = todayIso();
  const per = sp.davr === "kecha" ? { from: addDaysIso(today, -1), to: addDaysIso(today, -1), key: "kecha" } : period(sp, today);
  const ownOnly = crmOwnOnly(s);
  const mine = ownOnly || sp.kim === "men" || (sp.kim !== "hammasi" && !canDo(s, "crm", "manage"));
  const [st, dl] = await Promise.all([
    deskStats(per.from, per.to, mine ? s.userId : null),
    dealDesk(new Date(`${per.from}T00:00:00+05:00`), new Date(`${addDaysIso(per.to, 1)}T00:00:00+05:00`), mine ? s.userId : null),
  ]);
  const maxStage = Math.max(1, ...dl.stages.map((x) => x.n));
  const perLabel = per.key === "bugun" ? "bugun" : per.key === "kecha" ? "kecha" : "davrda";

  const q = (extra: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...extra }).filter((e): e is [string, string] => !!e[1]));
    return `/crm${p.size ? `?${p}` : ""}`;
  };
  const maxStatus = Math.max(1, ...st.statuses.map((x) => x.n));
  const maxOwner = Math.max(1, ...st.owners.map((x) => x.n));
  const plus = (n: number) => (n > 0 ? <span className="text-emerald-600">+{n}</span> : <span className="text-slate-400">0</span>);

  return (
    <div className="w-full">
      <PageHeader title="Bosh sahifa" back={false} subtitle={per.from === per.to ? fullIso(per.from) : `${fullIso(per.from)} — ${fullIso(per.to)}`} />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Tabs current={per.key} scroll={false} items={[
          { key: "bugun", label: "Bugun", href: q({ davr: undefined, dan: undefined, gacha: undefined }) },
          { key: "kecha", label: "Kecha", href: q({ davr: "kecha", dan: undefined, gacha: undefined }) },
          { key: "hafta", label: "Hafta", href: q({ davr: "hafta", dan: undefined, gacha: undefined }) },
          { key: "oy", label: "Oy", href: q({ davr: "oy", dan: undefined, gacha: undefined }) },
          { key: "tanlov", label: "Davr", href: q({ davr: "tanlov", dan: per.from, gacha: per.to }) },
        ]} />
        {!ownOnly && <Tabs current={mine ? "men" : "hammasi"} scroll={false} items={[
          { key: "hammasi", label: "Hammasi", href: q({ kim: "hammasi" }) },
          { key: "men", label: "Meniki", href: q({ kim: "men" }) },
        ]} />}
        {per.key === "tanlov" && <PeriodForm from={per.from} to={per.to} keep={{ kim: sp.kim }} />}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Muddati o'tgan aloqalar" value={st.overdue} hint={`ulardan ${perLabel}: ${st.overdueNew}`} icon={AlarmClock} tone={st.overdue ? "danger" : "default"} href="/crm/jurnal?v=overdue" />
        <StatCard label="Bajarilgan aloqalar" value={st.done} hint={`${perLabel} yozilgan`} icon={CheckCheck} tone="success" href="/crm/aloqalar" />
        <StatCard label="Rejadagi aloqalar" value={st.due} hint={`bugun: ${st.dueToday}`} icon={CalendarClock} href="/crm/jurnal" />
        <StatCard label="Keyingi aloqasiz mijozlar" value={st.noNext} hint={`${perLabel} qo'shilgan: ${st.noNextNew}`} icon={CircleDashed} tone={st.noNext ? "warning" : "default"} href="/crm/mijozlar" />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Ochiq sdelkalar" value={dl.open} hint={`${moneyShort(dl.openSum)} so'm · ${perLabel} ochilgan: ${dl.created}`} icon={Handshake} href="/crm/sdelkalar" />
        <StatCard label="Vazifasiz sdelkalar" value={dl.noTask} hint={`${perLabel} ochilganlardan: ${dl.noTaskNew}`} icon={ListX} tone={dl.noTask ? "warning" : "default"} href="/crm/sdelkalar" />
        <StatCard label="Muvaffaqiyatli sdelkalar" value={dl.won.n} hint={`${perLabel} · ${moneyShort(dl.won.sum)} so'm`} icon={Trophy} tone={dl.won.n ? "success" : "default"} href="/crm/sdelkalar/yopilgan?t=won" />
        <StatCard label="Rad etilgan sdelkalar" value={dl.lost.n} hint={`${perLabel} · ${moneyShort(dl.lost.sum)} so'm`} icon={ThumbsDown} tone={dl.lost.n ? "danger" : "default"} href="/crm/sdelkalar/yopilgan?t=lost" />
      </div>

      {dl.stages.length > 0 && (
        <Card className="mt-4">
          <CardHeader title={`Sdelkalar bosqichlar bo'yicha · ${dl.open}`} description="Ochiq sdelkalar soni va summasi (barcha voronkalar)" />
          <div className="grid gap-2.5">
            {dl.stages.map((x) => (
              <Link key={x.id} href="/crm/sdelkalar" className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_3.5rem_6rem] items-center gap-3 text-[13px] hover:opacity-80">
                <span className="flex min-w-0 items-center gap-1.5"><Badge color={stageColor(x.color)}>{x.name}</Badge><span className="truncate text-[11px] text-slate-400">{x.pipeline}</span></span>
                <Progress value={x.n} max={maxStage} />
                <span className="text-right font-semibold tabular text-slate-900">{x.n}</span>
                <span className="text-right tabular text-slate-500">{moneyShort(x.sum)}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={`Mijozlar soni · ${st.clients}`} description={`Holat bo'yicha; yashil — ${perLabel} qo'shilganlar (${st.clientsNew})`} />
          <div className="grid gap-2.5">
            {st.statuses.map((x) => (
              <Link key={x.status} href={`/crm/voronka`} className="grid grid-cols-[8rem_minmax(0,1fr)_3.5rem_2.5rem] items-center gap-3 text-[13px] hover:opacity-80">
                <Badge color={STATUS_COLOR[x.status]}>{STATUS_LABEL[x.status]}</Badge>
                <Progress value={x.n} max={maxStatus} />
                <span className="text-right font-semibold tabular text-slate-900">{x.n}</span>
                <span className="text-right tabular">{plus(x.added)}</span>
              </Link>
            ))}
          </div>
        </Card>
        <Card>
          <CardHeader title="Mijozlar xodimlar bo'yicha" description={`Mas'ul xodim; yashil — ${perLabel} qo'shilganlar`} />
          {st.owners.length === 0 ? <p className="text-sm text-slate-500">Ma&apos;lumot yo&apos;q</p> : (
            <div className="grid gap-2.5">
              {st.owners.map((x) => (
                <div key={x.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3.5rem_2.5rem] items-center gap-3 text-[13px]">
                  <span className="truncate font-medium text-slate-800">{x.name}</span>
                  <Progress value={x.n} max={maxOwner} tone="warning" />
                  <span className="text-right font-semibold tabular text-slate-900">{x.n}</span>
                  <span className="text-right tabular">{plus(x.added)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-6">
        <StatCard label="Kiruvchi qo'ng'iroqlar" value={st.callsIn} hint={perLabel} icon={PhoneIncoming} tone="success" href="/crm/jurnal?q=in" />
        <StatCard label="Chiquvchi qo'ng'iroqlar" value={st.callsOut} hint={perLabel} icon={PhoneOutgoing} href="/crm/jurnal?q=out" />
        <StatCard label="O'tkazib yuborilgan" value={st.callsMissed} hint={perLabel} icon={PhoneMissed} tone={st.callsMissed ? "danger" : "default"} href="/crm/jurnal?q=missed" />
        <StatCard label="Gaplashuv vaqti" value={mmss(st.talkSec)} hint="daqiqa:soniya" icon={PhoneIncoming} />
        <StatCard label="Izohlar" value={st.notes} hint={`${perLabel} yozilgan`} icon={MessageSquareText} />
        <StatCard label="Muvaffaqiyatli" value={st.wins} hint={`zayavka: ${st.orders}`} icon={Trophy} tone={st.wins ? "success" : "default"} />
      </div>

      <Card className="mt-4">
        <CardHeader title="Xodimlar faolligi" description={`${perLabel}: yozilgan aloqalar, qo'ng'iroqlar va gaplashuv vaqti`} />
        <Table>
          <thead><tr><Th>Xodim</Th><Th right>Aloqalar</Th><Th right>Qo&apos;ng&apos;iroqlar</Th><Th right>Gaplashuv</Th><Th>Faollik</Th></tr></thead>
          <tbody>
            {st.people.length === 0 && <Empty text="Davrda faollik yo'q" />}
            {st.people.map((p) => {
              const max = Math.max(1, ...st.people.map((x) => x.contacts + x.calls));
              return (
                <Tr key={p.name}>
                  <Td>{p.name}</Td><Td right>{p.contacts}</Td><Td right>{p.calls}</Td><Td right>{mmss(p.talkSec)}</Td>
                  <Td><div className={cn("w-40")}><Progress value={p.contacts + p.calls} max={max} tone="success" /></div></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
