"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Phone, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { phone, usePhone } from "@/lib/pbx/phone";
import { dialSearchAction, type DialHit } from "../callcenter/actions";

const fmt = (p: string) => {
  const d = p.replace(/\D/g, "");
  return /^998\d{9}$/.test(d) ? formatPhone(`+${d}`) : /^\d{9}$/.test(d) ? formatPhone(`+998${d}`) : p;
};

/**
 * Jurnal qidiruvi (Samsung telefonidagi kabi): har raqam yoki harf kiritilganda — jurnal ro'yxatlari shu bo'yicha
 * filtrlanadi (URL `s`) va ostida butun bazadan mos raqamlar chiqadi (blokdagisi belgilanadi) → karta yoki qo'ng'iroq.
 */
export function JournalSearch({ value }: { value: string }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const st = usePhone();
  const [q, setQ] = useState(value);
  const [hits, setHits] = useState<DialHit[]>([]);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Ro'yxatni filtrlash (URL) va bazadan takliflar — har kiritishda, 250 ms kechikish bilan
  useEffect(() => {
    const v = q.trim();
    const t = setTimeout(() => {
      if (v !== (sp.get("s") ?? "")) {
        const p = new URLSearchParams(sp.toString());
        if (v) p.set("s", v); else p.delete("s");
        router.replace(`${path}${p.size ? `?${p}` : ""}`, { scroll: false });
      }
      if (v.replace(/\D/g, "").length >= 3 || v.length >= 2) dialSearchAction(v, 10).then(setHits).catch(() => {});
      else setHits([]);
    }, 250);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    const on = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", on);
    return () => document.removeEventListener("mousedown", on);
  }, []);

  const call = async (h: DialHit) => {
    setErr(null);
    if (st.status === "ready") { const e = await phone.call(h.phone, h.name ?? undefined); if (e) setErr(e); else setOpen(false); }
    else window.location.href = `tel:${h.phone.replace(/[^\d+]/g, "")}`;
  };

  return (
    <div ref={box} className="relative w-full sm:w-72">
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
      <input value={q} onChange={(e) => { setQ(e.target.value.slice(0, 40)); setOpen(true); }} onFocus={() => setOpen(true)}
        type="search" inputMode="search" placeholder="Raqam yoki ism bo'yicha qidirish" aria-label="Raqam yoki ism bo'yicha qidirish"
        className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-8 text-[14px] text-slate-900 outline-none focus:border-slate-400" />
      {q && (
        <button type="button" aria-label="Tozalash" onClick={() => { setQ(""); setHits([]); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700">
          <X size={15} />
        </button>
      )}
      {open && hits.length > 0 && (
        <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl" aria-label="Topilgan raqamlar">
          {hits.map((h) => (
            <li key={h.phone} className={cn("flex items-center gap-2 px-2", h.blocked && "bg-red-50/60")}>
              {h.customerId ? (
                <Link href={`/crm/mijozlar/${h.customerId}`} prefetch={false} onClick={() => setOpen(false)} className="min-w-0 flex-1 rounded px-1 py-1.5 hover:bg-slate-50"><Row h={h} /></Link>
              ) : <div className="min-w-0 flex-1 px-1 py-1.5"><Row h={h} /></div>}
              <button type="button" onClick={() => void call(h)} aria-label={`Qo'ng'iroq: ${h.name ?? h.phone}`} title="Qo'ng'iroq qilish"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white hover:bg-emerald-600">
                <Phone size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
    </div>
  );
}

function Row({ h }: { h: DialHit }) {
  return (
    <>
      <span className="block truncate text-[13px] font-medium text-slate-900">
        {h.name ?? "Saqlanmagan raqam"}
        {h.blocked && <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-700">blokda</span>}
      </span>
      <span className="block truncate text-[12px] tabular text-slate-500">{fmt(h.phone)}{h.last ? ` · oxirgi ${h.last}` : ""}</span>
    </>
  );
}
