import { notFound } from "next/navigation";
import { Ban, ClipboardCheck, History, Pencil, Send } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { dateRu, dateTime } from "@/lib/format";
import { canDecide, dateToIso, isOverdue, OPEN } from "@/lib/remont/core";
import { isRepairVideo } from "@/lib/uploads";
import { OUTCOME_LABEL, REPAIR_STATUS } from "@/lib/remont/labels";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, CardHeader, DL, Empty, PageHeader } from "@/components/ui";
import { resendTask } from "../actions";
import { CancelForm, ReturnForm, TaskForm } from "../forms";
import { taskOptions } from "../options";

export const dynamic = "force-dynamic";
export const metadata = { title: "Remont vazifasi" };

export default async function RepairTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requirePage("/remont");
  const { id } = await params;
  const t = await db.repairTask.findUnique({
    where: { id },
    include: { assignee: { select: { id: true, fullName: true } }, createdBy: { select: { fullName: true } }, decidedBy: { select: { fullName: true } }, reports: { orderBy: { createdAt: "desc" }, include: { decidedBy: { select: { fullName: true } } } } },
  });
  if (!t) notFound();
  const manage = canDo(s, "remont", "manage"), open = OPEN.includes(t.status);
  const me = await db.employee.findUnique({ where: { userId: s.userId }, select: { id: true } });
  const last = open || t.status === "CANCELLED" ? undefined : t.reports.find((r) => r.approved !== false);
  const mayReturn = last && canDo(s, "remont", "approve") && canDecide({ role: s.role, perms: s.perms, employeeId: me?.id ?? null }, t.assigneeId);
  return (
    <div>
      <PageHeader title={`Vazifa №${t.no}`} subtitle={t.equipment} back={{ href: `/remont?oy=${dateToIso(t.date).slice(0, 7)}`, label: "Remont nazorati" }}
        action={<Badge color={REPAIR_STATUS[t.status].color}>{REPAIR_STATUS[t.status].label}{isOverdue(t) ? ", muddati o'tgan" : ""}</Badge>} />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Vazifa" icon={ClipboardCheck} />
          <DL items={[
            { k: "Sana", v: dateRu(t.date) }, { k: "Uskuna", v: t.equipment }, { k: "Yo'nalish", v: t.line }, { k: "Ish", v: t.title }, { k: "Mas'ul", v: t.assignee.fullName },
            { k: "Guruhga yuborilgan", v: t.postedAt ? (t.tgMessageId ? dateTime(t.postedAt) : `${dateTime(t.postedAt)}, yetgani noaniq`) : "yuborilmagan" },
            ...(t.returnNote && open ? [{ k: "Qaytarish sababi", v: t.returnNote }] : []),
            ...(t.cancelReason ? [{ k: "Bekor qilish sababi", v: t.cancelReason }] : []),
            ...(t.decidedAt && !open ? [{ k: "Yakunlangan", v: `${dateTime(t.decidedAt)}${t.decidedBy ? `, tasdiqladi: ${t.decidedBy.fullName}` : ""}` }] : []),
            { k: "Kiritgan", v: t.createdBy?.fullName ?? "Telegram guruhidan" },
          ]} />
          {manage && open && <div className="mt-4"><ActionButton action={resendTask.bind(null, t.id)} variant="secondary"><Send className="size-4" />{t.postedAt ? "Guruhga qayta yuborish" : "Guruhga hozir yuborish"}</ActionButton></div>}
        </Card>
        <Card>
          <CardHeader title="Hisobotlar" icon={History} />
          {t.reports.length === 0 && <Empty text="Xodim hali hisobot yubormagan" />}
          <div className="space-y-5">
            {t.reports.map((r) => (
              <div key={r.id} className="space-y-2 border-b border-slate-100 pb-4 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2 text-sm"><Badge color={r.outcome === "DONE" ? "green" : "red"}>{OUTCOME_LABEL[r.outcome]}</Badge><span className="text-slate-500">{dateTime(r.createdAt)}{r.sender && `, yubordi: ${r.sender}`}</span></div>
                <p className="whitespace-pre-wrap text-sm text-slate-900 [overflow-wrap:anywhere]">{r.note}</p>
                {r.photos.length > 0 && <div className="flex flex-wrap gap-2">{r.photos.map((p, i) => isRepairVideo(p) ? (
                  <video key={p} src={`/remont/surat/${p}`} controls preload="metadata" playsInline aria-label={`${i + 1}-video`} className="h-48 max-w-full rounded-lg border border-slate-200 bg-black" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- login talab qiladigan marshrut, optimallashtirgich ocholmaydi
                  <a key={p} href={`/remont/surat/${p}`} target="_blank" rel="noreferrer"><img src={`/remont/surat/${p}`} alt={`${i + 1}-foto`} loading="lazy" className="h-28 w-28 rounded-lg border border-slate-200 object-cover" /></a>
                ))}</div>}
                {(r.approved === false || r.decidedBy) && <p className="text-sm text-slate-500">{r.approved ? "Tasdiqladi" : "Qaytardi"}: {r.decidedBy?.fullName ?? "—"}{r.decidedAt && `, ${dateTime(r.decidedAt)}`}{r.decisionNote && ` — ${r.decisionNote}`}</p>}
              </div>
            ))}
          </div>
          {mayReturn && <div className="mt-4 border-t border-slate-100 pt-4"><ReturnForm reportId={last.id} /></div>}
        </Card>
        {manage && open && <>
          <Card><CardHeader title="Tahrirlash" icon={Pencil} /><TaskForm key={t.updatedAt.getTime()} {...await taskOptions(t.assigneeId)} task={{ id: t.id, date: dateToIso(t.date), line: t.line ?? "", equipment: t.equipment, title: t.title, assigneeId: t.assigneeId }} /></Card>
          <Card><CardHeader title="Bekor qilish" icon={Ban} /><CancelForm id={t.id} /></Card>
        </>}
      </div>
    </div>
  );
}
