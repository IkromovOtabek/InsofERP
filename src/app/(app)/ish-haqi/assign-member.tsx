"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { assignToGroupAction } from "./tabel-actions";

/**
 * Tabel «Biriktirilmagan» qatoridagi tanlov: xodimni komanda yoki brigadaga qo'shish — Otdel kadr → «Komanda va brigadalar»,
 * Ishlab chiqarish brigadasi va Oylik varaqlarida bir xil. Olib tashlash — guruh qatoridagi «×» (`remove-member.tsx`).
 */
export function AssignMemberSelect({ month, employeeId, fullName, targets, onError }: {
  month: string; employeeId: string; fullName: string; targets: { key: string; label: string }[];
  onError: (text: string) => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  if (!targets.length) return null;
  const pick = (group: string) => {
    if (!group) return;
    start(async () => {
      let r: { error?: string };
      try { r = await assignToGroupAction(month, employeeId, group); } catch { r = { error: "Bajarilmadi — internet yoki sessiyani tekshiring" }; }
      if (r.error) onError(r.error);
      else router.refresh();
    });
  };
  return (
    <span className="mt-0.5 flex items-center gap-1">
      <select value="" disabled={busy} onChange={(e) => pick(e.target.value)} aria-label={`${fullName} — guruhga biriktirish`}
        className="h-6 max-w-48 rounded border border-slate-300 bg-white px-1 text-[11px] text-slate-700 hover:border-brand-400 focus:border-brand-500 focus:outline-none">
        <option value="">Guruhga biriktirish…</option>
        {targets.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
      </select>
      {busy && <Loader2 size={12} className="animate-spin text-slate-400" />}
    </span>
  );
}
