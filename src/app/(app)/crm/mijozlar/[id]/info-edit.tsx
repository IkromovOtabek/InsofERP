"use client";

import { useState, useTransition } from "react";
import { Check, Pencil, Plus, X } from "lucide-react";
import { Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { updateClientFieldAction, type InlineField } from "./actions";

export type InfoItem = {
  label: string;
  /** Ko'rinishi (havola, formatlangan raqam…); bo'sh qiymatda «Qo'shish» */
  view: React.ReactNode;
  /** Tahrirlanadigan maydon; bo'lmasa — faqat ko'rinadi */
  field?: InlineField;
  value?: string;
  type?: "text" | "tel" | "url" | "textarea" | "select";
  options?: { id: string; label: string }[];
  /** Tanlovda bo'sh qiymat bo'lmasin (Manba) */
  required?: boolean;
  placeholder?: string;
};

/**
 * Mijoz «Ma'lumotlar» bloki: har qator ustiga bosilsa joyida tahrirlanadi (Enter — saqlash, Esc — bekor).
 * Bo'sh maydonlar «Qo'shish» bilan ko'rinadi — operator kartani qo'ng'iroq paytida to'ldirib boradi.
 */
export function InfoEdit({ customerId, items, canEdit }: { customerId: string; items: InfoItem[]; canEdit: boolean }) {
  return (
    <dl className="divide-y divide-slate-100 text-sm">
      {items.map((it) => <Row key={it.label} customerId={customerId} it={it} canEdit={canEdit && !!it.field} />)}
    </dl>
  );
}

function Row({ customerId, it, canEdit }: { customerId: string; it: InfoItem; canEdit: boolean }) {
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState(it.value ?? "");
  const [err, setErr] = useState<string | null>(null);
  // Band telefon: direktor sababini yozib saqlaydi
  const [dup, setDup] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const empty = !(it.value ?? "").trim();

  const open = () => { setVal(it.value ?? ""); setErr(null); setDup(false); setReason(""); setEdit(true); };
  const save = () => {
    if (!it.field) return;
    if (val.trim() === (it.value ?? "").trim()) { setEdit(false); return; }
    start(async () => {
      const r = await updateClientFieldAction(customerId, it.field!, val, dup ? reason : "");
      if (r?.error) { setErr(r.error); setDup(!!r.dup); return; }
      setEdit(false);
    });
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") setEdit(false);
    if (e.key === "Enter" && (it.type !== "textarea" || e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
  };

  if (edit) {
    const common = { value: val, autoFocus: true, disabled: pending, onKeyDown: keys, "aria-label": it.label, placeholder: it.placeholder };
    return (
      <div className="py-2 first:pt-0 last:pb-0">
        <dt className="mb-1 text-slate-500">{it.label}</dt>
        <dd className="flex items-start gap-1.5">
          {it.type === "select" ? (
            <Select {...common} onChange={(e) => setVal(e.target.value)} className="h-9 flex-1">
              {!it.required && <option value="">—</option>}
              {it.required && !val && <option value="">— tanlang —</option>}
              {it.options?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          ) : it.type === "textarea" ? (
            <Textarea {...common} onChange={(e) => setVal(e.target.value)} rows={3} className="flex-1" />
          ) : (
            <Input {...common} type={it.type ?? "text"} inputMode={it.type === "tel" ? "tel" : undefined} onChange={(e) => setVal(e.target.value)} className="h-9 flex-1" />
          )}
          <button type="button" onClick={() => save()} disabled={pending} aria-label="Saqlash"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"><Check size={16} /></button>
          <button type="button" onClick={() => setEdit(false)} disabled={pending} aria-label="Bekor qilish"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50"><X size={16} /></button>
        </dd>
        {err && (
          <p className="mt-1 text-[12px] text-red-600">
            {err}
          </p>
        )}
        {dup && <Input value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={keys} disabled={pending} maxLength={300} aria-label="Sababi" placeholder="Shu telefon bilan saqlash sababi" className="mt-1.5 h-9" />}
      </div>
    );
  }

  return (
    <div className={cn("group flex items-start justify-between gap-4 py-2 first:pt-0 last:pb-0", canEdit && "-mx-2 cursor-pointer rounded-lg px-2 hover:bg-slate-50")}
      onClick={canEdit ? (e) => { if (!(e.target as HTMLElement).closest("a")) open(); } : undefined}
      role={canEdit ? "button" : undefined} tabIndex={canEdit ? 0 : undefined}
      onKeyDown={canEdit ? (e) => { if (e.key === "Enter" && e.target === e.currentTarget) open(); } : undefined}>
      <dt className="shrink-0 text-slate-500">{it.label}</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-right font-medium text-slate-900 tabular [overflow-wrap:anywhere]">
        {canEdit && empty ? (
          <span className="inline-flex items-center gap-1 text-[13px] font-normal text-blue-600"><Plus size={13} /> Qo&apos;shish</span>
        ) : (
          <>
            <span className="min-w-0">{it.view ?? "—"}</span>
            {canEdit && <Pencil size={12} className="shrink-0 text-slate-300 group-hover:text-slate-500" />}
          </>
        )}
      </dd>
    </div>
  );
}
