import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, Lock, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { Badge, Card, CardHeader, DL, EmptyState, PageHeader } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { callScope, canSeeCall } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import { telLink } from "@/lib/crm/clients";
import { dbToIso, fullIso, tzDateTime, tzTime } from "@/lib/crm/dates";
import { canPbxCall, mmss } from "@/lib/pbx/me";
import { CallButton } from "../../call-button";
import { CallNumber, QueueButtons, ReanalyzeButton } from "../ui";
import { INTEREST_LABEL, NEXT_LABEL, SENTIMENT_LABEL, type CallAi } from "@/lib/crm/call-ai";
import { money } from "@/lib/format";

/** onlinePBX tugash sabablari (FreeSWITCH kodlari) — tushunarli nom */
const HANGUP: Record<string, string> = {
  NORMAL_CLEARING: "Oddiy yakunlandi", ORIGINATOR_CANCEL: "Qo'ng'iroq qiluvchi uzdi", NO_ANSWER: "Javob bo'lmadi",
  NO_USER_RESPONSE: "Javob bo'lmadi", USER_BUSY: "Band", CALL_REJECTED: "Rad etildi", UNALLOCATED_NUMBER: "Raqam mavjud emas",
  NORMAL_TEMPORARY_FAILURE: "Aloqa xatosi", RECOVERY_ON_TIMER_EXPIRE: "Vaqt tugadi", LOSE_RACE: "Boshqa operator oldi",
};
const DIR_LABEL: Record<string, string> = { IN: "Kiruvchi", OUT: "Chiquvchi", MISSED: "O'tkazib yuborilgan", INTERNAL: "Ichki" };
const fullTz = (d: Date) => `${fullIso(dbToIso(new Date(d.getTime() + 5 * 3_600_000)))}, ${tzTime(d)}`;

