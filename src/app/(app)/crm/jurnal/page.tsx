import Link from "next/link";
import { PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Settings } from "lucide-react";
import { Card, EmptyState, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { crmUsers, telLink } from "@/lib/crm/clients";
import { addDaysIso, shortIso, tzTime } from "@/lib/crm/dates";
import { DateNav } from "./date-nav";
import { callJournal } from "@/lib/crm/callcenter";
import { callScope, crmOwnOnly } from "@/lib/crm/scope";
import { db } from "@/lib/db";
import { mmss } from "@/lib/pbx/me";
import { T } from "@/lib/crm/labels";
import { todayList } from "@/lib/crm/today";
import { refreshStaleStatuses } from "@/lib/crm/orders";
import { canPbxCall } from "@/lib/pbx/me";
import { DueTable } from "./due-table";
import { JournalSearch } from "./journal-search";
import { CallsTable } from "./calls-table";
import { FilterSelect } from "../mijozlar/filters";

const VIEWS = ["now", "overdue", "today", "tomorrow", "later"] as const;
type View = (typeof VIEWS)[number];

const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentyabr", "oktyabr", "noyabr", "dekabr"];
const WEEKDAYS = ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"];
/** «30-noyabr 2026, dushanba» */
function dayTitle(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${WEEKDAYS[d.getUTCDay()]}`;
}

type SP = { v?: string; kim?: string; xodim?: string; q?: string; kun?: string; s?: string };

/**
 * Jurnal (CRM_SPEC 5.1, avvalgi «Bugun»): kimga qo'ng'iroq qilish kerak (O'tib ketgan · Bugun · Ertaga · Keyingi) va tanlangan
 * kunning barcha qo'ng'iroqlari (Chiquvchi · Kiruvchi · O'tkazib yuborilgan filtri). Standart — hammasi; «Meniki» — o'z mijozlari.
 */
export default async function CrmJournal({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm");
  const sp = await searchParams;
  const manager = canDo(s, "crm", "manage");
  const view: View = (VIEWS as readonly string[]).includes(sp.v ?? "") ? (sp.v as View) : "now";
  const ownOnly = crmOwnOnly(s);
  const mineOnly = ownOnly || sp.kim === "men";
  const ownerId = mineOnly ? s.userId : manager && sp.xodim ? sp.xodim : null;
  await refreshStaleStatuses(); // «Ishlayotgan» → «Eski mijoz» (vaqt o'tishi bilan), soatiga bir marta
  const [{ today, rows, counts }, users, pbx] = await Promise.all([
    todayList({ ownerId }), manager ? crmUsers() : [], canPbxCall(s.userId),
  ]);
  // Qidiruv (har kiritishda): raqamning istalgan qismi yoki ism
  const sq = (sp.s ?? "").trim().toLowerCase();
  const sd = sq.replace(/\D/g, "");
  const hit = (name: string | null | undefined, ph: string | null | undefined) =>
    !sq || (!!name && name.toLowerCase().includes(sq)) || (sd.length >= 2 && (ph ?? "").replace(/\D/g, "").includes(sd));
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.kun ?? "") && sp.kun! < today ? sp.kun! : today;
  const isToday = day === today;
  const shown = rows.filter((r) => (view === "now" ? r.bucket === "overdue" || r.bucket === "today" : r.bucket === view) && hit(r.name, r.phone));
  const canWrite = canDo(s, "crm", "contact");

  // Tanlangan kunning qo'ng'iroqlari: o'zinikilar yoki tanlangan xodim; o'tkazib yuborilganlar hech kimga bog'lanmagan — hammaga ko'rinadi
  const qDir = sp.q === "out" ? "OUT" : sp.q === "in" ? "IN" : sp.q === "missed" ? "MISSED" : undefined;
  const callUser = ownerId;
  const all = (await callJournal({ from: day, to: day, userId: null, scope: callScope(s) })).rows;
  const mine = callUser ? new Set((await db.crmCall.findMany({
    where: { startedAt: { gte: new Date(`${day}T00:00:00+05:00`), lt: new Date(`${addDaysIso(day, 1)}T00:00:00+05:00`) }, userId: callUser }, select: { id: true },
  })).map((m) => m.id)) : null;
  const scoped = mine ? all.filter((k) => k.direction === "MISSED" || mine.has(k.id)) : all;
  const callN = (d: string) => scoped.filter((k) => k.direction === d).length;
  // Natija bo'yicha: gaplashildi — suhbat bo'lgan; ko'tarmadi — tugagan, lekin suhbatsiz (o'tkazib yuborilgan ham, javobsiz chiquvchi ham)
  const talked = (k: (typeof scoped)[number]) => k.talkSec > 0;
  const noAnswer = (k: (typeof scoped)[number]) => k.state === "ENDED" && k.talkSec === 0;
  const calls = (qDir ? scoped.filter((k) => k.direction === qDir) : sp.q === "talk" ? scoped.filter(talked) : sp.q === "noans" ? scoped.filter(noAnswer) : scoped)
    .filter((k) => hit(k.customer?.name, k.phone));

  const href = (p: Partial<SP>) => {
    const q = new URLSearchParams(Object.entries({ v: view === "now" ? undefined : view, kim: sp.kim, xodim: sp.xodim, q: sp.q, kun: isToday ? undefined : day, s: sp.s, ...p })
      .filter((e): e is [string, string] => !!e[1]));
    return `/crm/jurnal${q.size ? `?${q}` : ""}`;
  };
  const callChips = [
    { key: "out", label: "Chiquvchi", n: callN("OUT"), Icon: PhoneOutgoing, tone: "border-blue-200 bg-blue-50 text-blue-700" },
    { key: "in", label: "Kiruvchi", n: callN("IN"), Icon: PhoneIncoming, tone: "border-emerald-200 bg-emerald-50 text-emerald-700" },
    { key: "missed", label: "O'tkazib yuborilgan", n: callN("MISSED"), Icon: PhoneMissed, tone: "border-red-200 bg-red-50 text-red-700" },
    { key: "talk", label: "Gaplashildi", n: scoped.filter(talked).length, Icon: PhoneCall, tone: "border-emerald-200 bg-white text-emerald-700" },
    { key: "noans", label: "Ko'tarmadi", n: scoped.filter(noAnswer).length, Icon: PhoneOff, tone: "border-red-200 bg-white text-red-700" },
  ];
  const chips: { key: View; label: string; n: number; tone: string }[] = [
    { key: "overdue", label: T.today.overdue, n: counts.overdue, tone: "border-red-200 bg-red-50 text-red-700" },
    { key: "today", label: T.today.today, n: counts.today, tone: "border-blue-200 bg-blue-50 text-blue-700" },
    { key: "tomorrow", label: T.today.tomorrow, n: counts.tomorrow, tone: "border-slate-200 bg-white text-slate-600" },
    { key: "later", label: T.today.later, n: counts.later, tone: "border-slate-200 bg-white text-slate-600" },
  ];
  const chip = "inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-[13px] font-semibold leading-none transition";

  return (
    <div className="w-full">
      <PageHeader title="Jurnal" back={false} subtitle={`${T.today.count(counts.overdue + counts.today)} · ${scoped.length} ta qo'ng'iroq`}
        action={manager ? <LinkButton href="/crm/sozlamalar" variant="secondary" size="sm"><Settings size={14} /> Sozlamalar</LinkButton> : undefined} />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <DateNav day={day} />
        {!ownOnly && <Tabs current={mineOnly ? "mine" : "all"} scroll={false} items={[
          { key: "all", label: "Hammasi", href: href({ kim: undefined }) },
          { key: "mine", label: "Meniki", href: href({ kim: "men", xodim: undefined }) },
        ]} />}
        {manager && !mineOnly && <FilterSelect name="xodim" value={sp.xodim ?? ""} placeholder={T.clients.allOwners} options={users.map((u) => ({ id: u.id, label: u.fullName }))} />}
        <JournalSearch value={sp.s ?? ""} />
      </div>

      {/* Filtrlar — bitta qatorda: mijozlar (kimga qo'ng'iroq qilish kerak) | qo'ng'iroq turi */}
      <div className="mb-4 flex items-center gap-2 overflow-x-auto px-0.5 py-1">
        {isToday && chips.map((c) => {
          const on = view === c.key || (view === "now" && (c.key === "overdue" || c.key === "today"));
          return (
            <Link key={c.key} href={href({ v: view === c.key ? undefined : c.key })} scroll={false} aria-current={view === c.key ? "page" : undefined}
              className={cn(chip, c.tone, on ? "ring-2 ring-current/30" : "opacity-70")}>
              {c.label} <span className="tabular">· {c.n}</span>
            </Link>
          );
        })}
        {isToday && <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-slate-200" />}
        {callChips.map((c) => {
          const on = sp.q === c.key;
          return (
            <Link key={c.key} href={href({ q: on ? undefined : c.key })} scroll={false} aria-current={on ? "page" : undefined}
              className={cn(chip, c.tone, on ? "ring-2 ring-current/30" : "opacity-70")}>
              <c.Icon size={15} /> {c.label} <span className="tabular">· {c.n}</span>
            </Link>
          );
        })}
      </div>

      {/* Kun sarlavhasi */}
      <div className="mb-3 flex items-baseline gap-3 border-b border-slate-200 pb-2">
        <h2 className="text-xl font-bold text-slate-900">{dayTitle(day)}</h2>
        <span className="text-[13px] font-medium text-slate-500">{isToday ? "bugun" : day === addDaysIso(today, -1) ? "kecha" : ""}</span>
      </div>

      {isToday && !sp.q && (
        <section className="mb-5">
          <h3 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-slate-500">Aloqa qilish kerak · {shown.length}</h3>
          {shown.length === 0 ? <EmptyState title={view === "now" ? T.today.empty : T.today.emptyOther} /> : (
            <Card padded={false}>
              <DueTable pbx={pbx} canWrite={canWrite} canTask={canDo(s, "crm", "task")} manager={manager} myId={s.userId}
                users={users.map((u) => ({ id: u.id, label: u.fullName }))}
                rows={shown.map((r) => ({
                  id: r.id, name: r.name, status: r.status, phoneFmt: r.phone ? formatPhone(r.phone) : null, owner: r.owner, tel: telLink(r.phone),
                  due: r.bucket === "overdue" ? T.today.overdueAt(shortIso(r.next, today)) : r.bucket === "today" ? T.today.today : r.bucket === "tomorrow" ? T.today.tomorrow : shortIso(r.next, today),
                  dueTone: r.bucket === "overdue" ? "red" : r.bucket === "today" ? "blue" : "slate",
                  last: [r.lastLabel, r.lastNote].filter(Boolean).join(" — ") || null,
                }))} />
            </Card>
          )}
        </section>
      )}

      <section>
        <h3 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-slate-500">Qo&apos;ng&apos;iroqlar · {calls.length}</h3>
        {calls.length === 0 ? <EmptyState title="Bu kunda qo'ng'iroq yo'q" /> : (
          <Card padded={false}>
            <CallsTable pbx={pbx} canWrite={canWrite} canTask={canDo(s, "crm", "task")} manager={manager} myId={s.userId}
              users={users.map((u) => ({ id: u.id, label: u.fullName }))}
              rows={calls.map((k) => ({
                id: k.id, time: tzTime(k.startedAt), direction: k.direction,
                bad: k.direction === "MISSED" || (k.direction === "OUT" && k.talkSec === 0 && k.state === "ENDED"),
                title: k.customer?.name ?? (k.phone ? formatPhone(k.phone) : "Raqam yashirin"),
                phone: k.phone, phoneFmt: k.phone ? formatPhone(k.phone) : null, user: k.user?.fullName ?? null,
                outcome: k.talkSec > 0 ? `${mmss(k.talkSec)} gaplashildi` : k.state === "ENDED" ? "javob bo'lmadi" : "davom etmoqda",
                customerId: k.customer?.id ?? null, customerName: k.customer?.name ?? null, tel: k.phone ? telLink(k.phone) : null, needContact: !k.contactId,
              }))} />
          </Card>
        )}
      </section>
    </div>
  );
}
