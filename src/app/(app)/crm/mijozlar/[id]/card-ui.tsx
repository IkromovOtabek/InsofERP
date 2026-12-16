"use client";

import { useEffect, useState, useTransition } from "react";
import { Ban, Check, ListTodo, Pencil, Phone, Plus, StickyNote, Trash2, X } from "lucide-react";
import { Button, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { TASK_SLOTS, addDaysIso, nowHm, todayIso } from "@/lib/crm/dates";
import type { ActionState } from "@/lib/action";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import { formatPhone } from "@/lib/phone";
import { addNoteAction, addTaskAction, blockClientAction, cancelTaskAction, doneTaskAction, saveExtraPhonesAction, setTagAction, taskBusySlotsAction, unblockClientAction } from "./actions";


/** Lenta ostidagi yozish maydoni (amoCRM «Примечание / Задача»): Izoh yoki Vazifa */
export function Composer({ customerId, canTask, manager, users, myId, dealId }: {
  customerId: string; canTask: boolean; manager: boolean; users: { id: string; label: string }[]; myId: string; dealId?: string;
}) {
  const [mode, setMode] = useState<"note" | "task">("note");
  const [text, setText] = useState("");
  const [kind, setKind] = useState("CALL");
  // Muddat: kun + vaqt (5 daqiqalik slot). Mas'ulning shu vaqtda ochiq vazifasi bo'lsa — «band», tanlansa server keyingi bo'sh
  // vaqtga suradi (kun to'lsa ertasiga); qaysi vaqtga tushishi formada oldindan yoziladi
  const [date, setDate] = useState(addDaysIso(todayIso(), 1));
  const [want, setWant] = useState("10:00");
  const [busy, setBusy] = useState<string[] | null>(null);
  const [assignee, setAssignee] = useState(myId);
  const [msg, setMsg] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  const [ver, setVer] = useState(0);
  useEffect(() => {
    if (mode !== "task" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let live = true;
    setBusy(null);
    taskBusySlotsAction(assignee, date).then((b) => { if (live) setBusy(b); }).catch(() => { if (live) setBusy([]); });
    return () => { live = false; };
  }, [mode, date, assignee, ver]);
  const past = date < todayIso() ? "99:99" : date === todayIso() ? nowHm() : "";
  const busySet = new Set(busy ?? []);
  const slots = TASK_SLOTS.filter((t) => t > past);
  const time = slots.includes(want) ? want : slots.find((t) => t >= want) ?? slots[0] ?? "";
  // Saqlanganda qaysi vaqtga tushadi: tanlangani yoki undan keyingi birinchi bo'sh; shu kunda qolmasa — keyingi kun
  const lands = busy == null ? time : slots.find((t) => t >= time && !busySet.has(t)) ?? null;
  if (!canTask) return null;
  const quick = (days: number, hh = "10:00") => { setDate(addDaysIso(todayIso(), days)); setWant(hh); };
  const submit = () => start(async () => {
    // Bu kunda vaqt qolmagan (kech) — server keyingi ish kunining birinchi bo'sh vaqtiga qo'yadi
    const r = mode === "note" ? await addNoteAction(customerId, text, dealId) : await addTaskAction(customerId, { kind, text, due: `${date}T${time || TASK_SLOTS.at(-1)}`, assigneeId: assignee, dealId });
    setMsg(r);
    if (r?.ok) setText("");
    if (mode === "task") setVer((v) => v + 1);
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
            <Input type="date" value={date} min={todayIso()} onChange={(e) => setDate(e.target.value)} aria-label="Muddat kuni" className="w-auto" />
            <Select value={time} onChange={(e) => setWant(e.target.value)} aria-label="Vaqt" className="w-auto" disabled={busy == null || !slots.length}
              title="Band vaqt tanlansa — vazifa keyingi bo'sh vaqtga qo'yiladi">
              {busy == null ? <option value={time}>…</option> : slots.length ? slots.map((t) => <option key={t} value={t}>{t}{busySet.has(t) ? " — band" : ""}</option>) : <option value="">Bugun vaqt qolmadi</option>}
            </Select>
            {busy != null && lands !== time && (
              <span className="text-[12px] text-amber-700">{lands ? `${time || "—"} band → ${lands} ga qo'yiladi` : "Bu kun to'lgan → keyingi kunga qo'yiladi"}</span>
            )}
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

/**
 * Qo'shimcha kontaktlar: zavodning boshqa xodimlari (nomi + raqami). «Raqam qo'shish» — yangi qator; saqlanganda ro'yxat
 * butunligicha almashadi. Raqam bosilsa — qo'ng'iroq (tel:).
 */
export function ExtraPhones({ customerId, phones, canEdit }: { customerId: string; phones: { id: string; name: string; phone: string }[]; canEdit: boolean }) {
  const [edit, setEdit] = useState(false);
  const [rows, setRows] = useState(phones.map((p) => ({ name: p.name, phone: formatPhone(p.phone) })));
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, k: "name" | "phone", v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const open = () => { setRows(phones.length ? phones.map((p) => ({ name: p.name, phone: formatPhone(p.phone) })) : [{ name: "", phone: "" }]); setErr(null); setEdit(true); };

  if (!edit) {
    return (
      <div className="grid gap-2">
        {phones.length === 0 ? <p className="text-[13px] text-slate-400">Qo&apos;shimcha raqam yo&apos;q</p> : (
          <ul className="divide-y divide-slate-100">
            {phones.map((p) => (
              <li key={p.id} className="flex min-h-11 items-center justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate text-sm text-slate-700" title={p.name}>{p.name}</span>
                <a href={`tel:${p.phone}`} className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-slate-900 tabular hover:text-emerald-700 hover:underline">
                  <Phone size={14} className="text-emerald-600" />{formatPhone(p.phone)}
                </a>
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div>
            <Button type="button" variant="secondary" size="sm" onClick={open}>
              {phones.length ? <><Pencil size={14} /> Tahrirlash</> : <><Plus size={14} /> Raqam qo&apos;shish</>}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)_auto] items-center gap-2">
          <Input value={r.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Kim: Ta'minotchi Alisher" aria-label={`${i + 1}-kontakt nomi`} autoFocus={i === rows.length - 1 && !r.name} />
          <Input value={r.phone} onChange={(e) => set(i, "phone", e.target.value)} type="tel" inputMode="tel" placeholder="+998 90 123 45 67" aria-label={`${i + 1}-kontakt raqami`} />
          <button type="button" aria-label="Qatorni olib tashlash" title="Olib tashlash" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 size={15} /></button>
        </div>
      ))}
      <div>
        <Button type="button" variant="secondary" size="sm" onClick={() => setRows((x) => [...x, { name: "", phone: "" }])}><Plus size={14} /> Raqam qo&apos;shish</Button>
      </div>
      <FormError error={err ?? undefined} />
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={pending} onClick={() => start(async () => {
          const r = await saveExtraPhonesAction(customerId, rows);
          if (r?.error) { setErr(r.error); return; }
          setEdit(false);
        })}>{pending ? "…" : <><Check size={14} /> Saqlash</>}</Button>
        <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => setEdit(false)}><X size={14} /> Bekor</Button>
      </div>
    </div>
  );
}
