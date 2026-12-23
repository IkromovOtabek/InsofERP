"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { archiveTechUnitAction, saveTechUnitAction } from "./actions";
import { Button, Field, FormError, FormSuccess, Input, LinkButton, Select } from "@/components/ui";

const KINDS = ["Pritsep", "Yuklagich", "Avtokran", "Sementovoz", "Xizmat mashinasi"];
export type UnitEdit = { id: string; name: string; kind: string; driverName: string | null; vehicleId: string | null };

/** Transport ro'yxatida yo'q texnika: qo'shish, tahrirlash (`edit`), ro'yxatdan olish. */
export function UnitForm({ vehicles, edit }: { vehicles: { id: string; label: string }[]; edit: UnitEdit | null }) {
  const [state, action, pending] = useActionState(saveTechUnitAction.bind(null, edit?.id ?? null), undefined);
  const [removing, start] = useTransition();
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="grid grid-cols-1 gap-3 sm:grid-cols-4 [&>*]:min-w-0">
      <Field label="Nomi va raqami *"><Input name="name" defaultValue={edit?.name} placeholder="XCMG 10 425 GA" maxLength={80} required /></Field>
      <Field label="Turi *">
        <Input name="kind" defaultValue={edit?.kind} list="tex-turi" placeholder="Yuklagich" maxLength={40} required />
        <datalist id="tex-turi">{KINDS.map((k) => <option key={k} value={k} />)}</datalist>
      </Field>
      <Field label="Haydovchi F.I.Sh."><Input name="driverName" defaultValue={edit?.driverName ?? ""} maxLength={120} /></Field>
      <Field label="Qaysi mashinaning pritsepi">
        <Select name="vehicleId" defaultValue={edit?.vehicleId ?? ""}><option value="">— alohida texnika —</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</Select>
      </Field>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
        <Button disabled={pending || removing}>{pending ? "Saqlanmoqda…" : edit ? "Saqlash" : "Qo'shish"}</Button>
        {edit && <>
          <LinkButton href="/logistika/tex-sozlik" variant="secondary">Bekor</LinkButton>
          <Button type="button" variant="danger" disabled={pending || removing}
            onClick={() => { if (window.confirm(`«${edit.name}» ro'yxatdan olinsinmi?`)) start(async () => { setError((await archiveTechUnitAction(edit.id))?.error); }); }}>
            Ro&apos;yxatdan olish
          </Button>
        </>}
      </div>
      <div className="sm:col-span-4 empty:hidden"><FormError error={state?.error ?? error} />{state?.ok && <FormSuccess text="Qo'shildi" />}</div>
    </form>
  );
}
