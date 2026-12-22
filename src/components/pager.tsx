import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { fmtNum } from "@/lib/format";

/** Uzun jurnallar bir sahifada shuncha qatordan chiziladi: minglab qator brauzerni qotirib qo'yardi. */
export const PAGE_SIZE = 100;

/** `?sahifa=` → joriy sahifa va kesim. `last` — sukut oxirgi sahifa (eskidan yangiga tartiblangan jurnalda yangi qatorlar). */
export function pageOf(raw: string | undefined, total: number, last = false, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(total / size));
  const n = Math.trunc(Number(raw));
  const page = Math.min(pages, n >= 1 ? n : last ? pages : 1);
  // `last` — kesim oxiridan hisoblanadi: ochilganda chiqadigan oxirgi sahifa to'liq, chala sahifa — birinchisi
  if (last) { const to = total - (pages - page) * size; return { page, pages, from: Math.max(0, to - size), to }; }
  return { page, pages, from: (page - 1) * size, to: Math.min(total, page * size) };
}

/** Sahifalagich — bitta sahifaga sig'sa ko'rinmaydi. Jami va Excel har doim barcha qatorlar bo'yicha. */
export function Pager({ p, total, href }: { p: ReturnType<typeof pageOf>; total: number; href: (page: number) => string }) {
  if (p.pages <= 1) return null;
  const cls = "inline-flex h-9 items-center gap-1 rounded-lg border px-3 font-medium";
  const step = (to: number, label: React.ReactNode) =>
    to >= 1 && to <= p.pages
      ? <Link href={href(to)} prefetch={false} scroll={false} className={`${cls} border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}>{label}</Link>
      : <span aria-disabled className={`${cls} border-slate-100 text-slate-400`}>{label}</span>;
  return (
    <nav aria-label="Sahifalar" className="my-3 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500 print:hidden">
      <span className="tabular">{`${fmtNum(p.from + 1)}–${fmtNum(p.to)} / ${fmtNum(total)} qator`}</span>
      <span className="flex items-center gap-2">
        {step(p.page - 1, <><ChevronLeft size={15} /> Oldingi</>)}
        <span className="tabular">{`${p.page} / ${p.pages}`}</span>
        {step(p.page + 1, <>Keyingi <ChevronRight size={15} /></>)}
      </span>
    </nav>
  );
}
