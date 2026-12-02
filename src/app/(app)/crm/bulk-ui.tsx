"use client";

import { useState, useTransition } from "react";
import { ListTodo, X } from "lucide-react";
import { Button, FormError, Input, Select, Textarea } from "@/components/ui";
import { addDaysIso, todayIso } from "@/lib/crm/dates";
import { TASK_KIND_LABEL } from "@/lib/crm/labels";
import type { ActionState } from "@/lib/action";
import type { BulkTaskInput } from "./bulk-actions";

/** Ommaviy vazifa oynasi (sdelkalar doskasi va mijozlar ro'yxati uchun): turi, matni, muddati, kimga */
export function BulkTaskDialog({ count, manager, users, myId, onClose, onSave }: {
  count: number; manager: boolean; users: { id: string; label: string }[]; myId: string;
  onClose: () => void; onSave: (input: BulkTaskInput) => Promise<ActionState>;
}) {
  const [kind, setKind] = useState("CALL");
  const [text, setText] = useState("");
  const [due, setDue] = useState(`${addDaysIso(todayIso(), 1)}T10:00`);
  // «owner» — har biriga o'z mas'uli; aks holda tanlangan xodim
  const [who, setWho] = useState(manager ? "owner" : myId);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const quick = (days: number, hh: string) => setDue(`${addDaysIso(todayIso(), days)}T${hh}`);
  const save = () => start(async () => {
    const r = await onSave({ kind, text, due, assigneeId: who === "owner" ? null : who, useOwner: who === "owner" });
    if (r?.error) setErr(r.error); else onClose();
  });
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Vazifa qo'yish" onMouseDown={(e) => e.stopPropagation()} className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold text-slate-900"><ListTodo size={18} /> Vazifa qo&apos;yish · {count} ta</h2>
          <button type="button" onClick={onClose} aria-label="Yopish" className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={18} /></button>
        </div>
        <div className="mt-4 grid gap-3">
          <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Vazifa turi">
            {Object.entries(TASK_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} autoFocus aria-label="Vazifa" className="min-h-20"
            placeholder="Nima qilish kerak? Masalan: yangi prays bilan qayta qo'ng'iroq qilish" />
          <div className="flex flex-wrap items-center gap-1.5">
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Muddat" className="w-auto" />
            {([["Bugun", 0, "17:00"], ["Ertaga", 1, "10:00"], ["3 kun", 3, "10:00"], ["Hafta", 7, "10:00"]] as const).map(([l, d, h]) => (
              <button key={l} type="button" onClick={() => quick(d, h)} className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-600 hover:bg-slate-50">{l}</button>
            ))}
          </div>
          {manager && (
            <Select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Kimga">
              <option value="owner">Har biriga o&apos;z mas&apos;uli</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.id === myId ? `${u.label} (men)` : u.label}</option>)}
            </Select>
          )}
          <FormError error={err ?? undefined} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>Bekor qilish</Button>
            <Button type="button" size="sm" disabled={pending || !text.trim()} onClick={save}>{pending ? "Saqlanmoqda…" : `${count} ta vazifa qo'yish`}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
