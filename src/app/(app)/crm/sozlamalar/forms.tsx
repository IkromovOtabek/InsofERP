"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { Check, Plus } from "lucide-react";
import { Button, Checkbox, Field, FormError, Input, Select } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import { GROUP_LABEL } from "@/lib/crm/labels";
import { cn } from "@/lib/utils";
import { rotatePbxHook, saveActivity, saveCallAi, saveExt, sendCallReportNow, saveOption, savePipeline, saveResult, saveStage, syncPbxNow } from "./actions";

type Act = (p: ActionState, fd: FormData) => Promise<ActionState>;

/** Saqlangandan keyin forma tozalanmasin (React 19 action reset) — onSubmit orqali; yangi qator formasi faqat muvaffaqiyatdan keyin tozalanadi */
function useForm(fn: Act, isNew = false) {
  const [state, action, pending] = useActionState<ActionState, FormData>(fn, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (isNew && state?.ok) ref.current?.reset(); }, [state, isNew]);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
  return { state, pending, onSubmit, ref };
}

function Status({ state }: { state: ActionState }) {
  if (state?.error) return <FormError error={state.error} />;
  if (state?.ok) return <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><Check size={13} /> {state.note}</span>;
  return null;
}

export type OptionRow = { id: string; label: string; sort: number; isActive: boolean; used: number };

export function OptionForm({ kind, row }: { kind: string; row?: OptionRow }) {
  const { state, pending, onSubmit, ref } = useForm(saveOption.bind(null, row?.id ?? null), !row);
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid grid-cols-[1fr_4.5rem] items-end gap-2 py-2 sm:grid-cols-[1fr_5rem_auto_auto]">
      <input type="hidden" name="kind" value={kind} />
      <Input name="label" defaultValue={row?.label} placeholder={row ? undefined : "Yangi qiymat"} aria-label="Nomi" required />
      <Input name="sort" type="number" defaultValue={row?.sort ?? 50} aria-label="Tartib" title="Tartib (kichigi tepada)" />
      {row ? <Checkbox name="isActive" defaultChecked={row.isActive} label={row.used ? `Faol · ${row.used}` : "Faol"} /> : <input type="hidden" name="isActive" value="1" />}
      <Button type="submit" variant={row ? "secondary" : "primary"} size="sm" disabled={pending} className="min-h-10">{row ? "Saqlash" : <><Plus size={14} /> Qo'shish</>}</Button>
      <div className="col-span-full empty:hidden"><Status state={state} /></div>
    </form>
  );
}

export type ResultRow = { id: string; label: string; stage: number; group: string; nextRule: string; defaultDays: number | null; sort: number; isActive: boolean; used: number };
const RULES: Record<string, string> = { REQUIRED: "Majburiy", OPTIONAL: "Ixtiyoriy", NONE: "Kerak emas" };

