"use client";

import { useActionState, useState, useTransition } from "react";
import { KeyRound, Pause, Play, Save, Unplug } from "lucide-react";
import type { ActionState } from "@/lib/action";
import { SCOPE_GROUPS } from "@/lib/api/scopes";
import { Badge, Button, Callout, Card, CardHeader, Field, FormError, FormSuccess, Input, LinkButton, Textarea } from "@/components/ui";
import { createApiClient, grantApiScope, revokeApiClient, rotateApiKey, saveApiScopes, saveApiSettings, setApiActive } from "./actions";

export function CopyButton({ text, label = "Nusxalash" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button type="button" variant="secondary" onClick={() => { navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2000); }); }}>
      {done ? "Nusxalandi" : label}
    </Button>
  );
}

/** Ochiq kalit — faqat bir marta, yaratilgan yoki yangilangan zahoti */
function KeyBox({ value }: { value: string }) {
  return (
    <Callout tone="warning" title="Kalitni hozir nusxalab oling — boshqa ko'rsatilmaydi">
      <div className="mt-2 flex flex-wrap gap-2">
        <Input readOnly value={value} aria-label="API kaliti" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 basis-64 font-mono text-xs" />
        <CopyButton text={value} />
      </div>
      <p className="mt-2 text-xs">Kalitni faqat hamkorning mas'ul dasturchisiga, shaxsiy yozishmada bering. Guruhga yubormang.</p>
    </Callout>
  );
}

function ScopeChecks({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-2">
      {SCOPE_GROUPS.map((g) => (
        <fieldset key={g.label}>
          <legend className="mb-1.5 text-sm font-semibold text-slate-900">{g.label}</legend>
          <div className="divide-y divide-slate-100">
            {g.scopes.map((s) => (
              <label key={s.key} className="flex cursor-pointer items-start gap-3 py-2">
                <input type="checkbox" name="scopes[]" value={s.key} checked={value.includes(s.key)}
                  onChange={(e) => onChange(e.target.checked ? [...value, s.key] : value.filter((k) => k !== s.key))}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900 pointer-coarse:h-5 pointer-coarse:w-5" />
                <span className="min-w-0 text-sm">
                  <span className="font-medium text-slate-800">{s.label}</span>{" "}
                  {s.sensitive && <Badge color="amber" dot={false}>Maxfiy</Badge>}
                  <span className="block text-xs text-slate-500">{s.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

export type ApiSettings = { name: string; domain: string; contact: string; allowedIps: string; ratePerMin: number; expiresAt: string };

function SettingsFields({ v }: { v?: ApiSettings }) {
  const [f, setF] = useState<ApiSettings>(v ?? { name: "", domain: "", contact: "", allowedIps: "", ratePerMin: 60, expiresAt: "" });
  const bind = (k: keyof ApiSettings) => ({ name: k, value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((p) => ({ ...p, [k]: e.target.value })) });
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      <Field label="Xizmat nomi"><Input {...bind("name")} required maxLength={80} placeholder="ROP yordamchisi" /></Field>
      <Field label="Mas'ul (ism, telefon)"><Input {...bind("contact")} maxLength={120} /></Field>
      <Field label="Domeni" hint="so'rov shu domen serveridan kelayotgani solishtiriladi"><Input {...bind("domain")} placeholder="rop.example.uz" autoCapitalize="none" /></Field>
      <Field label="Amal qilish muddati" hint="bo'sh — muddatsiz"><Input {...bind("expiresAt")} type="date" /></Field>
      <Field label="Ruxsat etilgan IP manzillar" hint="vergul bilan; bo'sh — istalgan IP"><Textarea {...bind("allowedIps")} rows={2} placeholder="185.10.20.30" /></Field>
      <Field label="Daqiqasiga so'rovlar soni"><Input {...bind("ratePerMin")} type="number" min={1} max={600} inputMode="numeric" required /></Field>
      {v && <input type="hidden" name="expiresWas" value={v.expiresAt} />}
    </div>
  );
}

export function CreateForm() {
  const [state, action, pending] = useActionState(createApiClient, undefined);
  const [scopes, setScopes] = useState<string[]>([]);
  if (state?.key) return (
    <Card>
      <KeyBox value={state.key} />
      <div className="mt-4"><LinkButton href={`/settings/api/${state.id}?tab=guide`}>Qo'llanmani olish</LinkButton></div>
    </Card>
  );
  return (
    <form action={action} className="space-y-4">
      <Card><CardHeader title="Kimga beriladi" /><SettingsFields /></Card>
      <Card>
        <CardHeader title="Ruxsatlar" info="Belgilanmagan bo'lim yopiq turadi. Keyin istalgan payt ochish yoki yopish mumkin. API orqali faqat o'qiladi: hamkor ERP'da hech narsani o'zgartira olmaydi. Kassa, ish haqi, tannarx va qo'ng'iroq audiosi umuman berilmaydi." />
        <ScopeChecks value={scopes} onChange={setScopes} />
      </Card>
      <FormError error={state?.error} />
      <Button disabled={pending}><KeyRound size={16} /> {pending ? "Yaratilmoqda…" : "Kalit yaratish"}</Button>
    </form>
  );
}

export function ScopesForm({ id, scopes }: { id: string; scopes: string[] }) {
  const [state, action, pending] = useActionState(saveApiScopes.bind(null, id), undefined);
  const [value, setValue] = useState(scopes);
  return (
    <form action={action} className="space-y-4">
      <ScopeChecks value={value} onChange={setValue} />
      <FormError error={state?.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending}><Save size={16} /> Saqlash</Button>
        {state?.note && <FormSuccess text={state.note} />}
      </div>
    </form>
  );
}

export function SettingsForm({ id, v }: { id: string; v: ApiSettings }) {
  const [state, action, pending] = useActionState(saveApiSettings.bind(null, id), undefined);
  return (
    <form action={action} className="space-y-4">
      <SettingsFields v={v} />
      <FormError error={state?.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending}><Save size={16} /> Saqlash</Button>
        {state?.note && <FormSuccess text={state.note} />}
      </div>
    </form>
  );
}

export function GrantButton({ id, scope }: { id: string; scope: string }) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => setError((await grantApiScope(id, scope))?.error))}>Ruxsat berish</Button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

/** Kalitni yangilash, vaqtincha to'xtatish, butunlay uzish */
export function KeyActions({ id, active }: { id: string; active: boolean }) {
  const [state, setState] = useState<ActionState & { key?: string }>();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<typeof state>, ask?: string) => { if (ask && !confirm(ask)) return; start(async () => setState(await fn())); };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => setApiActive(id, !active))}>{active ? <><Pause size={16} /> Vaqtincha to'xtatish</> : <><Play size={16} /> Qayta yoqish</>}</Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => rotateApiKey(id), "Eski kalit shu zahoti ishlamay qoladi. Yangi kalit yaratilsinmi?")}><KeyRound size={16} /> Yangi kalit</Button>
        <Button type="button" variant="danger" disabled={pending} onClick={() => run(() => revokeApiClient(id), "Ulanish butunlay uziladi, qaytarib bo'lmaydi. Jurnal saqlanadi. Uzilsinmi?")}><Unplug size={16} /> Butunlay uzish</Button>
      </div>
      <FormError error={state?.error} />
      {state?.key && <KeyBox value={state.key} />}
    </div>
  );
}
