import Link from "next/link";
import { notFound } from "next/navigation";
import { AlarmClock, CalendarClock, ExternalLink, History, ListTodo, StickyNote } from "lucide-react";
import { Badge, Card, CardHeader, DL, EmptyState, PageHeader } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canSeeClient, crmOwnOnly } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { db } from "@/lib/db";
import { dateTime, money, qty } from "@/lib/format";
import { formatPhone } from "@/lib/phone";
import { tzDateTime } from "@/lib/crm/dates";
import { crmOptions, crmUsers } from "@/lib/crm/clients";
import { dealCard, pipelines, STAGE_KIND_LABEL, stageColor } from "@/lib/crm/deals";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import { Composer, TaskActions } from "../../mijozlar/[id]/card-ui";
import { DealForm } from "../deal-form";
import { DeleteDeal, StageBar } from "./stage-bar";

/** Sdelka kartasi: bosqich chizig'i, yopish, tafsilotlar (tahrir), shu sdelkaga bog'liq vazifa va izohlar. */
export default async function DealPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requirePage("/crm/sdelkalar");
  const { id } = await params;
  const d = await dealCard(id);
  // Faqat o'z mijozlarini ko'radigan xodim: o'z sdelkasi yoki o'z mijozining sdelkasi
  if (!d || (crmOwnOnly(s) && d.ownerId !== s.userId && !(await canSeeClient(s, d.customerId)))) notFound();
  const manager = canDo(s, "crm", "manage");
  const canDeal = canDo(s, "crm", "deal");
  const canEdit = canDeal && (!d.ownerId || d.ownerId === s.userId || manager);
  const [pls, opts, users, reasons, allStages] = await Promise.all([
    pipelines(),
    crmOptions([d.productId, d.sourceId]),
    crmUsers(d.ownerId),
    db.crmOption.findMany({ where: { kind: "LOSS_REASON", isActive: true }, orderBy: [{ sort: "asc" }, { label: "asc" }], select: { id: true, label: true } }),
    db.crmStage.findMany({ where: { pipelineId: d.pipelineId, OR: [{ isActive: true }, { id: d.stageId }] }, orderBy: { sort: "asc" }, select: { id: true, name: true, kind: true } }),
  ]);
  const now = Date.now();
  const openTasks = d.tasks.filter((t) => !t.doneAt && !t.cancelledAt);
  type Item = { at: Date; key: string; node: React.ReactNode };
  const feed: Item[] = [
    ...d.notes.map((n) => ({ at: n.createdAt, key: `n${n.id}`, node: (
      <>
        <div className="flex items-center gap-2 text-sm"><StickyNote size={15} className="text-amber-600" /><span className="font-medium text-slate-900">Izoh</span></div>
        <div className="text-[12px] text-slate-500">{tzDateTime(n.createdAt)} · {n.user.fullName}</div>
        <p className="mt-1 whitespace-pre-line rounded-lg bg-amber-50/70 px-3 py-2 text-sm text-slate-800">{n.text}</p>
      </>
    ) })),
    ...d.tasks.filter((t) => t.doneAt || t.cancelledAt).map((t) => ({ at: t.doneAt ?? t.cancelledAt ?? t.createdAt, key: `t${t.id}`, node: (
      <>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <ListTodo size={15} className="text-violet-600" /><span className="font-medium text-slate-900">Vazifa · {TASK_KIND_LABEL[t.kind] ?? t.kind}</span>
          {t.doneAt ? <Badge color="green">Bajarildi</Badge> : <Badge>Bekor qilindi</Badge>}
        </div>
        <div className="text-[12px] text-slate-500">{tzDateTime(t.doneAt ?? t.cancelledAt ?? t.createdAt)}{t.doneBy ? ` · ${t.doneBy.fullName}` : ""}</div>
        <p className={cn("mt-1 text-sm text-slate-800", t.doneAt && "line-through decoration-slate-400")}>{t.text}</p>
        {t.result && <p className="mt-1 text-[13px] text-emerald-800">Natija: {t.result}</p>}
      </>
    ) })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <div className="w-full">
      <PageHeader title={d.name} back={{ href: `/crm/sdelkalar?v=${d.pipelineId}`, label: d.pipeline.name }}
        subtitle={<Link href={`/crm/mijozlar/${d.customerId}`} prefetch={false} className="inline-flex items-center gap-1 hover:underline">{d.customer.name} <ExternalLink size={12} /></Link>}
        action={canDo(s, "crm", "deal_delete") ? <DeleteDeal dealId={d.id} name={d.name} backHref={`/crm/sdelkalar?v=${d.pipelineId}`} /> : undefined} />
      <div className="-mt-4 mb-4 flex flex-wrap items-center gap-2">
        <Badge color={stageColor(d.stage.color)}>{d.stage.name}</Badge>
        {d.stage.kind !== "OPEN" && d.stage.name !== STAGE_KIND_LABEL[d.stage.kind] && <Badge color={d.stage.kind === "WON" ? "green" : d.stage.kind === "LOST" ? "red" : "slate"} dot={false}>{STAGE_KIND_LABEL[d.stage.kind]}</Badge>}
        {Number(d.amount) > 0 && <span className="text-sm font-semibold tabular text-slate-900">{money(d.amount)}</span>}
        {d.customer.crmBlockedAt && <Badge color="red">Mijoz blokda</Badge>}
      </div>

      <Card className="mb-4">
        <StageBar dealId={d.id} name={d.name} stageId={d.stageId} stages={allStages} canMove={canDeal} reasons={reasons}
          pipelines={pls.map((p) => ({ id: p.id, name: p.name }))} pipelineId={d.pipelineId} />
        {d.stage.kind === "LOST" && (d.lossReason || d.lossNote) && (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">Rad sababi: <b>{d.lossReason?.label ?? "—"}</b>{d.lossNote ? ` — ${d.lossNote}` : ""}</p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-start">
        <div className="grid gap-4">
          <Card>
            <CardHeader title="Ma'lumotlar" />
            <DL items={[
              { k: "Mijoz", v: <Link href={`/crm/mijozlar/${d.customerId}`} prefetch={false} className="font-medium text-slate-900 hover:underline">{d.customer.name}</Link> },
              { k: "Telefon", v: d.customer.phone ? formatPhone(d.customer.phone) : "—" },
              { k: "Mas'ul", v: d.owner?.fullName ?? "—" },
              { k: "Mahsulot", v: [d.product?.label, d.quantity != null ? qty(d.quantity) : null].filter(Boolean).join(" · ") || "—" },
              { k: "Nima qurilmoqda", v: d.objectType || "—" },
              { k: "Obyekt joyi", v: d.objectPlace || "—" },
              { k: "Qayerdan keldi", v: d.source?.label ?? "—" },
              { k: "Ochilgan", v: `${dateTime(d.createdAt)}${d.createdBy ? ` · ${d.createdBy.fullName}` : ""}` },
              ...(d.closedAt ? [{ k: "Yopilgan", v: dateTime(d.closedAt) }] : []),
              ...(d.amoId ? [{ k: "amoCRM", v: `#${d.amoId}` }] : []),
            ]} />
          </Card>
          {canEdit && (
            <Card>
              <CardHeader title="Tahrirlash" />
              <DealForm dealId={d.id} customerId={d.customerId} pipelines={pls} manager={manager} myId={s.userId}
                users={users.map((u) => ({ id: u.id, label: u.fullName }))} products={opts.PRODUCT} sources={opts.SOURCE}
                values={{
                  name: d.name, amount: Number(d.amount) ? String(d.amount) : "", ownerId: d.ownerId ?? "", productId: d.productId ?? "",
                  quantity: d.quantity != null ? String(d.quantity) : "", objectType: d.objectType ?? "", objectPlace: d.objectPlace ?? "", sourceId: d.sourceId ?? "", note: d.note ?? "",
                }} />
            </Card>
          )}
        </div>

        <div className="grid gap-4">
          {openTasks.length > 0 && (
            <Card>
              <CardHeader title={`Rejada · ${openTasks.length}`} icon={CalendarClock} />
              <ul className="grid gap-2">
                {openTasks.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()).map((t) => {
                  const late = t.dueAt.getTime() < now;
                  return (
                    <li key={t.id} className={cn("rounded-lg border px-3 py-2", late ? "border-red-200 bg-red-50/60" : "border-slate-200")}>
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className={cn("inline-flex items-center gap-1 font-medium", late ? "text-red-700" : "text-slate-700")}>{late ? <AlarmClock size={14} /> : <CalendarClock size={14} />} {tzDateTime(t.dueAt)}</span>
                        <Badge>{TASK_KIND_LABEL[t.kind] ?? t.kind}</Badge>
                        <span className="text-slate-500">{t.assignee.fullName}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-900">{t.text}</p>
                      {canDo(s, "crm", "task") && <div className="mt-1.5"><TaskActions id={t.id} /></div>}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          {openTasks.length === 0 && !d.closedAt && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Sdelkada rejadagi vazifa yo&apos;q — keyingi qadamni vazifa qilib qo&apos;ying.</div>
          )}
          <Composer customerId={d.customerId} dealId={d.id} canTask={canDo(s, "crm", "task")} manager={manager} myId={s.userId}
            users={users.map((u) => ({ id: u.id, label: u.fullName }))} />
          <Card>
            <CardHeader title="Tarix" icon={History} description={d.note ? undefined : "Mijozning to'liq tarixi (qo'ng'iroqlar, aloqalar) — mijoz kartasida"} />
            {d.note && <p className="mb-3 whitespace-pre-line rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{d.note}</p>}
            {feed.length === 0 ? <EmptyState title="Hali yozuv yo'q" /> : (
              <ol className="relative border-l border-slate-200">
                {feed.map((f) => (
                  <li key={f.key} className="relative py-2.5 pl-4">
                    <span aria-hidden className="absolute -left-[5px] top-3 h-2.5 w-2.5 rounded-full border-2 border-white bg-slate-400" />
                    {f.node}
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
