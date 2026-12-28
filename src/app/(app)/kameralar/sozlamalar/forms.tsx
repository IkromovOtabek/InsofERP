"use client";

import { useActionState, useState } from "react";
import { Save } from "lucide-react";
import { Button, Checkbox, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import { DeleteButton } from "@/components/delete-button";
import { deleteSite, saveCamera, saveSite } from "../ulash/actions";

type Option = { id: string; name: string };
type CamRow = { id: string; name: string | null; sourceName: string; sort: number; hidden: boolean; place: string | null; bruId: string | null; siteId: string | null; location: string | null };

export function CameraRow({ cam, brus, sites }: { cam: CamRow; brus: Option[]; sites: Option[] }) {
  const [place, setPlace] = useState(cam.place ?? "");
  const [state, act, pending] = useActionState(saveCamera, undefined);
  return (
    <form action={act} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={cam.id} />
      <Input name="name" aria-label="Kamera nomi" defaultValue={cam.name ?? ""} placeholder={cam.sourceName} maxLength={80} className="w-52" />
      <Select name="siteId" aria-label="Obyekt" defaultValue={cam.siteId ?? ""} className="w-44">
        <option value="">Obyektsiz</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </Select>
      <Input name="location" aria-label="Joylashuvi" defaultValue={cam.location ?? ""} placeholder="Joylashuvi" maxLength={120} className="w-44" />
      <Input name="sort" aria-label="Tartib raqami" type="number" min={0} max={9999} defaultValue={cam.sort} className="w-20" />
      <Select name="place" aria-label="Reysdagi o'rni" value={place} onChange={(e) => setPlace(e.target.value)} className="w-40">
        <option value="">Reysda emas</option><option value="LOADING">Yuklash</option><option value="GATE">Darvoza</option>
      </Select>
      {place === "LOADING" && brus.length > 0 && (
        <Select name="bruId" aria-label="BRU" defaultValue={cam.bruId ?? ""} className="w-40">
          <option value="">Hamma yuklash</option>{brus.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      )}
      <Checkbox name="shown" label="Ko'rinsin" defaultChecked={!cam.hidden} />
      <Button variant="ghost" size="sm" disabled={pending}><Save className="size-4" />Saqlash</Button>
      {state?.error && <span role="alert" className="text-xs text-red-600">{state.error}</span>}
      {state?.ok && <span role="status" className="text-xs text-emerald-700">{state.note}</span>}
    </form>
  );
}

/** Obyekt: nomi, tartibi va kimlar ko'rishi. `site` yo'q — yangi obyekt. */
export function SiteForm({ site, users }: { site?: { id: string; name: string; sort: number; userIds: string[] }; users: Option[] }) {
  const [state, act, pending] = useActionState(saveSite, undefined);
  return (
    <form action={act} className="space-y-3">
      {site && <input type="hidden" name="id" value={site.id} />}
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Obyekt nomi" className="w-full sm:w-64"><Input name="name" required maxLength={80} defaultValue={site?.name} placeholder="Masalan: Asosiy zavod" aria-invalid={state?.field === "name" || undefined} /></Field>
        <Field label="Tartib raqami" className="w-28"><Input name="sort" type="number" min={0} max={9999} defaultValue={site?.sort ?? 0} /></Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-slate-700">Faqat shu xodimlar ko&apos;rsin</legend>
        {users.length === 0
          ? <p className="text-sm text-slate-500">Kamera ko&apos;rish ruxsati berilgan xodim yo&apos;q</p>
          : <div className="flex max-h-48 flex-wrap gap-x-5 gap-y-2 overflow-y-auto">{users.map((u) => <Checkbox key={u.id} name="userIds[]" value={u.id} label={u.name} defaultChecked={site?.userIds.includes(u.id)} />)}</div>}
      </fieldset>
      {!!site?.userIds.length && <Checkbox name="open" label="Cheklovni olib tashlash — kamera ruxsati bor hamma ko'radi" />}
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={site ? "secondary" : "primary"} disabled={pending}><Save className="size-4" />{site ? "Saqlash" : "Obyekt qo'shish"}</Button>
        {site && <DeleteButton action={deleteSite} id={site.id} name={site.name} title="Obyektni o'chirish" />}
      </div>
    </form>
  );
}
