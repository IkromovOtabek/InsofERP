"use client";

import { startTransition, useActionState, useRef } from "react";
import { SimilarCustomers, useSimilarCustomers } from "@/components/similar-customers";
import { saveCustomer } from "./actions";
import { Button, Field, FormError, InfoButton, Input, LinkButton, Textarea, FormActions, Checkbox } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";

type C = { id: string; name: string; inn: string | null; phone: string | null; address: string | null; contactPerson?: string | null; aliases?: string[]; creditLimit: string; isActive: boolean } | null;

/**
 * `defaultLimit` — yangi mijoz formasidagi boshlang'ich limit (Sozlamalar → Limitlar, sahifa server'da o'qiydi).
 * `readOnly` — «customers → edit» ruxsati yo'q xodim kartani faqat ko'radi (saqlash serverda baribir rad etilardi).
 */
export function CustomerForm({ customer, canEditLimit, defaultLimit = 0, readOnly = false }: { customer: C; canEditLimit: boolean; defaultLimit?: number; readOnly?: boolean }) {
  const [state, action, pending] = useActionState(saveCustomer.bind(null, customer?.id ?? null), undefined);
  const form = useRef<HTMLFormElement>(null);
  const { list: similar, check } = useSimilarCustomers();
  const checkSimilar = () => {
    if (customer || !form.current) return;
    const v = (n: string) => (form.current!.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "";
    check(v("name"), v("phone"));
  };
  return (
    // onSubmit + preventDefault: `action={…}` xato qaytganda formani tozalab yuboradi (React 19) — yozilgani yo'qolmasin
    <form ref={form} onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }} className="max-w-xl space-y-5 rounded-(--radius-card) border border-slate-200/80 bg-white p-6 shadow-(--shadow-card)">
      <FormError error={state?.error} />
      {readOnly && <p className="text-xs text-slate-500">Faqat ko&apos;rish: mijoz ma&apos;lumotini o&apos;zgartirish uchun «Mijoz qo&apos;shish / tahrirlash» ruxsati kerak.</p>}
      <fieldset disabled={readOnly} className="min-w-0 space-y-5">
      <Field label="Nomi *"><Input name="name" defaultValue={customer?.name} required onBlur={checkSimilar} /></Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="INN"><Input name="inn" defaultValue={customer?.inn ?? ""} /></Field>
        <Field label="Telefon"><Input name="phone" type="tel" inputMode="tel" defaultValue={customer?.phone ?? ""} placeholder="+998 90 123 45 67" onBlur={checkSimilar} /></Field>
      </div>
      {!customer && (<>
        <input type="hidden" name="similarCheck" value="1" />
        <SimilarCustomers list={similar} />
        {(similar.length > 0 || state?.field === "similar") && <Checkbox name="similarOk" value="1" label="Bu boshqa, yangi mijoz" />}
      </>)}
      {state?.field === "phoneTaken" && (
        <Field label="Shu telefon bilan saqlash sababi" hint="Faqat direktor; sabab tarixda qoladi"><Input name="phoneReason" maxLength={300} placeholder="Masalan: ikki firma, rahbari bitta" /></Field>
      )}
      <Field label="Manzil"><Textarea name="address" defaultValue={customer?.address ?? ""} /></Field>
      <Field label="Mas'ul shaxs" hint="F.I.O., lavozimi — kim bilan gaplashiladi"><Input name="contactPerson" defaultValue={customer?.contactPerson ?? ""} /></Field>
      <Field label="Boshqa nomlari" hint="Har qatorda bitta nom"
        help={<InfoButton title="Boshqa nomlari">Har qatorda bitta nom — kassa, sotuv yoki Excel&apos;da shunday yozilgan bo&apos;lsa ham importlar shu mijozni topadi.</InfoButton>}>
        <Textarea name="aliases" rows={3} defaultValue={customer?.aliases?.join("\n") ?? ""} placeholder={"Dumbirabod 998865055\nДумбиробод"} />
      </Field>
      <Field label="Kredit limit" hint={canEditLimit ? undefined : "Faqat Buxgalteriya, Finance yoki Direktor o'zgartira oladi"}
        help={canEditLimit || !customer ? <InfoButton title="Kredit limit">
          {canEditLimit && <p>0 = qarzga berilmaydi (naqd / perechisleniye ishlaydi). Qarz berish uchun limit kiriting.</p>}
          {!customer && <p>Standart limit — Sozlamalar → Limitlar.</p>}
        </InfoButton> : undefined}>
        {/* decimals=2: kasrli limit (Excel'dan 1 250 000,50) tahrirda kesilmasin — aks holda sotuvchiga «faqat Buxgalteriya…» xatosi chiqardi */}
        <MoneyInput name="creditLimit" defaultValue={customer?.creditLimit ?? String(defaultLimit)} readOnly={!canEditLimit} decimals={2} />
        {/* Forma ochilgandagi limit: tegilmagan bo'lsa server uni yozmaydi (boshqa joyda o'zgargan limit saqlanadi) */}
        {customer && <input type="hidden" name="creditLimitWas" value={customer.creditLimit} />}
      </Field>
      <Checkbox name="isActive" defaultChecked={customer?.isActive ?? true} label="Faol" />
      </fieldset>
      {!readOnly && (
        <FormActions>
          <Button disabled={pending}>{pending ? "Saqlanmoqda…" : "Saqlash"}</Button>
          <LinkButton href="/customers" variant="secondary">Bekor</LinkButton>
        </FormActions>
      )}
    </form>
  );
}