export function ResultForm({ row }: { row?: ResultRow }) {
  const { state, pending, onSubmit, ref } = useForm(saveResult.bind(null, row?.id ?? null), !row);
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid grid-cols-2 items-end gap-2 border-b border-slate-100 py-3 last:border-0 sm:grid-cols-[1.6fr_4rem_1fr_1fr_4.5rem_4rem_auto_auto]">
      <Field label="Natija" className="col-span-2 sm:col-span-1"><Input name="label" defaultValue={row?.label} required /></Field>
      <Field label="Bosqich"><Input name="stage" type="number" defaultValue={row?.stage ?? 2} /></Field>
      <Field label="Guruh"><Select name="group" defaultValue={row?.group ?? "CONTINUE"}>{Object.entries(GROUP_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field label="Keyingi sana"><Select name="nextRule" defaultValue={row?.nextRule ?? "REQUIRED"}>{Object.entries(RULES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field label="+ kun"><Input name="defaultDays" type="number" defaultValue={row?.defaultDays ?? ""} /></Field>
      <Field label="Tartib"><Input name="sort" type="number" defaultValue={row?.sort ?? 50} /></Field>
      {row ? <Checkbox name="isActive" defaultChecked={row.isActive} label={row.used ? `Faol · ${row.used}` : "Faol"} /> : <input type="hidden" name="isActive" value="1" />}
      <Button type="submit" variant={row ? "secondary" : "primary"} size="sm" disabled={pending} className="min-h-10">{row ? "Saqlash" : <><Plus size={14} /> Qo'shish</>}</Button>
      <div className="col-span-full empty:hidden"><Status state={state} /></div>
    </form>
  );
}

export function ActivityForm({ active, cold, step }: { active: number; cold: number; step: number }) {
  const { state, pending, onSubmit } = useForm(saveActivity);
  return (
    <form onSubmit={onSubmit} className="grid max-w-md gap-3 sm:grid-cols-2">
      <Field label="«Faol» — oxirgi zayafkadan, kun" hint={`0–${active} kun`}><Input name="crmActiveDays" type="number" defaultValue={active} required /></Field>
      <Field label="«Sovib qoldi» — gacha, kun" hint={`${active + 1}–${cold}; undan keyin «Eski: qayta aloqa kerak»`}><Input name="crmColdDays" type="number" defaultValue={cold} required /></Field>
      <Field label="Vazifalar oralig'i" hint="09:00 band bo'lsa keyingi vazifa shuncha keyinga suriladi" className="sm:col-span-2">
        <Select name="crmTaskStepMin" defaultValue={String(step)}>
          <option value="15">Har 15 daqiqa (09:00, 09:15, 09:30…)</option>
          <option value="30">Har 30 daqiqa (09:00, 09:30, 10:00…)</option>
        </Select>
      </Field>
      <div className="flex items-center gap-3 sm:col-span-2"><Button type="submit" disabled={pending}>Saqlash</Button><Status state={state} /></div>
    </form>
  );
}

/** AI qo'ng'iroq tahlili sozlamasi */
export function CallAiForm({ enabled, telegram, live, liveOpts, report, reportHour, minTalk, ready }: {
  enabled: boolean; telegram: boolean; live: boolean; liveOpts: { subtitles: boolean; prices: boolean; tips: boolean };
  report: boolean; reportHour: number; minTalk: number; ready: boolean;
}) {
  const { state, pending, onSubmit } = useForm(saveCallAi);
  const [liveOn, setLiveOn] = useState(live);
  return (
    <form onSubmit={onSubmit} className="grid max-w-md gap-3">
      <Checkbox name="crmAiEnabled" label="Qo'ng'iroqlarni AI tahlil qilsin" defaultChecked={enabled} disabled={!ready && !enabled} />
      <Checkbox name="crmAiTelegram" label="Har tahlildan keyin operator va direktorga Telegram xabar" defaultChecked={telegram} />
      <Checkbox name="crmLiveAi" label="Jonli yordamchi: suhbat paytida matn, narx va maslahat (brauzer telefonida)" defaultChecked={live} disabled={!ready && !live}
        onChange={(e) => setLiveOn(e.currentTarget.checked)} />
      <fieldset className={cn("grid gap-2 rounded-lg border border-slate-200 p-3", !liveOn && "opacity-50")}>
        <legend className="px-1 text-xs font-semibold text-slate-500">Yordamchini sozlash</legend>
        <Checkbox name="crmLiveSubtitles" label="Subtitr — suhbat matni ekranda" defaultChecked={liveOpts.subtitles} />
        <Checkbox name="crmLivePrices" label="Narx bo'yicha yordamchi — katalog narxi, naqd va QQS bilan summa" defaultChecked={liveOpts.prices} />
        <Checkbox name="crmLiveTips" label="Maslahatlar — «Ayting» va «Aniqlang»" defaultChecked={liveOpts.tips} />
      </fieldset>
      <Checkbox name="crmAiReport" label="Kunlik qo'ng'iroqlar hisoboti Telegramga (direktorga to'liq, operatorga o'ziniki)" defaultChecked={report} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Hisobot soati (Toshkent)" hint="0–23"><Input name="crmAiReportHour" type="number" defaultValue={reportHour} required /></Field>
        <Field label="Minimal gaplashuv, soniya" hint="Bundan qisqa suhbat tahlil qilinmaydi"><Input name="crmAiMinTalkSec" type="number" defaultValue={minTalk} required /></Field>
      </div>
      <div className="flex items-center gap-3"><Button type="submit" disabled={pending}>Saqlash</Button><Status state={state} /></div>
    </form>
  );
}

/** Kunlik qo'ng'iroqlar hisobotini hozir yuborish */
export function CallReportButton() {
  const [state, action, pending] = useActionState<ActionState, FormData>(async () => sendCallReportNow(), undefined);
  return (
    <form onSubmit={(e) => { e.preventDefault(); startTransition(() => action(new FormData())); }} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="secondary" disabled={pending}>{pending ? "Yuborilmoqda…" : "Bugungi hisobotni hozir yuborish"}</Button>
      <Status state={state} />
    </form>
  );
}

/** Telefoniya: xodimning onlinePBX ichki raqami va brauzer telefoni paroli (parol ko'rsatilmaydi — faqat yangisi yoziladi) */
export function ExtForm({ userId, name, ext, hasSecret }: { userId: string; name: string; ext: string; hasSecret: boolean }) {
  const { state, pending, onSubmit, ref } = useForm(saveExt.bind(null, userId));
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLInputElement>("input[name=secret]");
    if (state?.ok && el) el.value = "";
  }, [state, ref]);
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid grid-cols-[1fr_6rem_auto] items-center gap-2 py-2 sm:grid-cols-[1fr_6rem_11rem_auto]">
      <span className="min-w-0 truncate text-sm font-medium text-slate-900">{name}</span>
      <Input name="ext" defaultValue={ext} inputMode="numeric" placeholder="101" aria-label={`${name} — ichki raqam`} />
      <Input name="secret" type="password" autoComplete="new-password" placeholder={hasSecret ? "zaxira parol saqlangan" : "parol shart emas"}
        aria-label={`${name} — ichki raqam paroli (brauzer telefoni)`} className="col-span-2 sm:col-span-1" />
      <Button type="submit" variant="secondary" size="sm" disabled={pending} className="min-h-10">Saqlash</Button>
      <div className="col-span-full empty:hidden"><Status state={state} /></div>
    </form>
  );
}

export function SyncButton() {
  const [state, action, pending] = useActionState<ActionState, FormData>(async () => syncPbxNow(), undefined);
  return (
    <form onSubmit={(e) => { e.preventDefault(); startTransition(() => action(new FormData())); }} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="secondary" disabled={pending}>{pending ? "Olinmoqda…" : "Qo'ng'iroqlarni hozir olish (7 kun)"}</Button>
      <Status state={state} />
    </form>
  );
}

/** Webhook manzili (onlinePBX → Интеграция → Webhooks): ko'rsatish, nusxalash, yangilash */
export function HookForm({ url }: { url: string | null }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(async () => rotatePbxHook(), undefined);
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-2">
      {url && (
        <div className="flex gap-2">
          <Input readOnly value={url} aria-label="Webhook manzili" onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button type="button" variant="secondary" onClick={() => { navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>
            {copied ? "Nusxalandi" : "Nusxalash"}
          </Button>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); if (url && !confirm("Eski manzil ishlamay qoladi — onlinePBX'dagini ham almashtirasiz. Davom etilsinmi?")) return; startTransition(() => action(new FormData())); }} className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending}>{pending ? "Yaratilmoqda…" : url ? "Manzilni yangilash" : "Webhook manzilini yaratish"}</Button>
        <Status state={state} />
      </form>
    </div>
  );
}

