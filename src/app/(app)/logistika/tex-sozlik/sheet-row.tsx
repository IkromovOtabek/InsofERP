"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import type { TechRow } from "@/lib/tech-sheet";
import { setTechStateAction } from "./actions";
import { PlateNo } from "@/components/ui/plate";

/** «10 468 HCA Mikser» — boshidagi raqam belgi ko'rinishida; o'z ro'yxatidagi texnika nomi o'zgarmaydi. */
function Name({ r }: { r: TechRow }) {
  const m = r.src === "vehicle" ? /^(\d{2} (?:\d{3} [A-Z]{3}|[A-Z] \d{3} [A-Z]{2})) (.*)$/.exec(r.name) : null;
  return m ? <><PlateNo plate={m[1]} /> {m[2]}</> : r.name;
}

/** Excel'dagi nosoz qator rangi. */
const BROKEN_BG = "#FF6600";
const cell = "border border-black px-1.5 py-[3px]";

/** Varaq qatori: holat ro'yxatdan tanlanadi — «Soz» darhol saqlanadi, «Nosoz» sabab bilan. Qog'ozda faqat matn chiqadi. */
export function SheetRow({ r, canEdit }: { r: TechRow; canEdit: boolean }) {
  const [state, action, pending] = useActionState(setTechStateAction, undefined);
  const [edit, setEdit] = useState(false);
  useEffect(() => { if (state?.ok) setEdit(false); }, [state]);
  const formId = `tex-${r.id}`;
  const label = r.broken ? "nosoz" : "soz";
  const href = r.src === "vehicle" ? `/logistika/transport/${r.id}` : canEdit ? `/logistika/tex-sozlik?tahrir=${r.id}#texnika` : null;

  return (
    <tr data-broken={r.broken || undefined} style={r.broken ? { backgroundColor: BROKEN_BG } : undefined}>
      <td className={`${cell} text-center`}>{r.no}</td>
      <td className={`${cell} text-center`}>{r.kindNo}</td>
      <td className={`${cell} whitespace-nowrap`}>{href ? <Link href={href} prefetch={false} className="hover:underline"><Name r={r} /></Link> : <Name r={r} />}</td>
      <td className={cell}>{r.driver}</td>
      <td className={`${cell} text-center`}>
        {canEdit ? (
          <>
            <form id={formId} action={action} className="print:hidden">
              <input type="hidden" name="src" value={r.src} />
              <input type="hidden" name="id" value={r.id} />
              <select name="state" aria-label={`${r.name} — tex holati`} value={edit ? "nosoz" : label} disabled={pending}
                onChange={(e) => {
                  if (e.target.value === "nosoz") return setEdit(true);
                  setEdit(false);
                  if (!r.broken) return;
                  const fd = new FormData();
                  fd.set("src", r.src); fd.set("id", r.id); fd.set("state", "soz");
                  startTransition(() => action(fd));
                }}
                className="w-full cursor-pointer bg-transparent text-center text-black">
                <option value="soz">soz</option>
                <option value="nosoz">nosoz</option>
              </select>
            </form>
            <span className="hidden print:inline">{label}</span>
          </>
        ) : label}
      </td>
      <td className={cell}>
        {edit ? (
          <span className="flex flex-wrap items-center gap-1.5 print:hidden">
            <input form={formId} name="reason" defaultValue={r.reason} autoFocus required maxLength={200} placeholder="Sababi (motor, tormoz…)" aria-label="Nosozlik sababi"
              onKeyDown={(e) => { if (e.key === "Escape") setEdit(false); }}
              className="min-w-0 flex-1 rounded border border-black/40 bg-white px-1.5 py-0.5 text-black" />
            <button form={formId} disabled={pending} className="rounded bg-slate-900 px-2 py-0.5 text-white">{pending ? "…" : "Saqlash"}</button>
            <button type="button" onClick={() => setEdit(false)} className="underline">Bekor</button>
          </span>
        ) : r.broken && canEdit ? (
          <button type="button" onClick={() => setEdit(true)} title="Sababni tahrirlash" className="flex w-full items-center justify-between gap-2 text-left">
            <span>{r.reason}</span><Pencil size={12} className="shrink-0 print:hidden" />
          </button>
        ) : r.reason}
        {state?.error && <span role="alert" className="block text-[11px] font-semibold text-red-700 print:hidden">{state.error}</span>}
      </td>
    </tr>
  );
}
