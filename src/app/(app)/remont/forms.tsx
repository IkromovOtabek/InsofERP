"use client";

import { useActionState, useState, useTransition } from "react";
import { Ban, Check, Copy, Link2, Save, Undo2, Unlink } from "lucide-react";
import { Button, Field, FormActions, FormError, FormSuccess, FormWarning, Input, Textarea } from "@/components/ui";
import { SearchSelect } from "@/components/ui/search-select";
import { cancelTask, createTask, decide, makeInvite, saveSheet, unlinkContact, updateTask } from "./actions";

type Opt = { id: string; name: string };
export type TaskValues = { id: string; date: string; line: string; equipment: string; title: string; assigneeId: string };

export function TaskForm({ task, staff, equipment, lines, defaultDate }: { task?: TaskValues; staff: Opt[]; equipment: string[]; lines: string[]; defaultDate?: string }) {
  const [state, act, pending] = useActionState(task ? updateTask : createTask, undefined);
  const [who, setWho] = useState(task?.assigneeId ?? "");
  const err = (f: string) => (state?.field === f ? state.error : undefined);
  return (
    <form action={act} className="space-y-4">
      {task && <input type="hidden" name="id" value={task.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sana" error={err("date")}><Input type="date" name="date" required defaultValue={task?.date ?? defaultDate} /></Field>
        <Field label="Mas'ul xodim" error={err("assigneeId")}><SearchSelect name="assigneeId" options={staff} value={who} onChange={setWho} required ariaLabel="Mas'ul xodim" /></Field>
        <Field label="Uskuna" error={err("equipment")}><Input name="equipment" required maxLength={200} list="remont-uskuna" defaultValue={task?.equipment} /></Field>
        <Field label="Ishlab chiqarish yo'nalishi" error={err("line")}><Input name="line" maxLength={120} list="remont-yonalish" defaultValue={task?.line} /></Field>
      </div>
      <Field label="Bajariladigan ish" error={err("title")}><Textarea name="title" required maxLength={500} defaultValue={task?.title} /></Field>
      <datalist id="remont-uskuna">{equipment.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="remont-yonalish">{lines.map((x) => <option key={x} value={x} />)}</datalist>
      {!state?.field && <FormError error={state?.error} />}
      <FormSuccess text={state?.ok ? state.note : undefined} />
      <FormActions><Button disabled={pending}><Save className="size-4" />{pending ? "Saqlanmoqda…" : "Saqlash"}</Button></FormActions>
    </form>
  );
}

export function CancelForm({ id }: { id: string }) {
  const [state, act, pending] = useActionState(cancelTask, undefined);
  return (
    <form action={act} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <Field label="Sababi"><Input name="reason" required maxLength={300} /></Field>
      <FormError error={state?.error} />
      <Button variant="danger" disabled={pending}><Ban className="size-4" />Vazifani bekor qilish</Button>
    </form>
  );
}

export function DecideForm({ reportId }: { reportId: string }) {
  const [state, act, pending] = useActionState(decide, undefined);
  return (
    <form action={act} className="space-y-3">
      <input type="hidden" name="reportId" value={reportId} />
      <Field label="Izoh" hint="Qaytarishda majburiy: nimani qayta ishlash kerak"><Textarea name="note" maxLength={1000} /></Field>
      <FormError error={state?.error} />
      <div className="flex flex-wrap gap-2">
        <Button name="qaror" value="ha" disabled={pending}><Check className="size-4" />Tasdiqlash</Button>
        <Button name="qaror" value="yoq" variant="secondary" disabled={pending}><Undo2 className="size-4" />Qayta ishlashga yuborish</Button>
      </div>
    </form>
  );
}

export function ContactActions({ id, linked }: { id: string; linked: boolean }) {
  const [link, setLink] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, start] = useTransition();
  const copy = async (v: string) => { try { await navigator.clipboard.writeText(v); setMsg("Nusxalandi — xodimga yuboring"); } catch { setMsg("Havolani belgilab nusxalang"); } };
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => {
          const r = await makeInvite(id);
          if (r?.link) { setLink(r.link); await copy(r.link); } else setMsg(r?.error ?? "Havola yaratilmadi");
        })}><Link2 className="size-4" />{linked ? "Yangi havola" : "Ulanish havolasi"}</Button>
        {linked && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { if (confirm("Xodim remont botidan uzilsinmi?")) start(async () => { await unlinkContact(id); }); }}><Unlink className="size-4" />Uzish</Button>}
      </div>
      {link && <div className="flex w-72 max-w-full items-center gap-1"><Input readOnly value={link} aria-label="Ulanish havolasi" onFocus={(e) => e.target.select()} /><Button type="button" variant="ghost" size="sm" aria-label="Nusxalash" onClick={() => copy(link)}><Copy className="size-4" /></Button></div>}
      {msg && <span role="status" className="text-xs text-slate-500">{msg}</span>}
    </div>
  );
}

export function SheetForm({ sheetId, email }: { sheetId: string | null; email: string | null }) {
  const [state, act, pending] = useActionState(saveSheet, undefined);
  const err = (f: string) => (state?.field === f ? state.error : undefined);
  return (
    <form action={act} className="space-y-4">
      <Field label="Google jadval havolasi" error={err("sheet")}><Input name="sheet" required defaultValue={sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : ""} placeholder="https://docs.google.com/spreadsheets/d/…" /></Field>
      <Field label="Xizmat hisobi kaliti (JSON fayl)" error={err("key")} hint={email ? "Saqlangan. Almashtirish kerak bo'lsagina yangi fayl tanlang" : "Bazada shifrlangan holda saqlanadi"}><Input name="key" type="file" accept="application/json,.json" className="py-1.5" /></Field>
      <FormSuccess text={state?.ok ? state.note : undefined} />
      <FormWarning text={state?.warn} />
      <Button disabled={pending}><Save className="size-4" />{pending ? "Tekshirilmoqda…" : "Saqlash va ulash"}</Button>
    </form>
  );
}
