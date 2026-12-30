"use client";

import { useActionState, useCallback, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, Loader2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, Field, FormError, FormSuccess, Input } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";
import { fmtJami } from "@/lib/format";
import type { ActionState } from "@/lib/action";
import type { PromiseSummary } from "@/lib/debt-promises";
import { closeDebtPromiseAction, createDebtPromiseAction } from "./actions";
import { ReasonButton } from "./debt-dialogs";

export type PromiseRow = {
  id: string; date: string; dateText: string; /** Ochiq va'dada — qolgani */ amount: number; /** Qismi to'langan bo'lsa */ paid: number; note: string | null;
  status: "PLANNED" | "DONE" | "CANCELLED"; by: string | null; createdText: string; closedText: string | null;
  /** Necha kun kechikdi: ochiq — bugungacha, bajarilgan — yopilgan kungacha (musbat — kechikkan, manfiy — hali vaqt bor) */
  overdue: number;
};

/**
 * Akt sverka yonidagi «Qarzni qachon to'laydi» paneli: yangi va'da (sana, summa, izoh) va oldingi va'dalar —
 * ochiqlari «Bajarildi» / «Bekor» bilan, yopilganlari tarix sifatida. Yozuv `PlannedFlow` — to'lov kalendariga ham tushadi.
 */
export function DebtPromisePanel({ who, id, debt, today, rows, summary, canEdit }: {
  who: "customer" | "supplier"; id: string;
  /** Hozirgi qarz (musbat — to'lanishi kerak bo'lgan summa) */
  debt: number; today: string; rows: PromiseRow[]; summary: PromiseSummary; canEdit: boolean;
}) {
  const sup = who === "supplier";
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const action = useCallback((p: ActionState, fd: FormData) => createDebtPromiseAction(who, id, p, fd), [who, id]);
  const [state, run, pending] = useActionState(action, undefined);
  useEffect(() => { if (state?.ok) { form.current?.reset(); router.refresh(); } }, [state, router]);
  const open = rows.filter((r) => r.status === "PLANNED"), closed = rows.filter((r) => r.status !== "PLANNED");
  const promised = open.reduce((s, r) => s + r.amount, 0);

  return (
    <Card>
      <CardHeader icon={CalendarClock} title={sup ? "Qolgan qarzni qachon to'laymiz" : "Qolgan qarzni qachon to'laydi"}
        description={debt > 0.5 ? undefined : "Hozir qarz yo'q"} />

      {/* Qolgan qarz − ochiq va'dalar = va'dasiz qoldiq (masalan 1 000 000 − 800 000 = 200 000) */}
      {debt > 0.5 && (
        <div className="mb-3 grid grid-cols-3 gap-2">
          <Mini label="Qolgan qarz" value={fmtJami(debt)} />
          <Mini label={sup ? "To'lashni rejalashtirdik" : "Va'da qilingan"} value={fmtJami(promised)} hint={open.length ? `${open.length} ta ochiq va'da` : "ochiq va'da yo'q"} />
          <Mini label={promised - debt > 0.5 ? "Va'da qarzdan ortiq" : "Qoldiq (va'dasiz)"} value={fmtJami(Math.abs(debt - promised))} tone={debt - promised > 0.5 ? "red" : "green"} />
        </div>
      )}

      {summary.total > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Mini label={sup ? "Jami reja" : "Jami va'da olingan"} value={`${summary.total} marta`} />
          <Mini label="O'z vaqtida bajarildi" value={`${summary.onTime} marta`} tone="green" />
          <Mini label="Kechiktirgan" value={`${summary.late} marta`} hint={summary.maxLate ? `eng ko'pi ${summary.maxLate} kun` : undefined} tone={summary.late ? "red" : undefined} />
          <Mini label="Bekor / ochiq" value={`${summary.cancelled} / ${summary.open}`} />
        </div>
      )}

      {canEdit && (
        <form ref={form} action={run} className="mt-3 grid grid-cols-2 gap-3 [&>*]:min-w-0">
          <Field label="To'lash sanasi *"><Input name="date" type="date" min={today} required /></Field>
          <Field label="Summa *"><MoneyInput name="amount" defaultValue={debt - promised > 0.5 ? String(Math.round(debt - promised)) : ""} required ariaLabel="Va'da summasi" /></Field>
          <Field label={sup ? "Izoh" : "Izoh (kim va'da berdi, qanday)"} className="col-span-2">
            <Input name="note" maxLength={300} placeholder={sup ? "Masalan: avans tushgach" : "Masalan: direktor telefonda aytdi, perechisleniye"} />
          </Field>
          <div className="col-span-2 flex items-center justify-between gap-2">
            <div className="min-w-0"><FormError error={state?.error} />{state?.ok && <FormSuccess text={state.note} />}</div>
            <Button disabled={pending} className="shrink-0">{pending ? <Loader2 size={15} className="animate-spin" /> : <CalendarClock size={15} />} Saqlash</Button>
          </div>
        </form>
      )}

      <div className="mt-4 space-y-2">
        {rows.length === 0 && <div className="rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-500">Hali va&apos;da kiritilmagan</div>}
        {open.map((r) => <PromiseItem key={r.id} r={r} who={who} partyId={id} canEdit={canEdit} />)}
        {closed.length > 0 && <div className="pt-2 text-xs font-medium uppercase tracking-wide text-slate-400">Oldingi va&apos;dalar</div>}
        {closed.map((r) => <PromiseItem key={r.id} r={r} who={who} partyId={id} canEdit={false} />)}
      </div>
    </Card>
  );
}

