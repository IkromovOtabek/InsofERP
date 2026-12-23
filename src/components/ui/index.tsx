import Link from "next/link";
import { isValidElement } from "react";
import type { LucideIcon } from "lucide-react";
import { Inbox, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { NumberInput } from "@/components/money-input";

import { EmptySlot } from "./empty-slot";

export { PasswordInput } from "./password-input";
export { BackLink, NavHistoryTracker } from "./back-link";
import { BackLink } from "./back-link";
export { Sheet, SheetHead, SheetTh, SheetTd, SheetTr, SheetFoot, type SheetTone } from "./sheet";
export { ColumnFilter, type FilterOption, type SortDir } from "./column-filter";
export { InfoButton } from "./info-button";
import { InfoButton } from "./info-button";
import { glueNums, glueText, isNumText } from "@/lib/num-text";
import { PageExcelButton } from "@/components/excel-export";

/* ═══════════════════════ Layout ═══════════════════════ */

/** `back` berilmagan sahifalar uchun: bosh sahifaga qaytish. */
const HOME_BACK = { href: "/dashboard", label: "Bosh sahifa" };

export function PageHeader({ title, subtitle, eyebrow, action, back = HOME_BACK, info }: {
  title: React.ReactNode; subtitle?: React.ReactNode; eyebrow?: string; action?: React.ReactNode;
  /** Sahifa haqida tushuntirish — sarlavha yonida «i» tugma, bosilganda oynada (sahifada doim turmaydi) */
  info?: React.ReactNode;
  /** Ota sahifa havolasi (standart — bosh sahifa); `false` — tugmasiz (bosh sahifaning o'zi) */
  back?: { href: string; label?: string } | false;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4 animate-fade-up">
      <div className="min-w-0">
        {back && <BackLink href={back.href} label={back.label} className="mb-3" />}
        {eyebrow && <div className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-brand-700">{eyebrow}</div>}
        <h1 data-tour="page-title" className="flex flex-wrap items-center gap-2 font-display text-[24px] font-semibold tracking-[-0.03em] text-slate-900 [overflow-wrap:anywhere] sm:text-[30px]">{title}{info && <InfoButton title={typeof title === "string" ? title : "Sahifa haqida"} size="md">{info}</InfoButton>}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {/* `data-tour` — instruksiya (onboarding) shu belgilarga strelka qo'yadi. «Excel» — sahifada jadval bo'lsa o'zi chiqadi */}
      <div data-tour={action ? "page-action" : undefined} className="flex flex-wrap items-center gap-2 empty:hidden">{action}<PageExcelButton /></div>
    </div>
  );
}

export function Card({ children, className, padded = true }: { children: React.ReactNode; className?: string; padded?: boolean }) {
  return <div className={cn("rounded-(--radius-card) border border-slate-200/60 bg-white shadow-(--shadow-card)", padded && "p-5", className)}>{children}</div>;
}

/** `description` — qisqa ma'lumot (davr, soni); tushuntirish matni — `info` («i» tugma, bosilganda oynada). */
export function CardHeader({ title, description, action, icon: Icon, help, info }: { title: string; description?: React.ReactNode; action?: React.ReactNode; icon?: LucideIcon; help?: React.ReactNode; info?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      {/* basis-64: sarlavha uchun mo'ljallangan en. Amal tugmalari shu enga sig'masa
          butun blok keyingi qatorga tushadi — tor ekranda ikkisi bir-birini siqmaydi. */}
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
        {Icon && <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-brand-400 dark:bg-slate-100"><Icon size={17} /></div>}
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold leading-snug tracking-tight text-slate-900">{title}{help && <span className="ml-1 inline-flex align-middle">{help}</span>}{info && <span className="ml-1 inline-flex align-middle"><InfoButton title={title}>{info}</InfoButton></span>}</h2>
          {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

export function Section({ title, action, children, className, id, info }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string; id?: string; info?: React.ReactNode }) {
  return (
    <section id={id} className={cn("mt-8 scroll-mt-20", className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="min-w-0 text-lg font-semibold tracking-tight text-slate-900">{title}{info && <span className="ml-1 inline-flex align-middle"><InfoButton title={title}>{info}</InfoButton></span>}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ═══════════════════════ Stat ═══════════════════════ */

const tones = {
  default: { icon: "bg-slate-100 text-slate-600", value: "text-slate-900" },
  brand: { icon: "bg-brand-100 text-brand-700", value: "text-slate-900" },
  success: { icon: "bg-emerald-50 text-emerald-700", value: "text-emerald-700" },
  warning: { icon: "bg-amber-50 text-amber-700", value: "text-amber-700" },
  danger: { icon: "bg-red-50 text-red-700", value: "text-red-600" },
  info: { icon: "bg-blue-50 text-blue-700", value: "text-slate-900" },
};
export type Tone = keyof typeof tones;

/** Karta qiymati uzunligi (matn/son bo'lsa) — uzun qiymat kichikroq shriftda, kesilmasdan bir qatorga sig'sin. */
export const valueLength = (v: React.ReactNode) => (typeof v === "string" || typeof v === "number" ? String(v).length : null);
/** Qiymatning ko'rinadigan matni (JSX ichidagi sonlar ham) — shrift o'lchamini hisoblash uchun. */
function nodeText(v: React.ReactNode): string {
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(nodeText).join("");
  if (isValidElement<{ children?: React.ReactNode }>(v)) return nodeText(v.props.children);
  return "";
}
/**
 * StatCard soni karta eniga moslashadi (container query): qisqa son — katta, uzun summa — karta eniga sig'adigan eng katta o'lcham.
 * Inter Tight belgisi o'rtacha ~0.6em (zaxira bilan); 18–40px oralig'ida. Ilgari belgi soniga qarab qat'iy kichraytirilardi — keng kartada son mayda qolardi.
 */
const statValueStyle = (value: React.ReactNode) => ({ "--n": Math.max(nodeText(value).length, 5) }) as React.CSSProperties;

/** `tag` — o'ng burchakdagi qisqa yorliq: summa nimaning summasi (masalan «xarajatsiz», «tushum − chiqim»). */
/** `compact` — ixcham karta (kam ichki bo'shliq, kichik ikonka); son shrifti o'zgarmaydi. */
export function StatCard({ label, value, hint, icon: Icon, tone = "default", href, tag, compact: compactProp, small }: {
  label: string; value: React.ReactNode; hint?: React.ReactNode; icon?: LucideIcon; tone?: Tone; href?: string; tag?: string; compact?: boolean;
  /** Ixcham, past karta (4 ustunli qatorlar uchun): qiymat ≤ 26px, izoh bitta qatorda */
  small?: boolean;
}) {
  const compact = compactProp || small;
  const t = tones[tone];
  // h-full — bir qatordagi kartalar bir xil balandlikda (grid qatori bo'yicha cho'ziladi)
  const body = (
    <div style={statValueStyle(value)} className={cn("@container flex h-full min-w-0 flex-col rounded-(--radius-card) border bg-white shadow-(--shadow-card) transition", compact ? "px-3.5 py-2.5" : "px-4 py-3.5", tone === "danger" ? "border-red-200" : "border-slate-200/60", href && "hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-(--shadow-pop) active:scale-[.99]")}>
      {/* Ikonka yorliq qatorida — qiymat kartaning to'liq enini oladi va bo'linmaydi */}
      <div className="flex items-start justify-between gap-2">
        <div title={small ? label : undefined} className={cn("min-w-0 text-[13px] font-medium leading-snug text-slate-500", small && "truncate")}>{label}</div>
        {(tag || Icon) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {tag && <span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium leading-4 text-slate-600">{tag}</span>}
            {Icon && <div className={cn("flex shrink-0 items-center justify-center", compact ? "h-7 w-7 rounded-lg" : "h-8 w-8 rounded-xl", t.icon)}><Icon size={compact ? 14 : 16} /></div>}
          </div>
        )}
      </div>
      <div className={cn("mt-1 break-words font-display leading-[1.1] font-semibold tracking-[-0.03em]", small ? "[font-size:clamp(16px,calc(100cqw/(var(--n)*0.62)),26px)]" : "[font-size:clamp(18px,calc(100cqw/(var(--n)*0.62)),40px)]", t.value)}>{value}</div>
      {hint && <div title={small && typeof hint === "string" ? hint : undefined} className={cn("text-xs leading-snug text-slate-500", compact ? "mt-0.5" : "mt-1.5", small && "truncate")}>{typeof hint === "string" ? glueNums(hint) : hint}</div>}
    </div>
  );
  // drill-link — son bosilib ochilgan sahifada (menyu sahifasi bo'lsa ham) «Ortga» chiqadi
  return href ? <Link href={href} className="drill-link block h-full rounded-(--radius-card)">{body}</Link> : body;
}

/* ═══════════════════════ Buttons ═══════════════════════ */

const btnBase = "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-semibold transition-[color,background-color,border-color,transform] active:scale-[.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:pointer-events-none disabled:opacity-50";
/* `pointer-coarse:` — sensorli ekran (telefon/planshet): barmoq, ko'pincha qo'lqop bilan bosiladi,
   shuning uchun har qanday tugma kamida 44px (Apple/WCAG 2.5.5 tavsiyasi). Kompyuterda ixcham qoladi. */
const btnSize = { sm: "h-8 px-3.5 text-[13px] pointer-coarse:h-11 pointer-coarse:px-4", md: "h-10 px-[18px] text-sm pointer-coarse:h-11", lg: "h-12 px-6 text-[15px] pointer-coarse:h-12" };
const btnVariant = {
  // Asosiy amal — brend amber, yumshoq «nur» soyasi bilan (sahifada bitta bo'lishi kerak)
  primary: "bg-brand-500 text-slate-950 shadow-[0_8px_20px_-10px_rgb(255_163_0/0.9)] hover:bg-brand-400 active:bg-brand-500",
  secondary: "bg-slate-900/[0.06] text-slate-900 hover:bg-slate-900/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.12]",
  ghost: "text-slate-700 hover:bg-slate-100 hover:text-slate-900",
  danger: "bg-red-600 text-white shadow-sm hover:bg-red-700",
  success: "bg-emerald-600 text-white shadow-sm hover:bg-emerald-700",
  brand: "bg-slate-900 text-white shadow-sm hover:bg-slate-800",
};
type Variant = keyof typeof btnVariant;
type Size = keyof typeof btnSize;

export function Button({ variant = "primary", size = "md", className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button className={cn(btnBase, btnSize[size], btnVariant[variant], className)} {...p} />;
}

export function LinkButton({ href, variant = "primary", size = "md", className, children }: { href: string; variant?: Variant; size?: Size; className?: string; children: React.ReactNode }) {
  return <Link href={href} className={cn(btnBase, btnSize[size], btnVariant[variant], className)}>{children}</Link>;
}

export function IconButton({ icon: Icon, label, className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }) {
  return <button aria-label={label} title={label} className={cn("inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 pointer-coarse:h-11 pointer-coarse:w-11", className)} {...p}><Icon size={16} /></button>;
}

/* ═══════════════════════ Form ═══════════════════════ */

export function Field({ label, children, hint, error, className, help }: { label: string; children: React.ReactNode; hint?: string; error?: string; className?: string; help?: React.ReactNode }) {
  const body = (
    <label className={cn("block", !help && className)}>
      <span className={cn("mb-1.5 block text-[13px] font-medium text-slate-700", help && "pr-9")}>{label}</span>
      {children}
      {error ? <span role="alert" className="mt-1 block text-xs font-medium text-red-600">{error}</span> : hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
  if (!help) return body;
  // Yordam tugmasi <label> dan TASHQARIDA: label ichidagi birinchi tugma label'ning "boshqariladigan" elementi bo'lib qoladi
  return <div className={cn("relative", className)}>{body}<span className="absolute -top-0.5 right-0">{help}</span></div>;
}

/* Fokus — amber chegara + yumshoq halqa: qaysi maydonga yozilayotgani uzoqdan ham ko'rinadi
   (eski kulrang halqa deyarli sezilmasdi). Sensorli ekranda 44px balandlik va 16px matn —
   iOS fokusda sahifani kattalashtirib yubormaydi. Xato holati: `aria-invalid`. */
export const inputCls = "h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 shadow-xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-brand-500 focus:outline-none focus:ring-3 focus:ring-brand-500/25 aria-invalid:border-red-500 aria-invalid:focus:ring-red-500/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 read-only:bg-slate-50 pointer-coarse:h-11 pointer-coarse:text-base";

export function Input({ className, ...p }: React.InputHTMLAttributes<HTMLInputElement>) {
  // Raqam maydoni — vergul/nuqta kasr, bo'shliqli summa «1 000 000.50» (brauzerning type="number" i bularni olmaydi)
  if (p.type === "number") return <NumberInput className={className} {...p} />;
  return <input className={cn(inputCls, className)} {...p} />;
}
export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  // Strelka `.select-caret` (globals.css) orqali — data-URI dagi bo'shliqlar Tailwind klassini buzadi
  // `read-only:` CSS'da <select> ga doim tegadi — inputCls dagi kulrang fonni qaytarib olamiz
  return <select className={cn(inputCls, "select-caret appearance-none pr-9 read-only:bg-white", className)} {...p} />;
}
export function Textarea({ className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(inputCls, "h-auto min-h-20 py-2 pointer-coarse:h-auto", className)} {...p} />;
}
export function Checkbox({ label, className, ...p }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className={cn("inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700 pointer-coarse:min-h-11", className)}>
      <input type="checkbox" className="h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900 pointer-coarse:h-5 pointer-coarse:w-5" {...p} /> {label}
    </label>
  );
}

export function FormError({ error }: { error?: string }) {
  if (!error) return null;
  return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</div>;
}
export function FormSuccess({ text }: { text?: string }) {
  if (!text) return null;
  return <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-700">{text}</div>;
}
/** Amal bajarildi, lekin e'tibor kerak (o'tkazib yuborilgan qatorlar va h.k.) — xato emas, sariq */
export function FormWarning({ text }: { text?: string }) {
  if (!text) return null;
  return <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">{text}</div>;
}

/** Forma ostidagi tugmalar qatori */
export function FormActions({ children }: { children: React.ReactNode }) {
  return <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">{children}</div>;
}

/* ═══════════════════════ Badge ═══════════════════════ */

const badgeColors = {
  slate: "bg-slate-100 text-slate-700 ring-slate-200",
  blue: "bg-blue-50 text-blue-700 ring-blue-200",
  amber: "bg-amber-50 text-amber-700 ring-amber-200",
  red: "bg-red-50 text-red-700 ring-red-200",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  violet: "bg-violet-50 text-violet-700 ring-violet-200",
};
const dotColors = { slate: "bg-slate-400", blue: "bg-blue-500", amber: "bg-amber-500", red: "bg-red-500", green: "bg-emerald-500", violet: "bg-violet-500" };
export type BadgeColor = keyof typeof badgeColors;

export function Badge({ color = "slate", children, dot = true }: { color?: BadgeColor; children: React.ReactNode; dot?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium tabular ring-1 ring-inset", badgeColors[color])}>
      {dot && <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dotColors[color])} />}
      {children}
    </span>
  );
}

/* ═══════════════════════ Tabs (URL-based) ═══════════════════════ */

/** `scroll={false}` — bosilganda sahifa tepaga sakramaydi (sahifa o'rtasidagi filtrlar uchun, masalan zayavkalar doskasi). */
export function Tabs({ items, current, className, scroll }: { items: { key: string; label: React.ReactNode; href: string; count?: number; icon?: LucideIcon }[]; current: string; className?: string; scroll?: boolean }) {
  return (
    <nav className={cn("mb-4 flex w-fit max-w-full gap-1 overflow-x-auto overscroll-x-contain rounded-full bg-white p-1 shadow-(--shadow-card)", className)}>
      {items.map((t) => {
        const active = t.key === current;
        return (
          <Link key={t.key} href={t.href} scroll={scroll} aria-current={active ? "page" : undefined} className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition pointer-coarse:py-2.5", active ? "bg-slate-900 text-white shadow-sm" : "text-slate-500 hover:bg-slate-100 hover:text-slate-900")}>
            {t.icon && <t.icon size={14} />}
            {t.label}
            {t.count !== undefined && <span className={cn("rounded-full px-1.5 text-[11px] tabular", active ? "bg-white/20" : "bg-slate-100 text-slate-500")}>{t.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/* ═══════════════════════ Status steps ═══════════════════════ */

export function StatusSteps({ steps, current, failed }: { steps: { key: string; label: string }[]; current: string; failed?: boolean }) {
  const idx = steps.findIndex((s) => s.key === current);
  return (
    <ol className="flex flex-wrap items-center gap-y-2">
      {steps.map((s, i) => {
        const done = i < idx, active = i === idx;
        return (
          <li key={s.key} className="flex items-center">
            <div className="flex items-center gap-2">
              <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold ring-2 ring-white",
                failed && active ? "bg-red-600 text-white" : done ? "bg-emerald-600 text-white" : active ? "bg-slate-900 text-white" : "bg-slate-200 text-slate-500")}>
                {done ? <Check size={12} strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn("text-[13px]", active ? "font-semibold text-slate-900" : done ? "text-slate-700" : "text-slate-400")}>{s.label}</span>
            </div>
            {i < steps.length - 1 && <span className={cn("mx-3 h-px w-6 sm:w-10", i < idx ? "bg-emerald-500" : "bg-slate-200")} />}
          </li>
        );
      })}
    </ol>
  );
}

/* ═══════════════════════ Table ═══════════════════════ */

/**
 * Jadval qobig'i. Ichida doim `overflow-x-auto`: telefonda keng jadval faqat o'z ichida
 * yon tomonga aylanadi, sahifa joyida qoladi.
 * `maxHeight` (ixtiyoriy, masalan "70vh") — jadval o'z ichida tik ham aylanadi va
 * sarlavha (`Th`) tepada yopishib turadi: uzun ro'yxatda ustun nomlari ko'zdan yo'qolmaydi.
 */
export function Table({ children, className, maxHeight }: { children: React.ReactNode; className?: string; maxHeight?: string | number }) {
  return (
    <div className={cn("relative max-w-full overflow-x-auto overscroll-x-contain rounded-(--radius-card) border border-slate-200/60 bg-white shadow-(--shadow-card)", maxHeight != null && "overflow-y-auto", className)}
      style={maxHeight != null ? { maxHeight } : undefined}>
      <table className="w-full text-sm tabular">{children}</table>
    </div>
  );
}
export function Th({ children, right, className }: { children?: React.ReactNode; right?: boolean; className?: string }) {
  return <th scope="col" className={cn("sticky top-0 z-[1] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-4 py-3 text-left text-[12.5px] font-semibold text-slate-500", right && "text-right", className)}>{children}</th>;
}
export function Td({ children, right, className, colSpan }: { children?: React.ReactNode; right?: boolean; className?: string; colSpan?: number }) {
  // Asosiy uslub — `ui-td` (globals.css): har katakda uzun sinflar qatori takrorlanmasin.
  // `colSpan` faqat berilganda — aks holda RSC har katakka `"colSpan":"$undefined"` yozadi
  return <td {...(colSpan ? { colSpan } : null)} className={cn("ui-td", right ? "whitespace-nowrap text-right tabular" : isNumText(children) && "whitespace-nowrap", className)}>{right ? children : glueText(children)}</td>;
}
export function Tr({ children, className, ...p }: React.HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={cn("ui-tr", className)} {...p}>{children}</tr>;
}
/**
 * Bo'sh holat. Jadval ichida (`<tbody>`) — `<tr><td colSpan>` qatori, oddiy blok ichida
 * (`<div>`, karta) — `<div>`. Qaysi biri kerakligini `EmptySlot` brauzerda o'zi aniqlaydi:
 * avval `<tr>` ni `<div>` ichida chizish HTML'ni buzib, React #418 (hydration) xatosini berardi.
 */
export function Empty({ text, icon: Icon = Inbox }: { text: string; icon?: LucideIcon }) {
  return (
    <EmptySlot>
      <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400"><Icon size={18} /></div>
      <div className="text-sm text-slate-500">{text}</div>
    </EmptySlot>
  );
}

/* ═══════════════════════ Misc ═══════════════════════ */

export function EmptyState({ icon: Icon = Inbox, title, text, action }: { icon?: LucideIcon; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-(--radius-card) border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400"><Icon size={22} /></div>
      <div className="font-medium text-slate-900">{title}</div>
      {text && <p className="mt-1 max-w-sm text-sm text-slate-500">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Callout({ tone = "info", title, children }: { tone?: "info" | "warning" | "danger" | "success"; title?: string; children: React.ReactNode }) {
  const c = { info: "border-blue-200 bg-blue-50 text-blue-900", warning: "border-amber-200 bg-amber-50 text-amber-900", danger: "border-red-200 bg-red-50 text-red-900", success: "border-emerald-200 bg-emerald-50 text-emerald-900" }[tone];
  return <div role={tone === "danger" || tone === "warning" ? "alert" : undefined} className={cn("mb-4 rounded-lg border px-4 py-3 text-sm", c)}>{title && <div className="mb-0.5 font-semibold">{title}</div>}{children}</div>;
}

/** Kalit–qiymat ro'yxati (detail sahifalar) */
export function DL({ items }: { items: { k: string; v: React.ReactNode }[] }) {
  return (
    <dl className="divide-y divide-slate-100 text-sm">
      {items.map((i) => (
        <div key={i.k} className="flex items-start justify-between gap-4 py-2 first:pt-0 last:pb-0">
          <dt className="shrink-0 text-slate-500">{i.k}</dt>
          <dd className="min-w-0 flex-1 text-right font-medium text-slate-900 tabular [overflow-wrap:anywhere]">{i.v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Progress({ value, max, tone = "default" }: { value: number; max: number; tone?: "default" | "success" | "warning" | "danger" }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const bar = { default: "bg-slate-900", success: "bg-emerald-500", warning: "bg-amber-500", danger: "bg-red-500" }[tone];
  return <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100"><div className={cn("h-full rounded-full transition-all", bar)} style={{ width: `${pct}%` }} /></div>;
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
  return <div aria-hidden className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-500 text-[13px] font-semibold text-slate-950", className)}>{initials}</div>;
}
