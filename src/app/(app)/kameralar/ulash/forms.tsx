"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { Download, Save, Unlink } from "lucide-react";
import { Button, Checkbox, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import { disconnectAgent, makeInstaller, saveCamera } from "./actions";

function useInstaller() {
  const [state, act, pending] = useActionState(makeInstaller, undefined);
  useEffect(() => {
    if (!state?.file) return;
    const url = URL.createObjectURL(new Blob([state.file], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url; a.download = "insof-kamera-ornatish.cmd"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, [state]);
  return { state, act, pending };
}

export function NewAgent() {
  const { state, act, pending } = useInstaller();
  return (
    <form action={act} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Kompyuter nomi" className="w-full sm:w-72"><Input name="name" required maxLength={60} defaultValue="Zavod kompyuteri" /></Field>
        <Button disabled={pending}><Download className="size-4" />{pending ? "Tayyorlanmoqda…" : "O'rnatish faylini olish"}</Button>
      </div>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </form>
  );
}

export function AgentActions({ id, name }: { id: string; name: string }) {
  const { state, act, pending } = useInstaller();
  const [msg, setMsg] = useState<ActionState>(undefined);
  const [busy, start] = useTransition();
  const error = state?.error ?? msg?.error;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {error && <span className="text-xs text-red-600">{error}</span>}
      <form action={act} onSubmit={(e) => { if (!confirm("Yangi o'rnatish fayli olinsinmi? Kompyuterdagi dastur yangi fayl o'rnatilguncha ishlamay turadi.")) e.preventDefault(); }}>
        <input type="hidden" name="id" value={id} /><input type="hidden" name="name" value={name} />
        <Button variant="ghost" size="sm" disabled={pending}><Download className="size-4" />Yangi fayl</Button>
      </form>
      <Button type="button" variant="ghost" size="sm" disabled={busy}
        onClick={() => { if (confirm("Kompyuter uzilsinmi? Uning kameralari ro'yxatdan tushadi.")) start(async () => setMsg(await disconnectAgent(id))); }}>
        <Unlink className="size-4" />Uzish
      </Button>
    </div>
  );
}

export function CameraRow({ cam, brus }: { cam: { id: string; name: string | null; sourceName: string; sort: number; hidden: boolean; place: string | null; bruId: string | null }; brus: { id: string; name: string }[] }) {
  const [place, setPlace] = useState(cam.place ?? "");
  const [state, act, pending] = useActionState(saveCamera, undefined);
  return (
    <form action={act} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={cam.id} />
      <Input name="name" aria-label="Kamera nomi" defaultValue={cam.name ?? ""} placeholder={cam.sourceName} maxLength={80} className="w-56" />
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
      {state?.error && <span className="text-xs text-red-600">{state.error}</span>}
      {state?.ok && <span className="text-xs text-emerald-700">{state.note}</span>}
    </form>
  );
}
