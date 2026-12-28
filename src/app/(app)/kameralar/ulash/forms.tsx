"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { Check, Copy, Download, Unlink } from "lucide-react";
import { Button, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import { saveBlob } from "../save";
import { disconnectAgent, makeInstaller } from "./actions";

const MAC_FILE = "insof-kamera-ornatish.command";
const MAC_RUN = `bash ~/Downloads/${MAC_FILE}`;

function useInstaller() {
  const [state, act, pending] = useActionState(makeInstaller, undefined);
  useEffect(() => {
    if (state?.file) saveBlob(new Blob([state.file], { type: "application/octet-stream" }), state.platform === "mac" ? MAC_FILE : "insof-kamera-ornatish.cmd");
  }, [state]);
  return { state, act, pending };
}

/** Brauzer yuklagan faylda bajarish huquqi bo'lmaydi — Mac'da u Terminal orqali ochiladi */
function MacHint() {
  const [done, setDone] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-left text-sm text-slate-700">
      <p>Mac&apos;da «Terminal» dasturini oching, shu buyruqni qo&apos;yib Enter bosing:</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 break-all rounded-md bg-white px-2 py-1 text-[13px] ring-1 ring-slate-200">{MAC_RUN}</code>
        <Button type="button" size="sm" variant="secondary" onClick={() => { navigator.clipboard?.writeText(MAC_RUN).then(() => setDone(true), () => {}); }}>{done ? <><Check className="size-4" />Nusxa olindi</> : <><Copy className="size-4" />Nusxa olish</>}</Button>
      </div>
    </div>
  );
}

const Platform = ({ className }: { className?: string }) => <Select name="platform" aria-label="Kompyuter turi" className={className}><option value="windows">Windows</option><option value="mac">Mac</option></Select>;

export function NewAgent() {
  const { state, act, pending } = useInstaller();
  return (
    <form action={act} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Kompyuter nomi" className="w-full sm:w-72"><Input name="name" required maxLength={60} defaultValue="Zavod kompyuteri" /></Field>
        <Field label="Kompyuter turi" className="w-full sm:w-40"><Platform /></Field>
        <Button disabled={pending}><Download className="size-4" />{pending ? "Tayyorlanmoqda…" : "O'rnatish faylini olish"}</Button>
      </div>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
      {state?.ok && state.platform === "mac" && <MacHint />}
    </form>
  );
}

export function AgentActions({ id, name }: { id: string; name: string }) {
  const { state, act, pending } = useInstaller();
  const [msg, setMsg] = useState<ActionState>(undefined);
  const [busy, start] = useTransition();
  const error = state?.error ?? msg?.error;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <form action={act} className="flex items-center gap-1.5" onSubmit={(e) => { if (!confirm("Yangi o'rnatish fayli olinsinmi? Kompyuterdagi dastur yangi fayl o'rnatilguncha ishlamay turadi.")) e.preventDefault(); }}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="name" value={name} />
          <Platform className="w-32" />
          <Button variant="secondary" size="sm" disabled={pending}><Download className="size-4" />Yangi fayl</Button>
        </form>
        <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => { if (confirm("Kompyuter uzilsinmi? Uning kameralari ro'yxatdan tushadi.")) start(async () => setMsg(await disconnectAgent(id))); }}>
          <Unlink className="size-4" />Uzish
        </Button>
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {state?.ok && state.platform === "mac" && <MacHint />}
    </div>
  );
}