/** Bitta qo'ng'iroq: barcha ma'lumot, mijoz, aloqa yozuvi, audiozapis (huquq bilan) va shu raqamning boshqa qo'ng'iroqlari */
export default async function CallPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requirePage("/crm/callcenter");
  if (!canDo(s, "crm", "calls")) notFound();
  const { id } = await params;
  const call = await db.crmCall.findFirst({
    where: { OR: [{ id }, { uuid: id }] },
    include: {
      user: { select: { fullName: true } }, takenBy: { select: { id: true, fullName: true } }, handledBy: { select: { fullName: true } },
      customer: { select: { id: true, name: true, phone: true, crmStatus: true, owner: { select: { fullName: true } } } },
      contact: { select: { id: true, date: true, note: true, cancelledAt: true, result: { select: { label: true } }, user: { select: { fullName: true } } } },
    },
  });
  if (!call || !(await canSeeCall(s, call.id))) notFound();
  const records = canDo(s, "crm", "records");
  const pbx = await canPbxCall(s.userId);
  const others = call.phone ? await db.crmCall.findMany({
    where: { phone: call.phone, id: { not: call.id }, direction: { not: "INTERNAL" }, AND: [callScope(s)] },
    orderBy: { startedAt: "desc" }, take: 20,
    select: { id: true, direction: true, state: true, startedAt: true, talkSec: true, user: { select: { fullName: true } } },
  }) : [];

  const live = call.state !== "ENDED";
  const missed = call.direction === "MISSED";
  const Icon = missed ? PhoneMissed : call.direction === "OUT" ? PhoneOutgoing : PhoneIncoming;
  const phone = call.phone ? formatPhone(call.phone) : "Raqam yashirin";
  const mine = call.takenBy?.id === s.userId;

  return (
    <div className="w-full">
      <PageHeader title={call.customer?.name ?? phone} back={{ href: "/crm/callcenter?tab=jurnal", label: "Jurnal" }}
        subtitle={<span className={cn("inline-flex items-center gap-1.5", missed || (call.direction === "OUT" && call.talkSec === 0 && !live) ? "text-red-600" : "text-emerald-700")}>
          <Icon size={15} /> {live ? (call.state === "TALKING" ? "Gaplashilmoqda" : "Jiringlayapti") : DIR_LABEL[call.direction] ?? call.direction} · {fullTz(call.startedAt)}
        </span>}
        action={<div className="flex flex-wrap gap-2">
          {call.phone && (call.customer
            ? <CallButton customerId={call.customer.id} tel={telLink(call.phone)} pbx={pbx} variant="round" label={`Qo'ng'iroq: ${call.customer.name}`} />
            : <CallNumber phone={call.phone} pbx={pbx} />)}
          {call.customer && !call.contactId && <Link href={`/crm/mijozlar/${call.customer.id}/aloqa?back=${encodeURIComponent(`/crm/callcenter/${call.id}`)}`} className="inline-flex min-h-9 items-center rounded-lg border border-slate-200 px-3 text-[13px] font-medium text-slate-700 hover:bg-slate-50">Aloqa yozish</Link>}
          {!call.customer && call.phone && <Link href={`/crm/mijozlar/new?phone=${encodeURIComponent(call.phone)}`} className="inline-flex min-h-9 items-center rounded-lg border border-slate-200 px-3 text-[13px] font-medium text-slate-700 hover:bg-slate-50">Mijoz yaratish</Link>}
        </div>} />

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card>
          <CardHeader title="Qo'ng'iroq" />
          <DL items={[
            { k: "Yo'nalish", v: DIR_LABEL[call.direction] ?? call.direction },
            { k: "Holat", v: live ? (call.state === "TALKING" ? "Gaplashilmoqda" : "Jiringlayapti") : "Tugagan" },
            { k: "Boshlandi", v: fullTz(call.startedAt) },
            { k: "Raqam", v: phone },
            { k: "Operator", v: call.user?.fullName ?? "—" },
            { k: "Ichki raqam", v: call.ext ?? "—" },
            { k: "Umumiy davomiylik", v: live ? "—" : mmss(call.durationSec) },
            { k: "Gaplashuv", v: live ? "—" : call.talkSec > 0 ? mmss(call.talkSec) : "Javob bo'lmadi" },
            { k: "Kutish", v: live || call.durationSec <= call.talkSec ? "—" : mmss(call.durationSec - call.talkSec) },
            { k: "Tugash sababi", v: call.hangupCause ? HANGUP[call.hangupCause] ?? call.hangupCause : "—" },
            ...(missed ? [
              { k: "Navbat", v: call.handledAt ? `Hal qilindi ${tzDateTime(call.handledAt)}${call.handledBy ? ` · ${call.handledBy.fullName}` : ""}` : call.takenBy ? `Oldi: ${call.takenBy.fullName}` : "Navbatda" },
            ] : []),
            { k: "onlinePBX ID", v: <span className="font-mono text-xs text-slate-500">{call.uuid}</span> },
          ]} />
          {missed && !call.handledAt && !live && (
            <div className="mt-3 border-t border-slate-100 pt-3">
              <QueueButtons ids={[call.id]} takenByMe={mine} takenByOther={call.takenBy && !mine ? call.takenBy.fullName : null} />
            </div>
          )}
        </Card>

        <div className="grid gap-4">
          <Card>
            <CardHeader title="Audiozapis" />
            {!records ? (
              <p className="flex items-center gap-2 text-sm text-slate-500"><Lock size={15} /> Yozuvni tinglash huquqi yo&apos;q — direktor Ruxsatlar → Call-markaz → «Qo&apos;ng&apos;iroq yozuvlarini tinglash» da beradi</p>
            ) : live ? (
              <p className="text-sm text-slate-500">Qo&apos;ng&apos;iroq tugagach yozuv shu yerda chiqadi.</p>
            ) : call.talkSec <= 0 ? (
              <p className="text-sm text-slate-500">Gaplashuv bo&apos;lmagan — yozuv yo&apos;q.</p>
            ) : (
              <div className="grid gap-2">
                <audio controls preload="metadata" src={`/api/pbx/record/${call.uuid}`} className="w-full" />
                <a href={`/api/pbx/record/${call.uuid}`} download className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-slate-600 hover:text-slate-900">
                  <Download size={14} /> Yuklab olish
                </a>
                <p className="text-xs text-slate-500">Yozuv onlinePBX&apos;da saqlanadi; u yerda yozib olish yoqilmagan yoki muddati o&apos;tgan bo&apos;lsa, ochilmaydi.</p>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Mijoz" />
            {call.customer ? (
              <div className="grid gap-2 text-sm">
                <Link href={`/crm/mijozlar/${call.customer.id}`} prefetch={false} className="font-semibold text-slate-900 hover:underline">{call.customer.name}</Link>
                <div className="flex flex-wrap items-center gap-2 text-slate-500">
                  {call.customer.crmStatus && <Badge color={STATUS_COLOR[call.customer.crmStatus]}>{STATUS_LABEL[call.customer.crmStatus]}</Badge>}
                  {call.customer.owner && <span>Mas&apos;ul: {call.customer.owner.fullName}</span>}
                </div>
                {call.contact && !call.contact.cancelledAt ? (
                  <div className="rounded-lg bg-slate-50 p-3">
                    <div className="text-[13px] font-medium text-slate-700">Aloqa: {call.contact.result?.label ?? "—"}</div>
                    {call.contact.note && <p className="mt-1 text-slate-600">{call.contact.note}</p>}
                    <div className="mt-1 text-xs text-slate-500">{call.contact.user?.fullName}</div>
                  </div>
                ) : <p className="text-slate-500">Bu qo&apos;ng&apos;iroqqa aloqa yozilmagan.</p>}
              </div>
            ) : <EmptyState title="Raqam bazada yo'q" />}
          </Card>
        </div>
      </div>

      {!live && call.talkSec > 0 && (call.aiStatus || canDo(s, "crm", "manage")) && (
        <AiCard callId={call.id} status={call.aiStatus} error={call.aiError} at={call.aiAt} ai={call.aiResult as CallAi | null}
          transcript={records ? call.transcript : null} hasTask={!!call.aiTaskId} manage={canDo(s, "crm", "manage")} />
      )}

      <Card className="mt-4" padded={false}>
        <div className="px-4 pt-4"><CardHeader title={`Shu raqamning boshqa qo'ng'iroqlari · ${others.length}`} /></div>
        {others.length === 0 ? <div className="px-4 pb-4"><EmptyState title="Boshqa qo'ng'iroq yo'q" /></div> : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {others.map((o) => {
              const OI = o.direction === "MISSED" ? PhoneMissed : o.direction === "OUT" ? PhoneOutgoing : PhoneIncoming;
              return (
                <li key={o.id}>
                  <Link href={`/crm/callcenter/${o.id}`} prefetch={false} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
                    <OI size={15} className={o.direction === "MISSED" || (o.direction === "OUT" && o.talkSec === 0) ? "text-red-600" : "text-emerald-700"} />
                    <span className="text-slate-900">{DIR_LABEL[o.direction] ?? o.direction}</span>
                    <span className="text-slate-500">{tzDateTime(o.startedAt)}</span>
                    <span className="truncate text-slate-500">{o.user?.fullName}</span>
                    <span className="ml-auto tabular text-slate-700">{o.state !== "ENDED" ? "davom etmoqda" : o.talkSec > 0 ? mmss(o.talkSec) : "javob yo'q"}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

const INTEREST_COLOR = { HOT: "green", WARM: "amber", COLD: "slate", NONE: "red" } as const;
const isoDot = (iso: string) => iso.split("-").reverse().join(".");

/** AI tahlili: xulosa, ehtiyoj, mahsulot va taxminiy summa, e'tirozlar, keyingi qadam, operator bahosi, suhbat matni */
function AiCard({ callId, status, error, at, ai, transcript, hasTask, manage }: {
  callId: string; status: string | null; error: string | null; at: Date | null; ai: CallAi | null; transcript: string | null; hasTask: boolean; manage: boolean;
}) {
  const done = status === "DONE" && ai;
  return (
    <Card className="mt-4">
      <CardHeader title="AI tahlil" description={done && at ? `${tzDateTime(at)} · ${ai.model ?? ""}` : undefined}
        info="Suhbat yozuvi matnga o'girilib, AI tahlil qiladi. Narx — katalogdagi bazaviy narx × miqdor (dostavka va QQS'siz, taxminiy). Keyingi qadam kelishilgan bo'lsa operatorga vazifa ochiladi. AI xato qilishi mumkin — muhim qarorni yozuvni tinglab tekshiring." />
      {!done ? (
        <div className="grid gap-3 text-sm">
          <p className={status === "FAILED" ? "text-red-600" : "text-slate-500"}>
            {status === "PROCESSING" ? "Tahlil qilinmoqda…" : status === "FAILED" ? `Tahlil bo'lmadi: ${error ?? "noma'lum xato"}` : status === "SKIPPED" ? `Tahlil qilinmadi${error ? `: ${error}` : ""}` : error ? `Kutilmoqda (oxirgi urinish: ${error})` : "Navbatda yoki AI tahlil o'chiq"}
          </p>
          {manage && status !== "PROCESSING" && <ReanalyzeButton id={callId} label="AI tahlil qilish" />}
        </div>
      ) : (
        <div className="grid gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge color={INTEREST_COLOR[ai.interest] ?? "slate"}>{INTEREST_LABEL[ai.interest] ?? ai.interest}</Badge>
            <Badge color={ai.sentiment === "POSITIVE" ? "green" : ai.sentiment === "NEGATIVE" ? "red" : "slate"}>{SENTIMENT_LABEL[ai.sentiment] ?? ai.sentiment}</Badge>
            <Badge color={ai.operatorScore >= 8 ? "green" : ai.operatorScore >= 5 ? "amber" : "red"}>Operator: {ai.operatorScore}/10</Badge>
            {ai.priceAsked && <Badge color="violet">Narx so&apos;radi</Badge>}
          </div>
          <p className="text-slate-800">{ai.summary}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            <DL items={[
              { k: "Ehtiyoj", v: ai.need ?? "—" },
              { k: "Manzil", v: ai.address ?? "—" },
              { k: "Qachon kerak", v: ai.deliveryWhen ?? "—" },
              { k: "Aytilgan narx", v: ai.priceQuoted ?? (ai.priceAsked ? "Aytilmagan" : "—") },
              { k: "E'tirozlar", v: ai.objections.length ? ai.objections.join("; ") : "—" },
              { k: "Keyingi qadam", v: ai.next ? `${NEXT_LABEL[ai.next.kind] ?? ai.next.kind} ${isoDot(ai.next.date)}${ai.next.time ? ` ${ai.next.time}` : ""} — ${ai.next.text}${hasTask ? " (vazifa ochildi)" : ""}` : "—" },
            ]} />
            <div className="grid content-start gap-3">
              {ai.products.length > 0 && (
                <div className="rounded-lg border border-slate-200">
                  <div className="border-b border-slate-100 px-3 py-2 text-[13px] font-medium text-slate-700">Mahsulotlar</div>
                  <ul className="divide-y divide-slate-100">
                    {ai.products.map((p, i) => (
                      <li key={i} className="flex flex-wrap items-baseline gap-x-3 px-3 py-2">
                        <span className="text-slate-900">{p.name}</span>
                        {p.qty != null && <span className="tabular text-slate-600">{p.qty} {p.unit ?? ""}</span>}
                        {p.total != null ? <span className="ml-auto tabular font-medium text-slate-900">≈ {money(p.total)}</span>
                          : p.price != null ? <span className="ml-auto tabular text-slate-500">{money(p.price)} / {p.unit ?? "birlik"}</span>
                          : <span className="ml-auto text-xs text-slate-400">katalogda topilmadi</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {ai.operatorTips.length > 0 && (
                <div className="rounded-lg bg-amber-50 p-3">
                  <div className="text-[13px] font-medium text-amber-800">Operatorga maslahat</div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-amber-900">{ai.operatorTips.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </div>
              )}
            </div>
          </div>
          {transcript && (
            <details className="rounded-lg border border-slate-200">
              <summary className="cursor-pointer px-3 py-2 text-[13px] font-medium text-slate-700">Suhbat matni</summary>
              <p className="whitespace-pre-wrap border-t border-slate-100 px-3 py-2 text-slate-700">{transcript}</p>
            </details>
          )}
          {manage && <ReanalyzeButton id={callId} label="Qayta tahlil qilish" />}
        </div>
      )}
    </Card>
  );
}
