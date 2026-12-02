"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Phone, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { phone, usePhone } from "@/lib/pbx/phone";
import { dialSearchAction, type DialHit } from "@/app/(app)/crm/callcenter/actions";

const fmt = (p: string) => {
  const d = p.replace(/\D/g, "");
  return /^998\d{9}$/.test(d) ? formatPhone(`+${d}`) : /^\d{9}$/.test(d) ? formatPhone(`+998${d}`) : p;
};

/**
 * Raqam qidiruvi (Samsung telefonidagi kabi) — har sahifada pastki o'ng burchakda: raqamning istalgan qismi yoki ism
 * yozilsa, mijozlar va qo'ng'iroqlar jurnalidagi raqamlar chiqadi (blokdagisi belgilanadi) → kartani ochish yoki qo'ng'iroq.
 * Klaviaturada «/» — tez ochish.
 */
export function PhoneSearch() {
  const st = usePhone();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<DialHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) { e.preventDefault(); setOpen(true); }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 0); }, [open]);

  useEffect(() => {
    const v = q.trim();
    if (v.replace(/\D/g, "").length < 3 && v.length < 2) { setHits([]); setLoading(false); return; }
    let off = false;
    setLoading(true);
    const t = setTimeout(() => {
      dialSearchAction(v, 15).then((h) => { if (!off) setHits(h); }).catch(() => {}).finally(() => { if (!off) setLoading(false); });
    }, 200);
    return () => { off = true; clearTimeout(t); };
  }, [q]);

  const pbx = st.status !== "off";
  const call = async (h: DialHit) => {
    setErr(null);
    if (st.status === "ready") {
      const e = await phone.call(h.phone, h.name ?? undefined);
      if (e) setErr(e); else setOpen(false);
    } else window.location.href = `tel:${h.phone.replace(/[^\d+]/g, "")}`;
  };

  if (!mounted) return null;
  return createPortal(
    <div className={cn("fixed bottom-24 z-[45] flex flex-col items-end gap-2 lg:bottom-6 print:hidden", pbx ? "right-20" : "right-4")}>
      {open && (
        <div role="dialog" aria-label="Raqam qidirish" className="w-[min(22rem,calc(100vw-6rem))] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value.slice(0, 40))} inputMode="tel" placeholder="Raqam yoki ism"
                aria-label="Telefon raqami yoki mijoz nomi"
                className="h-11 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-[15px] font-medium tabular text-slate-900 outline-none focus:border-slate-400" />
            </div>
            <button type="button" aria-label="Yopish" onClick={() => setOpen(false)} className="rounded p-1 text-slate-400 hover:text-slate-700"><X size={18} /></button>
          </div>
          <div className="mt-2 max-h-[min(24rem,60vh)] overflow-y-auto">
            {hits.length === 0 ? (
              <p className="px-1 py-3 text-center text-[13px] text-slate-500">
                {loading ? "Qidirilmoqda…" : q.trim() ? "Topilmadi" : "Raqamning kamida 3 ta raqamini yoki ismni yozing"}
              </p>
            ) : (
              <ul className="divide-y divide-slate-100" aria-label="Topilgan raqamlar">
                {hits.map((h) => (
                  <li key={h.phone} className={cn("flex items-center gap-2 py-2", h.blocked && "bg-red-50/60")}>
                    {h.customerId ? (
                      <Link href={`/crm/mijozlar/${h.customerId}`} onClick={() => setOpen(false)} className="min-w-0 flex-1 px-1 hover:underline">
                        <Row h={h} />
                      </Link>
                    ) : <div className="min-w-0 flex-1 px-1"><Row h={h} /></div>}
                    <button type="button" onClick={() => void call(h)} aria-label={`Qo'ng'iroq: ${h.name ?? h.phone}`} title="Qo'ng'iroq qilish"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white hover:bg-emerald-600">
                      <Phone size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
        </div>
      )}
      <button type="button" onClick={() => setOpen((v) => !v)} aria-label={open ? "Qidiruvni yopish" : "Raqam qidirish"} title="Raqam qidirish ( / )"
        className={cn("flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition", open ? "bg-slate-700" : "bg-slate-900 hover:bg-slate-800")}>
        {open ? <X size={22} /> : <Search size={22} />}
      </button>
    </div>,
    document.body,
  );
}

function Row({ h }: { h: DialHit }) {
  return (
    <>
      <span className="block truncate text-[14px] font-medium text-slate-900">
        {h.name ?? "Saqlanmagan raqam"}
        {h.blocked && <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-700">blokda</span>}
      </span>
      <span className="block truncate text-[12px] tabular text-slate-500">{fmt(h.phone)}{h.last ? ` · oxirgi qo'ng'iroq ${h.last}` : ""}</span>
    </>
  );
}