const STAGE_COLOR_LABEL: Record<string, string> = { slate: "Kulrang", blue: "Ko'k", violet: "Binafsha", amber: "Sariq", green: "Yashil", red: "Qizil" };

export type PipelineRowForm = { id: string; name: string; sort: number; isActive: boolean; deals: number };

export function PipelineForm({ row }: { row?: PipelineRowForm }) {
  const { state, pending, onSubmit, ref } = useForm(savePipeline.bind(null, row?.id ?? null), !row);
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid grid-cols-[1fr_4.5rem] items-end gap-2 py-2 sm:grid-cols-[1fr_5rem_auto_auto]">
      <Input name="name" defaultValue={row?.name} placeholder={row ? undefined : "Yangi voronka nomi"} aria-label="Voronka nomi" required />
      <Input name="sort" type="number" defaultValue={row?.sort ?? 50} aria-label="Tartib" title="Tartib (kichigi birinchi)" />
      {row ? <Checkbox name="isActive" defaultChecked={row.isActive} label={row.deals ? `Faol · ${row.deals}` : "Faol"} /> : <input type="hidden" name="isActive" value="1" />}
      <Button type="submit" variant={row ? "secondary" : "primary"} size="sm" disabled={pending} className="min-h-10">{row ? "Saqlash" : <><Plus size={14} /> Voronka</>}</Button>
      <div className="col-span-full empty:hidden"><Status state={state} /></div>
    </form>
  );
}

export type StageRowForm = { id: string; name: string; kind: string; color: string; sort: number; isActive: boolean; deals: number };

export function StageForm({ pipelineId, row }: { pipelineId: string; row?: StageRowForm }) {
  const { state, pending, onSubmit, ref } = useForm(saveStage.bind(null, row?.id ?? null), !row);
  const closed = row?.kind === "WON" || row?.kind === "LOST";
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid grid-cols-[1fr_6.5rem] items-end gap-2 py-1.5 sm:grid-cols-[1fr_7rem_4.5rem_auto_auto]">
      <input type="hidden" name="pipelineId" value={pipelineId} />
      <Input name="name" defaultValue={row?.name} placeholder={row ? undefined : "Yangi bosqich"} aria-label="Bosqich nomi" required />
      <Select name="color" defaultValue={row?.color ?? "blue"} aria-label="Rang">
        {Object.entries(STAGE_COLOR_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
      <Input name="sort" type="number" defaultValue={row?.sort ?? 50} aria-label="Tartib" title="Tartib (kichigi chapda)" disabled={closed} />
      {row ? (closed ? <span className="text-xs text-slate-500">{row.kind === "WON" ? "Yopish: muvaffaqiyatli" : "Yopish: rad"}{row.deals ? ` · ${row.deals}` : ""}</span>
        : <Checkbox name="isActive" defaultChecked={row.isActive} label={row.deals ? `Faol · ${row.deals}` : "Faol"} />) : <input type="hidden" name="isActive" value="1" />}
      <Button type="submit" variant={row ? "secondary" : "primary"} size="sm" disabled={pending} className="min-h-10">{row ? "Saqlash" : <><Plus size={14} /> Bosqich</>}</Button>
      <div className="col-span-full empty:hidden"><Status state={state} /></div>
    </form>
  );
}
