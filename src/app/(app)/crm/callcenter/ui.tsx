"use client";

import { startTransition, useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { CheckCheck, Hand, Phone } from "lucide-react";
import { Button, FormError, Input } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { ActionState } from "@/lib/action";
import { phone as softphone, phoneFallback, phoneNotReady } from "@/lib/pbx/phone";
import { dialAction, handleCallAction, lookupPhoneAction, reanalyzeCallAction, takeCallAction } from "./actions";

/** Navbat qatoridagi «Men olaman» / «Hal qilindi» */
export function QueueButtons({ ids, takenByMe, takenByOther }: { ids: string[]; takenByMe: boolean; takenByOther: string | null }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<ActionState>(undefined);
  const run = (fn: (ids: string[]) => Promise<ActionState>) => start(async () => setMsg(await fn(ids)));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!takenByMe && (
        <button type="button" disabled={pending || !!takenByOther} onClick={() => run(takeCallAction)}
          title={takenByOther ? `${takenByOther} olgan` : undefined}
          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          <Hand size={14} /> Men olaman
        </button>
      )}
      <button type="button" disabled={pending} onClick={() => run(handleCallAction)}
        className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
        <CheckCheck size={14} /> Hal qilindi
      </button>
      {msg?.error && <span className="text-xs text-red-600">{msg.error}</span>}
    </div>
  );
}

/** Raqamga qo'ng'iroq (mijoz kartasi bo'lmasa ham): brauzer telefoni → onlinePBX click-to-call → telefonda `tel:` (kompyuterda yo'naltirilmaydi) */
export function CallNumber({ phone, pbx, label = "Qo'ng'iroq" }: { phone: string; pbx: boolean; label?: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<ActionState>(undefined);
  const cls = "inline-flex min-h-9 items-center gap-1 rounded-lg bg-emerald-500 px-2.5 text-[13px] font-medium text-white hover:bg-emerald-600 disabled:opacity-60";
  return (
    <span className="relative inline-flex">
      <button type="button" disabled={pending} className={cls} onClick={() => start(async () => {
        const fail = (e: string) => { setMsg({ error: e }); setTimeout(() => setMsg(undefined), 8000); };
        if (softphone.ready) {
          const e = await softphone.call(phone);
          if (e) fail(e);
          return;
        }
        const nr = phoneNotReady();
        if (nr) { fail(nr); return; }
        if (!pbx) { const e = phoneFallback(`tel:${phone}`); if (e) fail(e); return; }
        const fd = new FormData(); fd.set("phone", phone);
        const r = await dialAction(undefined, fd);
        setMsg(r); setTimeout(() => setMsg(undefined), 8000);
      })}>
        <Phone size={14} className={cn(pending && "animate-pulse")} /> {pending ? "Ulanmoqda…" : label}
      </button>
      {msg && (
        <span role="status" className={cn("absolute right-0 top-full z-30 mt-2 w-64 rounded-lg px-3 py-2 text-left text-xs shadow-lg ring-1",
          msg.error ? "bg-red-50 text-red-700 ring-red-200" : "bg-emerald-50 text-emerald-800 ring-emerald-200")}>
          {msg.error ?? msg.note}
        </span>
      )}
    </span>
  );
}

/** Terish paneli: raqam → bazadagi mijozni ko'rsatadi → onlinePBX orqali qo'ng'iroq */
export function DialPad({ pbx }: { pbx: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(dialAction, undefined);
  const [phone, setPhone] = useState("");
  const [found, setFound] = useState<{ id: string; name: string } | null | undefined>(undefined);
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [, startLookup] = useTransition();
  const lookup = (v: string) => {
    setFound(undefined);
    if (v.replace(/\D/g, "").length < 9) return;
    startLookup(async () => setFound(await lookupPhoneAction(v)));
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setLocalErr(null);
        const d = phone.replace(/[^\d]/g, "");
        if (!d) return;
        if (softphone.ready) {
          void softphone.call(d, found?.name ?? null).then((err) => { if (err) setLocalErr(err); else setPhone(""); });
          return;
        }
        const nr = phoneNotReady();
        if (nr) { setLocalErr(nr); return; }
        if (!pbx) { setLocalErr(phoneFallback(`tel:+${/^\d{9}$/.test(d) ? `998${d}` : d}`)); return; }
        const fd = new FormData(e.currentTarget); startTransition(() => action(fd));
      }}
      className="grid gap-2"
    >
      <div className="flex gap-2">
        <Input name="phone" type="tel" inputMode="tel" autoComplete="off" placeholder="90 123 45 67" value={phone}
          onChange={(e) => { setPhone(e.target.value); lookup(e.target.value); }} aria-label="Telefon raqami" aria-invalid={state?.field === "phone"} className="text-base" />
        <Button type="submit" disabled={pending || !phone.trim()}><Phone size={15} /> {pending ? "Ulanmoqda…" : "Qo'ng'iroq"}</Button>
      </div>
      {found && <p className="text-sm text-slate-600">Bazada: <Link href={`/crm/mijozlar/${found.id}`} prefetch={false} className="font-medium text-slate-900 underline">{found.name}</Link></p>}
      {found === null && <p className="text-sm text-slate-500">Bazada yo&apos;q — <Link href={`/crm/mijozlar/new?phone=${encodeURIComponent(phone)}`} className="font-medium text-slate-900 underline">mijoz yaratish</Link></p>}
      {state?.ok && <p role="status" className="text-sm text-emerald-700">{state.note}</p>}
      <FormError error={localErr ?? state?.error} />
      {!pbx && <p className="text-xs text-slate-500">Sizga ichki raqam berilmagan — kompyuterdan qo&apos;ng&apos;iroq uchun CRM → Sozlamalar → Telefoniya&apos;da ichki raqam va parol yozilsin.</p>}
    </form>
  );
}

/** Qo'ng'iroq kartasidagi «AI tahlilni qayta boshlash» (CRM menejeri) */
export function ReanalyzeButton({ id, label }: { id: string; label: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<ActionState>(undefined);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary" size="sm" disabled={pending}
        onClick={() => start(async () => setMsg(await reanalyzeCallAction(id)))}>
        {pending ? "Tahlil qilinmoqda… (1–2 daqiqa)" : label}
      </Button>
      <FormError error={msg?.error} />
      {msg?.ok && <span className="text-sm text-emerald-700">{msg.note}</span>}
    </div>
  );
}