function PromiseItem({ r, who, partyId, canEdit }: { r: PromiseRow; who: "customer" | "supplier"; partyId: string; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const late = r.status === "PLANNED" && r.overdue > 0;
  return (
    <div className={`rounded-lg border px-3 py-2 text-[13px] ${late ? "border-red-200 bg-red-50" : r.status === "PLANNED" ? "border-slate-200 bg-white" : "border-slate-100 bg-slate-50 text-slate-500"}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold text-slate-900">{r.dateText}</div>
        <div className="tabular font-semibold text-slate-900">{fmtJami(r.amount)}</div>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
        {r.status === "DONE" && (r.overdue > 0 ? <Badge color="amber">{r.overdue} kun kechikib bajarildi</Badge> : <Badge color="green">o&apos;z vaqtida bajarildi</Badge>)}
        {r.status === "CANCELLED" && <Badge color="slate">bekor</Badge>}
        {late && <Badge color="red">muddati {r.overdue} kun o&apos;tdi</Badge>}
        {r.status === "PLANNED" && !late && <Badge color="blue">{r.overdue === 0 ? "bugun" : `${-r.overdue} kun qoldi`}</Badge>}
      </div>
      {r.paid > 0 && <div className="mt-1 text-slate-600">{fmtJami(r.amount + r.paid)} dan {fmtJami(r.paid)} to&apos;langan</div>}
      {r.note && <div className="mt-1 text-slate-600">{r.note}</div>}
      <div className="mt-1 text-[12px] text-slate-400">kiritdi: {r.by ?? "—"} · {r.createdText}{r.closedText ? ` · yopildi ${r.closedText}` : ""}</div>
      {canEdit && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <button type="button" disabled={pending} onClick={() => start(async () => { const x = await closeDebtPromiseAction(who, partyId, r.id, "DONE", ""); if (!x?.error) router.refresh(); })}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50">
            {pending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Bajarildi
          </button>
          <ReasonButton run={(why) => closeDebtPromiseAction(who, partyId, r.id, "CANCELLED", why)} label="Bekor" />
        </div>
      )}
    </div>
  );
}

function Mini({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "green" | "red" }) {
  return (
    <div className={`rounded-lg border px-2.5 py-1.5 ${tone === "red" ? "border-red-200 bg-red-50" : tone === "green" ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"}`}>
      <div className="text-[11px] leading-tight text-slate-500">{label}</div>
      <div className={`text-[15px] font-semibold ${tone === "red" ? "text-red-700" : tone === "green" ? "text-emerald-700" : "text-slate-900"}`}>{value}</div>
      {hint && <div className="text-[11px] text-slate-500">{hint}</div>}
    </div>
  );
}
