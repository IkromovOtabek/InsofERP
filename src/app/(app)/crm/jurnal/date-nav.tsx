"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { addDaysIso, todayIso } from "@/lib/crm/dates";

/** Jurnal kuni: ‹ sana › — boshqa kunni tanlash (bugundan keyingi kunlar yo'q) */
export function DateNav({ day }: { day: string }) {
  const router = useRouter();
  const sp = useSearchParams();
  const today = todayIso();
  const go = (d: string) => {
    const p = new URLSearchParams(sp.toString());
    if (!d || d >= today) p.delete("kun"); else p.set("kun", d);
    router.push(`/crm/jurnal${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const btn = "flex h-10 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40";
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" className={btn} onClick={() => go(addDaysIso(day, -1))} aria-label="Oldingi kun"><ChevronLeft size={16} /></button>
      <input type="date" value={day} max={today} onChange={(e) => go(e.target.value)} aria-label="Kun"
        className="h-10 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-800 outline-none focus:border-slate-400" />
      <button type="button" className={btn} onClick={() => go(addDaysIso(day, 1))} disabled={day >= today} aria-label="Keyingi kun"><ChevronRight size={16} /></button>
    </div>
  );
}
