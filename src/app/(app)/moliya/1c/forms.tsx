"use client";

import { useActionState } from "react";
import { Save } from "lucide-react";
import { Button, Checkbox, Field, FormError, FormSuccess, Input } from "@/components/ui";
import { saveConfigAction, saveMapAction, setInnAction } from "./actions";

export function ConfigForm({ enabled, startDate, disabled }: { enabled: boolean; startDate: string; disabled: boolean }) {
  const [state, action, pending] = useActionState(saveConfigAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <fieldset disabled={disabled} className="flex flex-wrap items-end gap-4">
        <Field label="Boshlanish sanasi" hint="shu kundan oldingi yozuvlar 1C ga ketmaydi"><Input type="date" name="startDate" defaultValue={startDate} /></Field>
        <div className="pb-7"><Checkbox name="enabled" label="Navbat yuritilsin" defaultChecked={enabled} /></div>
        {!disabled && <div className="pb-5"><Button disabled={pending}><Save size={16} /> {pending ? "Saqlanmoqda…" : "Saqlash"}</Button></div>}
      </fieldset>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </form>
  );
}

/** Bitta moslash qatori: 1C hisobi + nomi (bank uchun — hisob raqami, qolganida — modda). Ikkalasi bo'sh — olib tashlanadi. */
export function MapForm({ mapKey, account, name, needParty, bank, party, inherit }: {
  mapKey: string; account: string; name: string; needParty: boolean; bank?: boolean; party?: boolean; inherit?: string;
}) {
  const [state, action, pending] = useActionState(saveMapAction, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="key" value={mapKey} />
      <Input name="account" defaultValue={account} placeholder={inherit ?? (bank ? "5110" : "6010")} aria-label="1C hisobi" maxLength={12} className="h-9 w-24" />
      <Input name="name" defaultValue={name} placeholder={bank ? "20 raqamli hisob raqami" : inherit ? "manbadagidek" : "Modda nomi (ixtiyoriy)"} aria-label={bank ? "Hisob raqami" : "Modda"} maxLength={150} className="h-9 w-60" />
      {party && <Checkbox name="needParty" label="INN shart" defaultChecked={needParty} />}
      <Button variant="secondary" size="sm" disabled={pending}>{pending ? "…" : "Saqlash"}</Button>
      {state?.error ? <span className="text-xs text-red-600">{state.error}</span> : state?.ok ? <span className="text-xs text-emerald-700">{state.note}</span> : null}
    </form>
  );
}

export function InnForm({ type, id }: { type: "customer" | "supplier"; id: string }) {
  const [state, action, pending] = useActionState(setInnAction, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="id" value={id} />
      <Input name="inn" inputMode="numeric" placeholder="9 yoki 14 raqam" aria-label="INN" maxLength={20} className="h-9 w-44" />
      <Button variant="secondary" size="sm" disabled={pending}>{pending ? "…" : "Saqlash"}</Button>
      {state?.error && <span className="text-xs text-red-600">{state.error}</span>}
    </form>
  );
}
