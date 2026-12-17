"use client";

import { useState, useTransition } from "react";
import { Pencil, Trash2, X } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { RowForm, type RowField } from "@/components/row-form";
import type { ActionState } from "@/lib/action";
import { isAccessDenied } from "@/lib/access-denied";

/**
 * Brigada kartasining pastki qismi: «Tahrirlash» (nomi, brigadir, telefon, izoh — `saveBrigade(id)`) va
 * faollashtirish / nofaol qilish (`toggleBrigade`), o'chirish (`deleteBrigade` — faqat tarixi yo'q brigada).
 * Server rad etsa (masalan ochiq topshiriq yoki tarix bor) — sababi shu yerda chiqadi.
 */
export function BrigadeCardActions({ save, toggle, remove, name, fields, active }: {
  save: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  toggle: () => Promise<ActionState>;
  remove: () => Promise<ActionState>;
  name: string;
  fields: RowField[];
  active: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  // Saqlangach forma yopiladi — karta yangi ma'lumot bilan qayta chiziladi
  const saveAndClose = async (prev: ActionState, fd: FormData): Promise<ActionState> => {
    const r = await save(prev, fd);
    if (r?.ok) setEditing(false);
    return r;
  };

  const onToggle = () => run(toggle);
  const onRemove = () => {
    if (!window.confirm(`«${name}» brigadasi butunlay o'chiriladi (a'zolari brigadasiz qoladi). Tarixi bo'lsa o'chirilmaydi. Davom etasizmi?`)) return;
    run(remove);
  };
  const run = (fn: () => Promise<ActionState>) => {
    setError(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (r?.error) setError(r.error);
      } catch (e) {
        setError(isAccessDenied(e) ? "Bu amal uchun ruxsatingiz yo'q — direktordan ruxsat so'rang" : "Amal bajarilmadi — sahifani yangilab qayta urining");
      }
    });
  };

  return (
    <div className="mt-auto pt-3">
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
        <Button type="button" variant="secondary" size="sm" onClick={() => setEditing((x) => !x)}>
          {editing ? <><X size={14} /> Yopish</> : <><Pencil size={14} /> Tahrirlash</>}
        </Button>
        <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={onToggle}>
          {pending ? "…" : active ? "Nofaol qilish" : "Faollashtirish"}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onRemove} className="text-red-600 hover:bg-red-50">
          <Trash2 size={14} /> O&apos;chirish
        </Button>
      </div>
      {error && <div className="mt-2"><FormError error={error} /></div>}
      {editing && <div className="mt-3"><RowForm action={saveAndClose} mode="edit" cols={2} fields={fields} /></div>}
    </div>
  );
}
