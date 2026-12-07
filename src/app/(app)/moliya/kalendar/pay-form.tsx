"use client";

import { useActionState, useState } from "react";
import { Check } from "lucide-react";
import { Button, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";
import { payCalendarItemAction } from "../tolov-rejasi/actions";

export type PayCat = { name: string; subs: string[] };
export type PayAccount = { id: string; name: string };

/**
 * To'lov kalendari qatoridagi «To'landi» / «Tushdi»: hisob, sana, summa, manba va sub manba so'raladi — Kirim-Chiqimga
 * yoziladi va reja kalendardan chiqadi. Manba rejadagi kategoriyadan oldindan tanlanadi (bo'lsa).
 */
export function CalendarPayForm({ refType, refId, income, amount, category, today, accounts, cats }: {
  refType: "RecurringPayment" | "PlannedFlow"; refId: string; income: boolean; amount: number; category: string | null; today: string;
  accounts: PayAccount[]; cats: PayCat[];
}) {
  const [state, action, pending] = useActionState(payCalendarItemAction, undefined);
  const [cat, setCat] = useState(cats.some((c) => c.name === category) ? category! : "");
  const subs = cats.find((c) => c.name === cat)?.subs ?? [];
  if (state?.ok) return <span className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-700"><Check size={14} /> {income ? "Tushdi" : "To'landi"}</span>;
  return (
    <details className="text-left">
      <summary className="inline-flex cursor-pointer select-none items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-emerald-700">
        <Check size={13} /> {income ? "Tushdi" : "To'landi"}
      </summary>
      <form action={action} className="mt-2 grid w-80 gap-2 rounded-lg border border-slate-200 bg-white p-3 text-left shadow-(--shadow-pop)">
        <input type="hidden" name="refType" value={refType} />
        <input type="hidden" name="refId" value={refId} />
        <Field label="Kassa / hisob *">
          <Select name="cashAccountId" defaultValue="" required>
            <option value="" disabled>Tanlang</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Sana *"><Input name="date" type="date" defaultValue={today} max={today} required /></Field>
          <Field label="Summa *"><MoneyInput name="amount" defaultValue={String(amount)} required /></Field>
        </div>
        <Field label="Manba *">
          <Select name="category" value={cat} onChange={(e) => setCat(e.target.value)} required>
            <option value="" disabled>Tanlang</option>
            {cats.map((c) => <option key={c.name}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={subs.length ? "Sub manba *" : "Sub manba"} hint={cat && !subs.length ? "Bu manbada sub manba yo'q — Kirim-Chiqimda «+» bilan qo'shing" : undefined}>
          <Select name="subCategory" key={cat} defaultValue="" required={subs.length > 0}>
            <option value="">—</option>
            {subs.map((s) => <option key={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="Izoh"><Input name="note" maxLength={200} /></Field>
        <FormError error={state?.error} />
        <FormSuccess text={state?.ok ? "Saqlandi" : undefined} />
        <Button size="sm" disabled={pending}><Check size={14} /> {pending ? "Yozilmoqda…" : "Kirim-Chiqimga yozish"}</Button>
      </form>
    </details>
  );
}
