import Link from "next/link";
import { notFound } from "next/navigation";
import { AlarmClock, Ban, CalendarClock, ClipboardList, ClipboardPlus, ExternalLink, History, ListTodo, MessageCircle, Pencil, Send, StickyNote } from "lucide-react";
import { Badge, Card, CardHeader, EmptyState, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canSeeClient } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { date, money } from "@/lib/format";
import { dbToIso, fullIso } from "@/lib/crm/dates";
import { formatPhone } from "@/lib/phone";
import { orderTotal } from "@/lib/order-total";
import { clientCard, telLink, telegramLink } from "@/lib/crm/clients";
import { ACTIVITY_COLOR, ACTIVITY_LABEL, FUNNEL_STAGES, GROUP_COLOR, STATUS_COLOR, STATUS_LABEL, T, TASK_KIND_LABEL } from "@/lib/crm/labels";
import { OrderStatusBadge } from "../../../orders/status";
import { CancelContact } from "./cancel-contact";
import { CallButton } from "../../call-button";
import { canPbxCall, mmss } from "@/lib/pbx/me";
import { db } from "@/lib/db";
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { orderPayments, PAY_COLOR, PAY_LABEL } from "@/lib/crm/order-pay";
import { clientTimeline, openTasks, type FeedItem } from "@/lib/crm/timeline";
import { crmOptions, crmUsers } from "@/lib/crm/clients";
import { InfoEdit } from "./info-edit";
import { BlockControl, Composer, ExtraPhones, TagPicker, TaskActions } from "./card-ui";
import { customerDeals, stageColor } from "@/lib/crm/deals";
import { Handshake, Plus } from "lucide-react";

/** Zayavka holati CRM tilida (CRM_SPEC 3.3): Yangi / Tasdiqlandi / Yuk xati berildi / Yetkazildi / Bekor qilindi */
/** Qo'ng'iroq vaqti Toshkent bo'yicha: «27.11 14:05» */
const dateTimeTz = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");

function orderStage(status: string, trips: number): string {
  if (status === "CANCELLED") return "Bekor qilindi";
  if (status === "DELIVERED" || status === "CLOSED") return "Yetkazildi";
  if (trips > 0) return "Yuk xati berildi";
  if (status === "CONFIRMED" || status === "IN_PRODUCTION") return "Tasdiqlandi";
  return "Yangi";
}

const bigBtn = "flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl border px-1 text-center text-[12px] font-medium leading-tight transition sm:text-[13px]";

