import { cn } from "@/lib/utils";
import { glueText, isNumText } from "@/lib/num-text";

/**
 * Excel uslubidagi jadval — Sklad → «Приход», «Расход», «Остатки» (foydalanuvchi Excel jurnallari ko'rinishida).
 *
 * Oddiy `Table` dan farqi:
 *  · butun `thead` yopishadi (har katak emas) — ikki qatorli guruhlangan sarlavha (colSpan/rowSpan) to'g'ri turadi;
 *  · `border-separate` + har katakda chegara — aylantirilganda ham chiziqlar yo'qolmaydi;
 *  · sarlavha ranglari SHAFFOF EMAS: tungi rejimda rang tintlari shaffof (globals.css), yopishqoq sarlavha
 *    ostidan qatorlar ko'rinmasin — rang karta foniga (`--color-white`) aralashtiriladi;
 *  · shrift Inter: ruscha yozuv va raqamlar bir xil shriftda (asosiy Jakarta kirillni ko'tarmaydi);
 *  · sarlavha katta harfga o'tkazilmaydi (Excel'dagidek «Наименование»).
 */

export type SheetTone = "plain" | "head" | "green" | "red" | "gray" | "yellow" | "blue";

/** Shaffof bo'lmagan tus: rang karta foniga aralashtiriladi (yorug'da — och, tunda — to'q). */
const mix = (hex: string, pct: number) => `color-mix(in srgb, ${hex} ${pct}%, var(--color-white))`;

const HEAD_BG: Record<SheetTone, string> = {
  // 2026-12: sarlavhalar yengil — to'yingan rang «1C» ko'rinishini berardi; guruh ma'nosi och tusda qoladi
  plain: "var(--color-slate-50)",
  head: "var(--color-slate-50)",
  green: mix("#16a34a", 12),
  red: mix("#dc2626", 11),
  gray: mix("#64748b", 10),
  yellow: mix("#eab308", 14),
  blue: mix("#3b82f6", 11),
};

/**
 * Tana kataklari uchun yengil ustun tusi (guruh ustunlari ko'zda ajralib tursin). Rangning o'zi globals.css da
 * (`.ui-std[data-t=…]`): har katakka uzun `style="background: color-mix(...)"` yozilmasin — 500 qatorli jadvalda bu ~0.4 MB edi.
 */
const TONED = new Set<SheetTone>(["green", "red", "gray", "yellow", "blue"]);

export function Sheet({ children, className, maxHeight = "72vh", lang = "ru" }: { children: React.ReactNode; className?: string; maxHeight?: string | number; lang?: string }) {
  return (
    <div lang={lang} className={cn("relative max-w-full overflow-auto overscroll-contain rounded-(--radius-card) border border-slate-200/70 bg-white", className)} style={{ maxHeight }}>
      <table className="w-full border-separate border-spacing-0 font-(family-name:--font-inter) text-[13px] tabular text-slate-800">{children}</table>
    </div>
  );
}

export function SheetHead({ children }: { children: React.ReactNode }) {
  return <thead className="sticky top-0 z-10">{children}</thead>;
}

export function SheetTh({ children, tone = "head", colSpan, rowSpan, right, className, title }: {
  children?: React.ReactNode; tone?: SheetTone; colSpan?: number; rowSpan?: number; right?: boolean; className?: string; title?: string;
}) {
  return (
    <th scope="col" colSpan={colSpan} rowSpan={rowSpan} title={title}
      style={{ background: HEAD_BG[tone] }}
      className={cn("border-r border-b border-slate-200 px-2.5 py-2.5 text-center align-middle text-[12.5px] font-semibold leading-tight whitespace-nowrap text-slate-600 last:border-r-0", right && "text-right", className)}>
      {children}
    </th>
  );
}

export function SheetTd({ children, right, center, tone, strong, muted, className, colSpan }: {
  children?: React.ReactNode; right?: boolean; center?: boolean; tone?: SheetTone; strong?: boolean; muted?: boolean; className?: string; colSpan?: number;
}) {
  // Fon — `data-t` (globals.css), `colSpan` — faqat berilganda: har katakka `style`/`$undefined` yozilmasin
  return (
    // `data-nav-cell` + tabIndex -1: katak bosilsa tanlanadi, ↑↓←→ bilan qo'shni katakka o'tiladi (`components/keyboard-nav.tsx`)
    <td {...(colSpan ? { colSpan } : null)} {...(tone && TONED.has(tone) ? { "data-t": tone } : null)} data-nav-cell="" tabIndex={-1}
      className={cn("ui-std", right && "text-right whitespace-nowrap", !right && isNumText(children) && "whitespace-nowrap", center && "text-center", strong && "font-semibold text-slate-900", muted && "text-slate-400", className)}>
      {right ? children : glueText(children)}
    </td>
  );
}

export function SheetTr({ children, className }: { children: React.ReactNode; className?: string }) {
  return <tr className={cn("ui-str", className)}>{children}</tr>;
}

/** Pastki «Итого» qatori — qalin, kulrang fon. `sticky` — jadval qobig'ining pastiga yopishadi (uzun ro'yxatda jami doim ko'rinadi). */
export function SheetFoot({ children, sticky }: { children: React.ReactNode; sticky?: boolean }) {
  return <tfoot className={cn("[&_td]:bg-slate-50 [&_td]:font-semibold [&_td]:text-slate-900", sticky && "sticky bottom-0 z-10 [&_td]:border-t-2 [&_td]:border-t-slate-300")}>{children}</tfoot>;
}
