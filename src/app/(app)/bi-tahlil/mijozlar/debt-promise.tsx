"use client";

import { useActionState, useCallback, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, Loader2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, Field, FormError, FormSuccess, Input } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";
import { fmtJami } from "@/lib/format";
import type { ActionState } from "@/lib/action";
import { closeDebtPromiseAction, createDebtPromiseAction } from "./actions";
import { ReasonButton } from "./debt-dialogs";

export type PromiseRow = {
  id: string; date: string; dateText: string; amount: number; note: string | null;
  status: "PLANNED" | "DONE" | "CANCELLED"; by: string | null; createdText: string; closedText: string | null;
  /** Bugundan necha kun o'tgan (musbat — muddati o'tgan) */
  overdue: number;
};

/**
 * Akt sverka yonidagi «Qarzni qachon to'laydi» paneli: yangi va'da (sana, summa, izoh) va oldingi va'dalar —
 * ochiqlari «Bajarildi» / «Bekor» bilan, yopilganlari tarix sifatida. Yozuv `PlannedFlow` — to'lov kalendariga ham tushadi.
 */
export function DebtPromisePanel({ who, id, debt, today, rows, canEdit }: {
  who: "customer" | "supplier"; id: string;
  /** Hozirgi qarz (musbat — to'lanishi kerak bo'lgan summa) */
  debt: number; today: string; rows: PromiseRow[]; canEdit: boolean;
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
        description={debt > 0.5 ? <>Qolgan qarz: <b className="tabular text-slate-900">{fmtJami(debt)} so&apos;m</b>{promised > 0.5 && <> · va&apos;da qilingan: <b className="tabular">{fmtJami(promised)}</b></>}</> : "Hozir qarz yo'q"} />

      {canEdit && (
        <form ref={form} action={run} className="mt-3 grid grid-cols-2 gap-3 [&>*]:min-w-0">
          <Field label="To'lash sanasi *"><Input name="date" type="date" min={today} required /></Field>
          <Field label="Summa *"><MoneyInput name="amount" defaultValue={debt > 0.5 ? String(Math.round(debt)) : ""} required ariaLabel="Va'da summasi" /></Field>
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
        {r.status === "DONE" && <Badge color="green">bajarildi</Badge>}
        {r.status === "CANCELLED" && <Badge color="slate">bekor</Badge>}
        {late && <Badge color="red">muddati {r.overdue} kun o&apos;tdi</Badge>}
        {r.status === "PLANNED" && !late && <Badge color="blue">{r.overdue === 0 ? "bugun" : `${-r.overdue} kun qoldi`}</Badge>}
      </div>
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