export default async function CrmClientCard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const s = await requirePage("/crm/mijozlar");
  const { id } = await params;
  const { t: feedTab = "all" } = await searchParams;
  if (!(await canSeeClient(s, id))) notFound(); // faqat o'z mijozlarini ko'radigan xodim
  const card = await clientCard(id);
  if (!card) notFound();
  const { c, position, activity, status } = card;
  const tel = telLink(c.phone);
  const tg = telegramLink(c.phone);
  const canEdit = canDo(s, "crm", "client");
  const canOrder = canDo(s, "orders", "create");
  const canContact = canDo(s, "crm", "contact");
  const canTask = canDo(s, "crm", "task");
  const manager = canDo(s, "crm", "manage");
  const records = canDo(s, "crm", "records");
  const phone = c.phone ? formatPhone(c.phone) : null;
  const [pays, pbx, feed, tasks, tagRows, users, blockedBy, deals, opts] = await Promise.all([
    orderPayments([id]),
    canPbxCall(s.userId),
    clientTimeline(id),
    openTasks(id),
    db.crmOption.findMany({ where: { kind: "TAG", OR: [{ isActive: true }, { tagClients: { some: { customerId: id } } }] }, orderBy: [{ sort: "asc" }, { label: "asc" }], select: { id: true, label: true, tagClients: { where: { customerId: id }, select: { customerId: true } } } }),
    manager ? crmUsers(c.ownerId) : Promise.resolve([]),
    c.crmBlockedById ? db.user.findUnique({ where: { id: c.crmBlockedById }, select: { fullName: true } }) : Promise.resolve(null),
    customerDeals(id),
    crmOptions([c.sourceId, c.clientTypeId]),
  ]);
  const FEED_TABS: { key: string; label: string; kinds: FeedItem["kind"][] }[] = [
    { key: "all", label: "Hammasi", kinds: ["contact", "call", "note", "task", "order"] },
    { key: "calls", label: "Qo'ng'iroqlar", kinds: ["call"] },
    { key: "contacts", label: "Aloqalar", kinds: ["contact"] },
    { key: "notes", label: "Izohlar", kinds: ["note"] },
    { key: "tasks", label: "Vazifalar", kinds: ["task"] },
    { key: "jurnal", label: "Jurnal", kinds: ["audit", "contact", "call", "note", "task", "order"] },
  ];
  const ft = FEED_TABS.find((x) => x.key === feedTab) ?? FEED_TABS[0];
  const shown = feed.filter((f) => ft.kinds.includes(f.kind));
  const count = (k: FeedItem["kind"]) => feed.filter((f) => f.kind === k).length;
  const now = Date.now();

  return (
    <div className="w-full">
      <PageHeader title={c.name} back={{ href: "/crm/mijozlar", label: T.clients.title }}
        subtitle={[c.source?.label, c.owner?.fullName].filter(Boolean).join(" · ") || undefined}
        action={canEdit ? <LinkButton href={`/crm/mijozlar/${id}/tahrir`} variant="secondary" size="sm"><Pencil size={14} /> {T.card.edit}</LinkButton> : undefined} />
      <div className="-mt-4 mb-4 flex flex-wrap gap-2">
        {c.crmAt ? <Badge color={STATUS_COLOR[status]}>{STATUS_LABEL[status]}</Badge> : <Badge>{T.clients.notCrm}</Badge>}
        <Badge color={ACTIVITY_COLOR[activity]}>{ACTIVITY_LABEL[activity]}</Badge>
        {c.crmBlockedAt && <Badge color="red">Blokda</Badge>}
      </div>

      {c.crmBlockedAt && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <Ban size={18} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Mijoz blokda</div>
            <div className="text-[13px]">{c.crmBlockReason}{blockedBy ? ` — ${blockedBy.fullName}` : ""}, {date(c.crmBlockedAt)}</div>
          </div>
          {canDo(s, "crm", "block") && <BlockControl customerId={id} blocked />}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start">
        {/* Chap ustun: ma'lumotlar */}
        <div className="grid gap-4">
          <div className="grid grid-cols-4 gap-2">
            <CallButton customerId={id} tel={tel} pbx={pbx && !!tel} variant="big" label={T.card.call} />
            {tg ? <a href={tg} target="_blank" rel="noopener noreferrer" className={cn(bigBtn, "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100")}><Send size={20} />{T.card.telegram}</a>
              : <span className={cn(bigBtn, "border-slate-200 text-slate-300")}><Send size={20} />{T.card.telegram}</span>}
            {canContact ? <Link href={`/crm/mijozlar/${id}/aloqa`} prefetch={false} className={cn(bigBtn, "border-slate-900 bg-slate-900 text-white hover:bg-slate-800")}><MessageCircle size={20} />{T.card.writeContact}</Link>
              : <span className={cn(bigBtn, "border-slate-200 text-slate-300")}><MessageCircle size={20} />{T.card.writeContact}</span>}
            {canOrder ? <Link href={`/orders/new?customer=${id}`} className={cn(bigBtn, "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100")}><ClipboardPlus size={20} />{T.card.order}</Link>
              : <span className={cn(bigBtn, "border-slate-200 text-slate-300")}><ClipboardPlus size={20} />{T.card.order}</span>}
          </div>

          <Card>
            <CardHeader title={`Sdelkalar${deals.length ? ` · ${deals.length}` : ""}`} icon={Handshake}
              action={canDo(s, "crm", "deal") ? <LinkButton href={`/crm/sdelkalar/new?mijoz=${id}`} variant="secondary" size="sm"><Plus size={14} /> Sdelka</LinkButton> : undefined} />
            {deals.length === 0 ? <p className="text-[13px] text-slate-400">Sdelka yo&apos;q</p> : (
              <ul className="divide-y divide-slate-100">
                {deals.map((d) => (
                  <li key={d.id}>
                    <Link href={`/crm/sdelkalar/${d.id}`} prefetch={false} className={cn("flex min-h-12 items-center justify-between gap-3 py-2 hover:bg-slate-50", d.closedAt && "opacity-70")}>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-900">{d.name}</span>
                        <span className="text-xs text-slate-500">{[d.pipeline.name, d.owner?.fullName].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <Badge color={d.stage.kind === "WON" ? "green" : d.stage.kind === "LOST" ? "red" : stageColor(d.stage.color)}>{d.stage.name}</Badge>
                        {Number(d.amount) > 0 && <span className="text-xs tabular text-slate-700">{money(d.amount)}</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Belgilar" description="Mijoz bosqichi: Doimiy, Prays berilgan…" />
            <TagPicker customerId={id} canEdit={canDo(s, "crm", "tags")} tags={tagRows.map((t) => ({ id: t.id, label: t.label, on: t.tagClients.length > 0 }))} />
          </Card>

          <Card>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">{T.card.funnel}</h2>
              <span className="text-xs text-slate-500 tabular">{position} / 7</span>
            </div>
            <div className="flex gap-1" aria-label={`${T.card.funnel}: ${position} / 7`}>
              {FUNNEL_STAGES.map((st, i) => <div key={st} title={st} className={cn("h-2.5 flex-1 rounded-full", i < position ? "bg-emerald-500" : "bg-slate-200")} />)}
            </div>
            <p className="mt-2 text-[13px] text-slate-600">
              {position > 0 && <span className="font-medium text-slate-900">{FUNNEL_STAGES[position - 1]}</span>}
              {position > 0 && position < 7 && " · "}
              {position < 7 ? `${T.card.next}: ${FUNNEL_STAGES[position]}` : ` — ${T.card.funnelDone}`}
            </p>
          </Card>

          <Card>
            <CardHeader title={T.card.info} description={canEdit ? "Ustiga bosib to'ldiring" : undefined} />
            <InfoEdit customerId={id} canEdit={canEdit} items={[
              { label: T.field.phone, field: "phone", type: "tel", value: phone ?? "", placeholder: "+998 90 123 45 67",
                view: tel && phone ? <a href={tel} className="font-medium text-slate-900 underline-offset-2 hover:underline">{phone}</a> : "—" },
              { label: T.field.contactPerson, field: "contactPerson", value: c.contactPerson ?? "", view: c.contactPerson || "—" },
              { label: T.field.region, field: "region", value: c.region ?? "", view: c.region || "—", placeholder: "Toshkent, Chilonzor…" },
              { label: T.field.source, field: "sourceId", type: "select", required: true, value: c.sourceId ?? "", view: c.source?.label ?? "—",
                options: opts.SOURCE.map((o) => ({ id: o.id, label: o.label })) },
              manager
                ? { label: T.field.owner, field: "ownerId", type: "select", value: c.ownerId ?? "", view: c.owner?.fullName ?? "—", options: users.map((u) => ({ id: u.id, label: u.fullName })) }
                : { label: T.field.owner, view: c.owner?.fullName ?? "—" },
              { label: T.field.nextContact, view: c.nextContactAt ? fullIso(dbToIso(c.nextContactAt)) : "—" },
              { label: T.field.clientType, field: "clientTypeId", type: "select", value: c.clientTypeId ?? "", view: c.clientType?.label ?? "—",
                options: opts.CLIENT_TYPE.map((o) => ({ id: o.id, label: o.label })) },
              { label: T.field.objectType, field: "objectType", value: c.objectType ?? "", view: c.objectType || "—" },
              { label: T.field.inn, field: "inn", value: c.inn ?? "", view: c.inn || "—", placeholder: "9 raqam" },
              { label: T.field.link, field: "link", type: "url", value: c.link ?? "", placeholder: "https://…",
                view: c.link ? <a href={c.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-blue-700 hover:underline">{c.link.replace(/^https?:\/\//, "").slice(0, 48)} <ExternalLink size={12} /></a> : "—" },
              { label: T.field.note, field: "crmNote", type: "textarea", value: c.crmNote ?? "", view: c.crmNote ? <span className="whitespace-pre-line">{c.crmNote}</span> : "—" },
            ]} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              {canDo(s, "customers", "edit") ? <Link href={`/customers/${id}`} className="inline-flex items-center gap-1 text-[13px] text-slate-500 hover:text-slate-900">{T.card.erpCard} <ExternalLink size={12} /></Link> : <span />}
              {!c.crmBlockedAt && canDo(s, "crm", "block") && <BlockControl customerId={id} blocked={false} />}
            </div>
          </Card>

          <Card>
            <CardHeader title={`Qo'shimcha kontaktlar${c.extraPhones.length ? ` · ${c.extraPhones.length}` : ""}`} icon={Phone} description="Zavodning boshqa xodimlari raqami" />
            <ExtraPhones customerId={id} phones={c.extraPhones} canEdit={canEdit} />
          </Card>

          <Card>
            <CardHeader title={T.card.orders} description={c.orders.length ? String(c.orders.length) : undefined} />
            {c.orders.length === 0 ? <EmptyState title={T.card.noOrders} /> : (
              <ul className="divide-y divide-slate-100">
                {c.orders.map((o) => (
                  <li key={o.id}>
                    <Link href={`/orders/${o.id}`} prefetch={false} className="flex min-h-14 items-center justify-between gap-3 py-2 hover:bg-slate-50">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900">№{o.orderNo}{o.crmContactId && <span className="ml-1.5 text-xs font-normal text-emerald-700">· CRM</span>}</div>
                        <div className="text-xs text-slate-500">{date(o.date)} · {orderStage(o.status, o._count.trips)}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 text-right">
                        <span className="text-sm font-medium tabular text-slate-900">{money(orderTotal(o))}</span>
                        {(() => {
                          const p = pays.get(o.id);
                          if (!p) return <OrderStatusBadge status={o.status} />;
                          return <span className="flex items-center gap-1.5"><Badge color={PAY_COLOR[p.status]}>{PAY_LABEL[p.status]}</Badge>{p.status === "PARTIAL" && <span className="text-xs tabular text-slate-500">{money(p.paid)}</span>}</span>;
                        })()}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* O'ng ustun: rejadagi vazifalar, yozish maydoni va umumiy tarix */}
        <div className="grid gap-4">
          {tasks.length > 0 && (
            <Card>
              <CardHeader title={`Rejada · ${tasks.length}`} icon={CalendarClock} />
              <ul className="grid gap-2">
                {tasks.map((t) => {
                  const late = t.dueAt.getTime() < now;
                  return (
                    <li key={t.id} className={cn("rounded-lg border px-3 py-2", late ? "border-red-200 bg-red-50/60" : "border-slate-200")}>
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className={cn("inline-flex items-center gap-1 font-medium", late ? "text-red-700" : "text-slate-700")}>{late ? <AlarmClock size={14} /> : <CalendarClock size={14} />} {dateTimeTz(t.dueAt)}</span>
                        <Badge>{TASK_KIND_LABEL[t.kind] ?? t.kind}</Badge>
                        <span className="text-slate-500">{t.assignee.fullName}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-900">{t.text}</p>
                      {canTask && <div className="mt-1.5"><TaskActions id={t.id} /></div>}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          <Composer customerId={id} canTask={canTask} manager={manager} myId={s.userId} users={users.map((u) => ({ id: u.id, label: u.fullName }))} />

          <Card padded={false}>
            <div className="px-4 pt-4"><CardHeader title="Tarix" icon={History} description={`${count("call")} qo'ng'iroq · ${count("contact")} aloqa · ${count("note")} izoh · ${count("task")} vazifa`} /></div>
            <div className="px-4"><Tabs current={ft.key} scroll={false} className="mb-2" items={FEED_TABS.map((x) => ({ key: x.key, label: x.label, href: `/crm/mijozlar/${id}${x.key === "all" ? "" : `?t=${x.key}`}` }))} /></div>
            {shown.length === 0 ? <div className="px-4 pb-4"><EmptyState title={T.card.noHistory} /></div> : (
              <ol className="relative mx-4 mb-4 border-l border-slate-200">
                {shown.map((f) => <FeedRow key={`${f.kind}-${f.id}`} f={f} records={records} manager={manager} />)}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

const DIR_LABEL: Record<string, string> = { IN: "Kiruvchi qo'ng'iroq", OUT: "Chiquvchi qo'ng'iroq", MISSED: "O'tkazib yuborilgan qo'ng'iroq" };

function FeedRow({ f, records, manager }: { f: FeedItem; records: boolean; manager: boolean }) {
  const when = dateTimeTz(f.at);
  const dot = (cls: string) => <span aria-hidden className={cn("absolute -left-[5px] top-2 h-2.5 w-2.5 rounded-full border-2 border-white", cls)} />;
  const meta = (parts: (string | null | undefined)[]) => <div className="text-[12px] text-slate-500">{parts.filter(Boolean).join(" · ")}</div>;
  if (f.kind === "call") {
    const Icon = f.d.direction === "MISSED" ? PhoneMissed : f.d.direction === "OUT" ? PhoneOutgoing : PhoneIncoming;
    const bad = f.d.direction === "MISSED" || f.d.talkSec === 0;
    return (
      <li className="relative py-2.5 pl-4">
        {dot(bad ? "bg-red-400" : "bg-emerald-500")}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Icon size={15} className={bad ? "text-red-600" : "text-emerald-600"} />
          <Link href={`/crm/callcenter/${f.id}`} prefetch={false} className="font-medium text-slate-900 hover:underline">{DIR_LABEL[f.d.direction] ?? "Qo'ng'iroq"}</Link>
          <span className="ml-auto tabular text-slate-700">{f.d.state !== "ENDED" ? "davom etmoqda" : f.d.talkSec > 0 ? mmss(f.d.talkSec) : "javob bo'lmadi"}</span>
        </div>
        {meta([when, f.d.user, f.d.ext ? `ichki ${f.d.ext}` : null])}
        {records && f.d.talkSec > 0 && f.d.state === "ENDED" && <audio controls preload="none" src={`/api/pbx/record/${f.d.uuid}`} className="mt-1.5 h-9 w-full max-w-md" />}
      </li>
    );
  }
  if (f.kind === "contact") {
    return (
      <li className={cn("relative py-2.5 pl-4", f.d.cancelled && "opacity-50")}>
        {dot("bg-slate-500")}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <MessageCircle size={15} className="text-slate-500" />
          <span className="font-medium text-slate-900">Aloqa</span>
          {f.d.result ? <Badge color={GROUP_COLOR[f.d.result.group as keyof typeof GROUP_COLOR]}>{f.d.result.label}</Badge> : <Badge>{T.card.noResult}</Badge>}
          {f.d.cancelled && <Badge color="red" dot={false}>{T.card.cancelled}</Badge>}
        </div>
        {meta([when, f.d.channel, f.d.user, f.d.product, f.d.price ? money(f.d.price) : null])}
        {f.d.note && <p className="mt-1 whitespace-pre-line text-sm text-slate-800">{f.d.note}</p>}
        {f.d.cancelled && f.d.cancelReason && <p className="mt-1 text-xs text-red-600">{f.d.cancelReason}{f.d.cancelledBy ? ` — ${f.d.cancelledBy}` : ""}</p>}
        {manager && !f.d.cancelled && <CancelContact id={f.id} />}
      </li>
    );
  }
  if (f.kind === "note") {
    return (
      <li className="relative py-2.5 pl-4">
        {dot("bg-amber-400")}
        <div className="flex items-center gap-2 text-sm"><StickyNote size={15} className="text-amber-600" /><span className="font-medium text-slate-900">Izoh</span></div>
        {meta([when, f.d.user])}
        <p className="mt-1 whitespace-pre-line rounded-lg bg-amber-50/70 px-3 py-2 text-sm text-slate-800">{f.d.text}</p>
      </li>
    );
  }
  if (f.kind === "task") {
    const done = !!f.d.doneAt;
    return (
      <li className={cn("relative py-2.5 pl-4", f.d.cancelled && "opacity-50")}>
        {dot(done ? "bg-emerald-500" : f.d.cancelled ? "bg-slate-300" : "bg-violet-500")}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <ListTodo size={15} className="text-violet-600" />
          <span className="font-medium text-slate-900">Vazifa · {TASK_KIND_LABEL[f.d.kind] ?? f.d.kind}</span>
          {done ? <Badge color="green">Bajarildi</Badge> : f.d.cancelled ? <Badge>Bekor qilindi</Badge> : <Badge color="violet">Muddat {dateTimeTz(f.d.dueAt)}</Badge>}
        </div>
        {meta([done ? `${dateTimeTz(f.d.doneAt!)} · ${f.d.doneBy ?? ""}` : when, `qo'ydi: ${f.d.createdBy}`, `mas'ul: ${f.d.assignee}`])}
        <p className={cn("mt-1 text-sm text-slate-800", done && "line-through decoration-slate-400")}>{f.d.text}</p>
        {f.d.result && <p className="mt-1 text-[13px] text-emerald-800">Natija: {f.d.result}</p>}
      </li>
    );
  }
  if (f.kind === "order") {
    return (
      <li className="relative py-2.5 pl-4">
        {dot("bg-amber-500")}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <ClipboardList size={15} className="text-amber-700" />
          <Link href={`/orders/${f.id}`} prefetch={false} className="font-medium text-slate-900 hover:underline">Zayavka №{f.d.orderNo}</Link>
          <OrderStatusBadge status={f.d.status as Parameters<typeof OrderStatusBadge>[0]["status"]} />
          <span className="ml-auto tabular text-slate-700">{money(f.d.total)}</span>
        </div>
        {meta([when])}
      </li>
    );
  }
  return (
    <li className="relative py-1.5 pl-4 text-[12px] text-slate-500">
      {dot("bg-slate-300")}
      {when} · {f.d.user} · {f.d.action === "CREATE" ? "Mijoz yaratildi" : f.d.action === "STATUS_CHANGE" ? `Holat o'zgardi${f.d.fields.length ? `: ${f.d.fields.join(", ")}` : ""}` : `O'zgartirildi${f.d.fields.length ? `: ${f.d.fields.join(", ")}` : ""}`}
    </li>
  );
}
