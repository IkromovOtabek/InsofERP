"use client";

import { useState, useTransition } from "react";
import { Ban, Check, ListTodo, StickyNote, X } from "lucide-react";
import { Button, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { addDaysIso, todayIso } from "@/lib/crm/dates";
import type { ActionState } from "@/lib/action";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import { addNoteAction, addTaskAction, blockClientAction, cancelTaskAction, doneTaskAction, setTagAction, unblockClientAction } from "./actions";


/** Lenta ostidagi yozish maydoni (amoCRM «Примечание / Задача»): Izoh yoki Vazifa */
export function Composer({ customerId, canTask, manager, users, myId, dealId }: {
  customerId: string; canTask: boolean; manager: boolean; users: { id: string; label: string }[]; myId: string; dealId?: string;
}) {
  const [mode, setMode] = useState<"note" | "task">("note");
  const [text, setText] = useState("");
  const [kind, setKind] = useState("CALL");
  const [due, setDue] = useState(`${addDaysIso(todayIso(), 1)}T10:00`);
  const [assignee, setAssignee] = useState(myId);
  const [msg, setMsg] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  if (!canTask) return null;
  const quick = (days: number, hh = "10:00") => setDue(`${addDaysIso(todayIso(), days)}T${hh}`);
  const submit = () => start(async () => {
    const r = mode === "note" ? await addNoteAction(customerId, text, dealId) : await addTaskAction(customerId, { kind, text, due, assigneeId: assignee, dealId });
    setMsg(r);
    if (r?.ok) setText("");
  });
  const tab = (m: "note" | "task", label: string, Icon: typeof StickyNote) => (
    <button type="button" onClick={() => { setMode(m); setMsg(undefined); }}
      className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium", mode === m ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>
      <Icon size={14} /> {label}
    </button>
  );
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="mb-2 flex gap-1">{tab("note", "Izoh", StickyNote)}{tab("task", "Vazifa", ListTodo)}</div>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === "note" ? "Izoh yozing…" : "Nima qilish kerak? Masalan: narxni aytib qayta qo'ng'iroq qilish"}
        aria-label={mode === "note" ? "Izoh" : "Vazifa"} className="min-h-16"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }} />
      {mode === "task" && (
        <div className="mt-2 grid gap-2 sm:grid-cols-[9rem_1fr_auto]">
          <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Vazifa turi">
            {Object.entries(TASK_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Muddat" className="w-auto" />
            {[["Bugun", 0, "17:00"], ["Ertaga", 1, "10:00"], ["3 kun", 3, "10:00"], ["Hafta", 7, "10:00"]].map(([l, d, h]) => (
              <button key={l as string} type="button" onClick={() => quick(d as number, h as string)} className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-600 hover:bg-slate-50">{l}</button>
            ))}
          </div>
          {manager && users.length > 1 && (
            <Select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Mas'ul">
              {users.map((u) => <option key={u.id} value={u.id}>{u.id === myId ? `${u.label} (men)` : u.label}</option>)}
            </Select>
          )}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <Button type="button" onClick={submit} disabled={pending || !text.trim()} size="sm">{pending ? "Saqlanmoqda…" : mode === "note" ? "Izohni saqlash" : "Vazifa qo'yish"}</Button>
        {msg?.ok && <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><Check size={13} /> {msg.note}</span>}
        <FormError error={msg?.error} />
        <span className="ml-auto hidden text-[11px] text-slate-400 sm:inline">⌘ + Enter — saqlash</span>
      </div>
    </div>
  );
}

/** Ochiq vazifa: «Bajarildi» (natija bilan) yoki «Bekor qilish» */
export function TaskActions({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionState>) => start(async () => { const r = await fn(); setErr(r?.error ?? null); if (r?.ok) setOpen(false); });
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-emerald-700"><Check size={13} /> Bajarildi</button>
        <button type="button" disabled={pending} onClick={() => run(() => cancelTaskAction(id))} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-500 hover:bg-slate-50"><X size={13} /> Bekor</button>
        {err && <span className="text-xs text-red-600">{err}</span>}
      </div>
    );
  }
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      <Input value={result} onChange={(e) => setResult(e.target.value)} placeholder="Natija (ixtiyoriy)" aria-label="Natija" className="h-9 min-w-0 flex-1" autoFocus
        onKeyDown={(e) => { if (e.key === "Enter") run(() => doneTaskAction(id, result)); }} />
      <Button type="button" size="sm" disabled={pending} onClick={() => run(() => doneTaskAction(id, result))}>Saqlash</Button>
      <button type="button" onClick={() => setOpen(false)} className="text-[12px] text-slate-500 hover:text-slate-800">Bekor</button>
      {err && <span className="text-xs text-red-600">{err}</span>}
    </div>
  );
}

/** Mijoz belgilari — bosib qo'yiladi / olinadi */
export function TagPicker({ customerId, tags, canEdit }: { customerId: string; tags: { id: string; label: string; on: boolean }[]; canEdit: boolean }) {
  const [state, setState] = useState(tags);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const shown = canEdit ? state : state.filter((t) => t.on);
  if (!shown.length) return <p className="text-[13px] text-slate-400">Belgi yo&apos;q</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {shown.map((t) => (
        <button key={t.id} type="button" disabled={!canEdit || pending} aria-pressed={t.on}
          onClick={() => start(async () => {
            setState((s) => s.map((x) => (x.id === t.id ? { ...x, on: !x.on } : x)));
            const r = await setTagAction(customerId, t.id, !t.on);
            if (r?.error) { setErr(r.error); setState((s) => s.map((x) => (x.id === t.id ? { ...x, on: t.on } : x))); }
          })}
          className={cn("rounded-full border px-2.5 py-1 text-[12px] font-medium transition",
            t.on ? "border-violet-300 bg-violet-50 text-violet-800" : "border-dashed border-slate-300 text-slate-500 hover:border-slate-400",
            !canEdit && "cursor-default")}>
          {t.on ? "✓ " : "+ "}{t.label}
        </button>
      ))}
      {err && <span className="text-xs text-red-600">{err}</span>}
    </div>
  );
}

/** Blok: sababi bilan qo'yish / chiqarish */
export function BlockControl({ customerId, blocked }: { customerId: string; blocked: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  if (blocked) {
    return (
      <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => start(async () => setMsg(await unblockClientAction(customerId)))}>
        Blokdan chiqarish
      </Button>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-red-600 hover:text-red-700">
        <Ban size={14} /> Blokka qo&apos;yish
      </button>
    );
  }
  return (
    <div className="grid gap-2">
      <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sababi: masalan, spam qo'ng'iroq, raqobatchi" aria-label="Blok sababi" autoFocus />
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="danger" disabled={pending} onClick={() => start(async () => setMsg(await blockClientAction(customerId, reason)))}>Blokka qo&apos;yish</Button>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-slate-500">Bekor</button>
        <FormError error={msg?.error} />
      </div>
    </div>
  );
}
