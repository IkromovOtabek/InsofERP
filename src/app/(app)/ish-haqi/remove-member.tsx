"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, X } from "lucide-react";
import { removeFromGroupAction } from "./tabel-actions";

/**
 * Tabel qatoridagi «×» (ism katagining o'ng tepa burchagida): xodimni komanda / brigadadan butunlay chiqaradi —
 * Otdel kadr, Ishlab chiqarish brigadasi, Tabel va Oylik varaqlarida bir xil. Xodim «Biriktirilmagan» ga o'tadi.
 */
export function RemoveMemberButton({ month, employeeId, fullName, group, groupLabel, brigade, onError }: {
  month: string; employeeId: string; fullName: string; group: string; groupLabel: string; brigade?: boolean;
  onError: (text: string) => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const ask = () => {
    const q = `${fullName} «${groupLabel}» ${brigade ? "brigadasidan" : "komandasidan"} chiqarilsinmi?\n\nOtdel kadr, brigada, Tabel va Oylik varaqlarida ham olib tashlanadi; xodim «Biriktirilmagan» ga o'tadi.${brigade ? "\nShu oy brigada varag'iga yozilgan soatlari o'chadi." : ""} Davomati saqlanib qoladi.`;
    if (!confirm(q)) return;
    start(async () => {
      let r: { error?: string };
      try { r = await removeFromGroupAction(month, employeeId, group); } catch { r = { error: "Bajarilmadi — internet yoki sessiyani tekshiring" }; }
      if (r.error) onError(r.error);
      else router.refresh();
    });
  };
  return (
    <button type="button" onClick={ask} disabled={busy} title={`${groupLabel} dan chiqarish`} aria-label={`${fullName} — guruhdan chiqarish`}
      className="absolute top-0.5 right-0.5 rounded p-0.5 text-slate-300 opacity-60 hover:bg-red-50 hover:text-red-600 hover:opacity-100 focus:opacity-100 disabled:opacity-100 group-hover:opacity-100">
      {busy ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
    </button>
  );
}
