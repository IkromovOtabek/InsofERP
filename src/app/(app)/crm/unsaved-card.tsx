"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { PhoneIncoming, PhoneMissed, PhoneOutgoing, Save, UserPlus } from "lucide-react";
import { formatPhone } from "@/lib/phone";
import { saveUnsavedAction } from "./mijozlar/[id]/actions";

type Row = { phone: string; customerId: string | null; calls: number; last: string; lastDir: string };

/** Bugun: «Saqlanmagan raqamlar» — qo'ng'iroq bo'lgan, lekin mijoz sifatida saqlanmagan raqamlar; nomini yozib bir bosishda saqlash */
export function UnsavedCard({ rows, total, canSave }: { rows: Row[]; total: number; canSave: boolean }) {
  const [done, setDone] = useState<string[]>([]);
  const [open, setOpen] = useState(rows.length <= 3);
  const left = rows.filter((r) => !done.includes(r.phone));
  if (!left.length) return null;
  return (
    <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 p-3">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 text-left">
        <UserPlus size={18} className="text-amber-700" />
        <span className="flex-1 text-sm font-semibold text-amber-900">Saqlanmagan raqamlar · {total - done.length} — saqlab qo&apos;ying</span>
        <span className="text-[12px] font-medium text-amber-800">{open ? "Yopish" : "Ko'rish"}</span>
      </button>
      {open && (
        <ul className="mt-2 grid gap-1.5">
          {left.map((r) => <UnsavedRow key={r.phone} r={r} canSave={canSave} onSaved={() => setDone((d) => [...d, r.phone])} />)}
        </ul>
      )}
    </section>
  );
}

function UnsavedRow({ r, canSave, onSaved }: { r: Row; canSave: boolean; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const Icon = r.lastDir === "MISSED" ? PhoneMissed : r.lastDir === "OUT" ? PhoneOutgoing : PhoneIncoming;
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2 shadow-sm">
      <Icon size={15} className={r.lastDir === "MISSED" ? "text-red-500" : "text-slate-500"} />
      <span className="min-w-0">
        {r.customerId ? <Link href={`/crm/mijozlar/${r.customerId}`} prefetch={false} className="text-sm font-medium tabular text-slate-900 hover:underline">{formatPhone(r.phone)}</Link>
          : <span className="text-sm font-medium tabular text-slate-900">{formatPhone(r.phone)}</span>}
        <span className="block text-[12px] text-slate-500">{r.calls} ta qo&apos;ng&apos;iroq · oxirgi {r.last}</span>
      </span>
      {canSave && (
        <form className="ml-auto flex min-w-0 flex-1 items-center gap-1.5 sm:max-w-sm"
          onSubmit={(e) => { e.preventDefault(); start(async () => { const x = await saveUnsavedAction({ phone: r.phone, customerId: r.customerId, name }); if (x?.error) setErr(x.error); else onSaved(); }); }}>
          <input value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} placeholder="Ism yoki firma" aria-label={`${formatPhone(r.phone)} — nomi`}
            className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 text-sm outline-none focus:border-slate-400" />
          <button type="submit" disabled={pending || name.trim().length < 2} className="inline-flex h-9 items-center gap-1 rounded-lg bg-slate-900 px-3 text-[13px] font-medium text-white disabled:opacity-40">
            <Save size={14} /> Saqlash
          </button>
        </form>
      )}
      {err && <span className="w-full text-xs text-red-600">{err}</span>}
    </li>
  );
}
