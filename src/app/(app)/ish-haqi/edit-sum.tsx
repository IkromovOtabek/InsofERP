"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { Input } from "@/components/ui";
import { money } from "@/lib/format";
import type { ActionState } from "@/lib/action";

/**
 * Kassasiz berilgan summa katagi (avans varaqasi va vedomost): qalamcha → summa maydoni → saqlash (Enter), Esc — yopish.
 * Kassadan berilgan qatorda ishlatilmaydi — u kassa chiqimi bilan bog'langan.
 */
export function EditSum({ value, label, action }: { value: number; label: string; action: (amount: string) => Promise<ActionState> }) {
  const router = useRouter();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>(); // saqlangandan keyin: oylik ham tuzatilgan bo'lsa — nima o'zgargani
  const [busy, start] = useTransition();
  const close = () => { setDraft(null); setError(undefined); };
  const save = () => start(async () => {
    let r: ActionState;
    try { r = await action(draft ?? ""); } catch { r = { error: "Saqlanmadi — internet yoki sessiyani tekshiring" }; }
    if (r?.error) { setError(r.error); return; }
    close();
    setNote(r?.note);
    router.refresh();
  });
  if (draft == null) {
    return (
      <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex items-center gap-1 whitespace-nowrap tabular">
        {money(value)}
        <button type="button" onClick={() => { setNote(undefined); setDraft(String(value)); }} title="Summani tahrirlash" aria-label={`${label} — summani tahrirlash`}
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-900"><Pencil size={13} /></button>
      </span>
      {note && <span role="status" className="max-w-64 text-left text-xs font-normal whitespace-normal text-emerald-700">{note}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex items-center gap-1">
        <Input type="number" min={1} step={1000} value={draft} autoFocus disabled={busy} aria-label={`${label} — berilgan summa`} className="h-8 w-36 text-right"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (!busy) save(); } else if (e.key === "Escape") close(); }} />
        <button type="button" onClick={save} disabled={busy} title="Saqlash" aria-label="Saqlash" className="rounded p-1.5 text-emerald-700 hover:bg-emerald-50 disabled:opacity-60">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
        </button>
        <button type="button" onClick={close} disabled={busy} title="Yopish" aria-label="Yopish" className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><X size={15} /></button>
      </span>
      {error && <span role="alert" className="max-w-64 text-left text-xs font-normal whitespace-normal text-red-600">{error}</span>}
    </span>
  );
}
