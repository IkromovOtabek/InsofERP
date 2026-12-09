import { requireSession, type Session } from "@/lib/auth";
import { AccessDenied } from "@/lib/access-denied";
import { pathAllowed } from "@/lib/nav";
import { parseRange, type Range } from "@/lib/bi/core";
import { BackLink, Card, PageHeader } from "@/components/ui";
import { PeriodBar, routeOf } from "./ui";
import { HashFocus } from "./hash-focus";

export type SP = Record<string, string | undefined>;
export const BI_ROLES = ["DIRECTOR", "FINANCE", "ACCOUNTING"] as const;

/** Barcha BI sahifalari uchun umumiy tayyorgarlik: sessiya + davr. */
export async function biContext(searchParams: Promise<SP>, path = "/bi-tahlil"): Promise<{ s: Session; sp: SP; range: Range }> {
  const s = await requireSession();
  // Rol emas, modul ruxsati (perms) hal qiladi: direktor «BI tahlil»ni ochib bergan xodim ham kiradi, «yo'q» qilingan rol kirmaydi.
  // `path` — sahifaning o'z yo'li: Tahlil'dan alohida sahifa berilgan rol (Ish boshqaruvchi «Moliya»si) faqat o'shani ochadi
  if (!pathAllowed(path, s.role, s.perms)) throw new AccessDenied();
  const sp = await searchParams;
  return { s, sp, range: parseRange(sp) };
}

/** Sahifa qobig'i: sarlavha + davr paneli. Bo'lim ichidagi sahifalar — sidebar'da (`lib/nav.ts` children), sahifada tab qatori yo'q. */
export function BiPage({ title, subtitle, info, eyebrow = "Tahlil", tab, range, keep, period = true, children }: {
  title?: string; subtitle?: string; eyebrow?: string; tab: string; range: Range; keep?: Record<string, string | undefined>; period?: boolean;
  /** Sahifa haqida tushuntirish — sarlavha yonida «i» tugma (`subtitle` — faqat qisqa ma'lumot: bo'lim nomi, davr) */
  info?: React.ReactNode;
  children: React.ReactNode;
}) {
  const sec = sectionOf(tab);
  return (
    <div className="min-w-0" style={sec ? ({ "--bi-accent": sec.accent } as React.CSSProperties) : undefined}>
      {title ? (
        // Bo'lim boshi: rangli yorug'lik + katta tartib raqami fonda; ichida sarlavha va davr paneli
        <Card padded={false} className="relative mb-6 overflow-hidden px-4 pt-4 sm:px-6 sm:pt-5">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(110%_150%_at_0%_0%,color-mix(in_srgb,var(--bi-accent,var(--color-brand-500))_15%,transparent),transparent_60%)]" />
          {sec && <span aria-hidden className="pointer-events-none absolute -top-5 right-3 select-none font-display text-[110px] font-semibold leading-none tracking-[-0.06em] text-[var(--bi-accent)] opacity-[0.09] sm:text-[150px]">{sec.n}</span>}
          <div className="relative">
            <PageHeader back={tab === "overview" ? undefined : { href: "/dashboard", label: "Bosh sahifa" }} eyebrow={sec && sec.name !== title ? `${eyebrow} · ${sec.name}` : eyebrow} title={title} subtitle={subtitle} info={info} />
            {period ? <PeriodBar range={range} tab={tab} keep={keep} className="-mt-2 mb-4" /> : <div className="h-1" />}
          </div>
        </Card>
      ) : <>
        <BackLink href="/dashboard" label="Bosh sahifa" className="mb-4" />
        {period && <PeriodBar range={range} tab={tab} keep={keep} />}
      </>}
      {children}
      <HashFocus />
    </div>
  );
}

/** Tahlil bo'limlari: tartib raqami va rangi (sidebar tartibida). `tab` — BiPage'ga beriladigan kalit. */
const SECTIONS = [
  { n: "01", name: "Sotuvlar", accent: "#2563eb", tabs: ["sales", "agents"] },
  { n: "02", name: "Moliya", accent: "#059669", tabs: ["finance", "pnl", "balans", "customers"] },
  { n: "03", name: "Ombor", accent: "#7c3aed", tabs: ["stock", "products"] },
  { n: "04", name: "Logistika", accent: "#0891b2", tabs: ["logistics", "mechanic"] },
  { n: "05", name: "Ishlab chiqarish", accent: "#ea580c", tabs: ["operations", "planFact"] },
  { n: "06", name: "Marketing", accent: "#db2777", tabs: ["marketing", "marketingPlan", "marketingData"] },
] as const;
const sectionOf = (tab: string) => SECTIONS.find((s) => (s.tabs as readonly string[]).includes(tab));

export { routeOf };
