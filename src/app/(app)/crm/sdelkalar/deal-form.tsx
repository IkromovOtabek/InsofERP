"use client";

import { useActionState, useState } from "react";
import { Button, Field, FormError, FormSuccess, Input, Select, Textarea } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";
import type { ActionState } from "@/lib/action";
import { createDealAction, updateDealAction } from "./actions";

type Opt = { id: string; label: string };
export type DealFormValues = {
  name: string; amount: string; ownerId: string; productId: string; quantity: string; objectType: string; objectPlace: string; sourceId: string; note: string;
};

/** Nima qurilmoqda — amoCRM «Курилиши» ro'yxati; erkin yozish ham mumkin */
const OBJECT_TYPES = ["Dom", "Uchastka", "Zavod", "Do'kon", "Ko'p qavatli uy", "Boshqa"];

export function DealForm({ dealId, customerId, pipelines, defaultPipeline, values, users, products, sources, manager, myId }: {
  dealId?: string; customerId: string; pipelines: { id: string; name: string; stages: { id: string; name: string; kind: string }[] }[];
  defaultPipeline?: string; values: DealFormValues; users: Opt[]; products: Opt[]; sources: Opt[]; manager: boolean; myId: string;
}) {
  const action = dealId ? updateDealAction.bind(null, dealId) : createDealAction;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, undefined);
  const [pipe, setPipe] = useState(defaultPipeline ?? pipelines[0]?.id ?? "");
  const stages = pipelines.find((p) => p.id === pipe)?.stages.filter((s) => s.kind !== "LOST") ?? [];
  const err = (f: string) => (state?.field === f ? state.error : undefined);
  return (
    <form action={formAction} className="grid gap-4">
      <input type="hidden" name="customerId" value={customerId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sdelka nomi" hint="Bo'sh qolsa — mijoz nomi" className="sm:col-span-2">
          <Input name="name" defaultValue={values.name} maxLength={200} placeholder="Masalan: 40 m³ beton, Chinoz obyekti" />
        </Field>
        {!dealId && (
          <>
            <Field label="Voronka">
              <Select name="pipelineId" value={pipe} onChange={(e) => setPipe(e.target.value)}>
                {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Bosqich">
              <Select name="stageId" key={pipe} defaultValue={stages.find((s) => s.kind === "OPEN")?.id}>
                {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
          </>
        )}
        <Field label="Summa, so'm" error={err("amount")}>
          <MoneyInput name="amount" defaultValue={values.amount} />
        </Field>
        {manager && (
          <Field label="Mas'ul xodim">
            <Select name="ownerId" defaultValue={values.ownerId || myId}>
              {users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Mahsulot">
          <Select name="productId" defaultValue={values.productId}>
            <option value="">— tanlang —</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Soni" error={err("quantity")}>
          <Input name="quantity" defaultValue={values.quantity} inputMode="decimal" placeholder="Masalan: 40" />
        </Field>
        <Field label="Nima qurilmoqda">
          <Input name="objectType" defaultValue={values.objectType} list="deal-object-types" maxLength={120} />
          <datalist id="deal-object-types">{OBJECT_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
        <Field label="Obyekt joyi">
          <Input name="objectPlace" defaultValue={values.objectPlace} maxLength={300} placeholder="Tuman, mahalla, mo'ljal" />
        </Field>
        <Field label="Qayerdan keldi">
          <Select name="sourceId" defaultValue={values.sourceId}>
            <option value="">— tanlang —</option>
            {sources.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Izoh" className="sm:col-span-2">
          <Textarea name="note" defaultValue={values.note} maxLength={4000} className="min-h-16" />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Saqlanmoqda…" : dealId ? "Saqlash" : "Sdelka ochish"}</Button>
        {state?.error && !state.field && <FormError error={state.error} />}
        {state?.ok && <FormSuccess text={state.note} />}
      </div>
    </form>
  );
}
