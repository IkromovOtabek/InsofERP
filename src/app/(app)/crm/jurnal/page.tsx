import Link from "next/link";
import { MessageCircle, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Settings } from "lucide-react";
import { Badge, Card, EmptyState, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { crmUsers, telLink } from "@/lib/crm/clients";
import { addDaysIso, shortIso, tzDateTime, tzTime } from "@/lib/crm/dates";
import { DateNav } from "./date-nav";
import { callJournal } from "@/lib/crm/callcenter";
import { db } from "@/lib/db";
import { mmss } from "@/lib/pbx/me";
import { STATUS_COLOR, STATUS_LABEL, T } from "@/lib/crm/labels";
import { todayList, type TodayBucket } from "@/lib/crm/today";
import { refreshStaleStatuses } from "@/lib/crm/orders";
import { canPbxCall } from "@/lib/pbx/me";
import { CallNumber } from "../callcenter/ui";
import { UnsavedCard } from "../unsaved-card";
import { unsavedNumbers } from "@/lib/crm/unsaved";
import { CallButton } from "../call-button";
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

type SP = { v?: string; kim?: string; xodim?: string; q?: string; kun?: string };

/**
 * Jurnal (CRM_SPEC 5.1, avvalgi «Bugun»): kimga qo'ng'iroq qilish kerak (O'tib ketgan · Bugun · Ertaga · Keyingi) va tanlangan
 * kunning barcha qo'ng'iroqlari (Chiquvchi · Kiruvchi · O'tkazib yuborilgan filtri). Standart — hammasi; «Meniki» — o'z mijozlari.
 */
export default async function CrmJournal({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm");
  const sp = await searchParams;
  const manager = canDo(s, "crm", "manage");
  const view: View = (VIEWS as readonly string[]).includes(sp.v ?? "") ? (sp.v as View) : "now";
  const mineOnly = sp.kim === "men";
  const ownerId = mineOnly ? s.userId : manager && sp.xodim ? sp.xodim : null;
  await refreshStaleStatuses(); // «Ishlayotgan» → «Eski mijoz» (vaqt o'tishi bilan), soatiga bir marta
  const [{ today, rows, counts }, users, pbx, unsaved] = await Promise.all([
    todayList({ ownerId }), manager ? crmUsers() : [], canPbxCall(s.userId), unsavedNumbers(),
  ]);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.kun ?? "") && sp.kun! < today ? sp.kun! : today;
  const isToday = day === today;
  const shown = rows.filter((r) => (view === "now" ? r.bucket === "overdue" || r.bucket === "today" : r.bucket === view));
  const canWrite = canDo(s, "crm", "contact");

  // Tanlangan kunning qo'ng'iroqlari: o'zinikilar yoki tanlangan xodim; o'tkazib yuborilganlar hech kimga bog'lanmagan — hammaga ko'rinadi
  const qDir = sp.q === "out" ? "OUT" : sp.q === "in" ? "IN" : sp.q === "missed" ? "MISSED" : undefined;
  const callUser = ownerId;
  const all = (await callJournal({ from: day, to: day, userId: null })).rows;
  const mine = callUser ? new Set((await db.crmCall.findMany({
    where: { startedAt: { gte: new Date(`${day}T00:00:00+05:00`), lt: new Date(`${addDaysIso(day, 1)}T00:00:00+05:00`) }, userId: callUser }, select: { id: true },
  })).map((m) => m.id)) : null;
  const scoped = mine ? all.filter((k) => k.direction === "MISSED" || mine.has(k.id)) : all;
  const callN = (d: string) => scoped.filter((k) => k.direction === d).length;
  // Natija bo'yicha: gaplashildi — suhbat bo'lgan; ko'tarmadi — tugagan, lekin suhbatsiz (o'tkazib yuborilgan ham, javobsiz chiquvchi ham)
  const talked = (k: (typeof scoped)[number]) => k.talkSec > 0;
  const noAnswer = (k: (typeof scoped)[number]) => k.state === "ENDED" && k.talkSec === 0;
  const calls = qDir ? scoped.filter((k) => k.direction === qDir) : sp.q === "talk" ? scoped.filter(talked) : sp.q === "noans" ? scoped.filter(noAnswer) : scoped;

  const href = (p: Partial<SP>) => {
    const q = new URLSearchParams(Object.entries({ v: view === "now" ? undefined : view, kim: sp.kim, xodim: sp.xodim, q: sp.q, kun: isToday ? undefined : day, ...p })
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
  const chip = "inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition";

  return (
    <div className="w-full">
      <PageHeader title="Jurnal" back={false} subtitle={`${T.today.count(counts.overdue + counts.today)} · ${scoped.length} ta qo'ng'iroq`}
        action={manager ? <LinkButton href="/crm/sozlamalar" variant="secondary" size="sm"><Settings size={14} /> Sozlamalar</LinkButton> : undefined} />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <DateNav day={day} />
        <Tabs current={mineOnly ? "mine" : "all"} scroll={false} items={[
          { key: "all", label: "Hammasi", href: href({ kim: undefined }) },
          { key: "mine", label: "Meniki", href: href({ kim: "men", xodim: undefined }) },
        ]} />
        {manager && !mineOnly && <FilterSelect name="xodim" value={sp.xodim ?? ""} placeholder={T.clients.allOwners} options={users.map((u) => ({ id: u.id, label: u.fullName }))} />}
      </div>

      {/* Filtrlar — bitta qatorda: mijozlar (kimga qo'ng'iroq qilish kerak) | qo'ng'iroq turi */}
      <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
        {isToday && chips.map((c) => {
          const on = view === c.key || (view === "now" && (c.key === "overdue" || c.key === "today"));
          return (
            <Link key={c.key} href={href({ v: view === c.key ? undefined : c.key })} scroll={false} aria-current={view === c.key ? "page" : undefined}
              className={cn(chip, c.tone, on ? "ring-2 ring-current/30" : "opacity-70")}>
              {c.label} <span className="tabular">· {c.n}</span>
            </Link>
          );
        })}
        {isToday && <span aria-hidden className="mx-1 w-px shrink-0 self-stretch bg-slate-200" />}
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

      {unsaved.total > 0 && <UnsavedCard key={unsaved.total} total={unsaved.total} canSave={canDo(s, "crm", "client")}
        rows={unsaved.rows.map((r) => ({ phone: r.phone, customerId: r.customerId, calls: r.calls, last: tzDateTime(r.lastAt), lastDir: r.lastDir }))} />}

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
              <ul className="divide-y divide-slate-100">
                {shown.map((r) => {
                  const tel = telLink(r.phone);
                  return (
                    <li key={r.id} className="flex items-stretch">
                      <Link href={`/crm/mijozlar/${r.id}`} className="min-w-0 flex-1 px-4 py-3 transition hover:bg-slate-50">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-slate-900">{r.name}</span>
                          <Badge color={STATUS_COLOR[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                        </div>
                        <div className="mt-0.5 truncate text-[13px] text-slate-500">{[r.phone ? formatPhone(r.phone) : null, r.owner].filter(Boolean).join(" · ")}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px]">
                          <DueLabel bucket={r.bucket} next={r.next} today={today} />
                          {(r.lastLabel || r.lastNote) && <span className="min-w-0 truncate text-slate-500">{T.today.lastNote}: {[r.lastLabel, r.lastNote].filter(Boolean).join(" — ")}</span>}
                        </div>
                      </Link>
                      <div className="flex shrink-0 items-center gap-1.5 pr-3">
                        {canWrite && (
                          <Link href={`/crm/mijozlar/${r.id}/aloqa?back=bugun`} aria-label={`${T.card.writeContact}: ${r.name}`}
                            className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50">
                            <MessageCircle size={18} />
                          </Link>
                        )}
                        <CallButton customerId={r.id} tel={tel} pbx={pbx && !!tel} variant="round" label={`${T.card.call}: ${r.name}`} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </section>
      )}

      <section>
        <h3 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-slate-500">Qo&apos;ng&apos;iroqlar · {calls.length}</h3>
        {calls.length === 0 ? <EmptyState title="Bu kunda qo'ng'iroq yo'q" /> : (
          <Card padded={false}>
            <ul className="divide-y divide-slate-100">
              {calls.map((k) => {
                const Icon = k.direction === "MISSED" ? PhoneMissed : k.direction === "OUT" ? PhoneOutgoing : PhoneIncoming;
                const bad = k.direction === "MISSED" || (k.direction === "OUT" && k.talkSec === 0 && k.state === "ENDED");
                return (
                  <li key={k.id} className="flex items-center gap-3 px-4 py-3">
                    <span className="w-11 shrink-0 text-[13px] font-semibold tabular text-slate-700">{tzTime(k.startedAt)}</span>
                    <Icon size={18} className={bad ? "text-red-500" : k.direction === "OUT" ? "text-blue-600" : "text-emerald-600"} />
                    <Link href={`/crm/callcenter/${k.id}`} className="min-w-0 flex-1 hover:underline">
                      <div className="truncate font-medium text-slate-900">{k.customer?.name ?? (k.phone ? formatPhone(k.phone) : "Raqam yashirin")}</div>
                      <div className="truncate text-[13px] text-slate-500">
                        {[k.customer && k.phone ? formatPhone(k.phone) : null, k.user?.fullName, k.talkSec > 0 ? `${mmss(k.talkSec)} gaplashildi` : k.state === "ENDED" ? "javob bo'lmadi" : "davom etmoqda"].filter(Boolean).join(" · ")}
                      </div>
                    </Link>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {canWrite && k.customer && !k.contactId && (
                        <Link href={`/crm/mijozlar/${k.customer.id}/aloqa?back=bugun`} aria-label={`${T.card.writeContact}: ${k.customer.name}`}
                          className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50">
                          <MessageCircle size={18} />
                        </Link>
                      )}
                      {k.phone && (k.customer
                        ? <CallButton customerId={k.customer.id} tel={telLink(k.phone)} pbx={pbx} variant="round" label={`${T.card.call}: ${k.customer.name}`} />
                        : <CallNumber phone={k.phone} pbx={pbx} label="Qayta" />)}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </section>
    </div>
  );
}

function DueLabel({ bucket, next, today }: { bucket: TodayBucket; next: string; today: string }) {
  if (bucket === "overdue") return <span className="font-medium text-red-600">{T.today.overdueAt(shortIso(next, today))}</span>;
  if (bucket === "today") return <span className="font-medium text-blue-700">{T.today.today}</span>;
  if (bucket === "tomorrow") return <span className="font-medium text-slate-700">{T.today.tomorrow}</span>;
  return <span className="font-medium text-slate-700">{shortIso(next, today)}</span>;
}
