import Link from "next/link";
import { goLiveDate } from "@/lib/bi/core";
import { pnlDrill, pnlReport, type PnlMode } from "@/lib/fin-report/pnl";
import { ddsDrill, ddsDrillable, ddsReport } from "@/lib/fin-report/dds";
import { balanceDrill, balanceDrillable, balanceReport } from "@/lib/fin-report/balance";
import { type MonthKey, addMonths, columnLabel, isMonthKey, monthDiff, monthKeyOf, monthLabel, monthRange } from "@/lib/fin-report/period";
import { Callout, InfoButton, Section, Select, Tabs } from "@/components/ui";
import { ExcelButton } from "@/app/(app)/logistika/excel-button";
import { cn } from "@/lib/utils";
import { DrillPanel } from "@/components/drill-panel";
import { dividendDrill, dividendReport } from "@/lib/fin-report/dividend";
import { DividendTable, dividendSheetRows } from "./dividend-table";
import { FinTable, finSheetRows } from "./fin-table";
import { pnlPeriod } from "./pnl-period";

export const REPORT_TABS = ["pnl", "dds", "balans"] as const;
export type ReportTab = (typeof REPORT_TABS)[number];
export const isReportTab = (v: unknown): v is ReportTab => (REPORT_TABS as readonly string[]).includes(String(v));

/**
 * Moliyaviy hisobotlar — «Insof 2026» jadvalidagi PNL, Cash Flow (DDS) va BSH (Balans) varaqlari bir xil ko'rinishda.
 * Direktorning «Tahlil → Moliya» bo'limida ishlatiladi (`/moliya` endi Kreditlar va qarzlarga yo'naltiradi).
 * URL: `base` + `tab` (pnl / dds / balans), `oy` (boshlanish oyi), `n` (oylar soni, ≤ 12), `mode` (PNL: cash);
 * PNL davri — `from` + `to` sanalari (`pnl-period.ts`), filtri sahifa tepasida (`report-page.tsx`), bu yerda oy tanlovi chiqmaydi;
 * `keep` — sahifaning o'z parametrlari; `tabs = false` — PNL / DDS / Balans tanlovi sahifaning o'zida (Tahlil → Moliya).
 */
export async function FinReportView({ base, sp, keep = {}, tabs = true }: { base: string; sp: Record<string, string | undefined>; keep?: Record<string, string>; tabs?: boolean }) {
  const tab: ReportTab = isReportTab(sp.tab) ? sp.tab : "pnl";
  const mode: PnlMode = sp.mode === "cash" ? "cash" : "accrual";
  const now = monthKeyOf(new Date());
  const period = tab === "pnl" ? await pnlPeriod(sp) : null;
  const clip = period?.clip;
  const live = await goLiveDate();
  const liveKey = live ? monthKeyOf(live) : addMonths(now, -2);
  const defN = Math.min(12, Math.max(1, monthDiff(liveKey, now) + 1));
  const n = Math.min(12, Math.max(1, Number(sp.n) || defN));
  const from: MonthKey = period ? period.months[0]! : isMonthKey(sp.oy) ? sp.oy : addMonths(now, -(n - 1));
  const months = period?.months ?? monthRange(from, n);
  const q = (o: Record<string, string>, m: PnlMode = mode) => `${base}?${new URLSearchParams({ ...keep, tab, ...(period ? period.query : { oy: from, n: String(n) }), ...(m === "cash" ? { mode: "cash" } : {}), ...o })}`;

  const pnl = tab === "pnl" ? await pnlReport(months, mode, clip) : null;
  // Raqam manbasi (PNL): `drill` — qator kaliti, `m` — oy (yo'q — davr jami)
  const drillCol = isMonthKey(sp.m) && months.includes(sp.m) ? months.indexOf(sp.m) : null;
  const drillHref = (key: string, col: number | null) => q({ drill: key, ...(col !== null ? { m: months[col]! } : {}) });
  const div = pnl ? await dividendReport(months, clip) : null;
  const pnlDrillP = pnl && sp.drill ? (sp.drill.startsWith("div:") ? dividendDrill(months, sp.drill, drillCol, clip) : pnlDrill(months, mode, sp.drill, drillCol, clip)) : null;
  const dds = tab === "dds" ? await ddsReport(months) : null;
  const bal = tab === "balans" ? await balanceReport(months) : null;
  // Balans ustunlari — sanalar: 0 — davr boshi (oldingi oy oxiri), i — i-oy oxiri; `m` — shu oy (oxiri)
  const prevM = addMonths(from, -1);
  const balCol = isMonthKey(sp.m) ? (sp.m === prevM ? 0 : months.includes(sp.m) ? months.indexOf(sp.m) + 1 : null) : null;
  const balHref = (key: string, col: number | null) => (col !== null && balanceDrillable(key) ? q({ drill: key, m: col === 0 ? prevM : months[col - 1]! }) : null);
  const drill = sp.drill
    ? pnlDrillP ? await pnlDrillP : dds ? await ddsDrill(months, sp.drill, drillCol) : bal && balCol !== null ? await balanceDrill(months, sp.drill, balCol) : null
    : null;
  const ddsHref = (key: string, col: number | null) => (ddsDrillable(key) ? drillHref(key, col) : null);
  const drillPanel = drill && <DrillPanel drill={drill} closeHref={q({})} partHref={(k) => (bal ? balHref(k, balCol) : drillHref(k, drillCol))} />;
  const cols = months.map((m) => (clip ? columnLabel(m, clip) : monthLabel(m)));
  const sheets = pnl
    ? [{ name: mode === "cash" ? "PNL (pul asosida)" : "PNL", rows: finSheetRows(cols, pnl.rows) }, ...(div?.months.length ? [{ name: "Divident", rows: dividendSheetRows(div) }] : [])]
    : dds
      ? [{ name: "Pul oqimi (DDS)", rows: finSheetRows(cols, dds.rows) }, { name: "Hisoblar", rows: finSheetRows(cols, dds.accountRows, "Davr") }]
      : bal
        ? [{ name: "BSH", rows: finSheetRows(bal.labels, bal.rows, null) }, { name: "Kapitalni tekshirish", rows: finSheetRows(bal.labels, bal.capitalRows, null) }]
        : [];
  const shortcuts = [
    { label: "Oxirgi 3 oy", from: addMonths(now, -2), n: 3 },
    { label: "Oxirgi 6 oy", from: addMonths(now, -5), n: 6 },
    { label: "Oxirgi 12 oy", from: addMonths(now, -11), n: 12 },
    { label: `${now.slice(0, 4)}-yil`, from: `${now.slice(0, 4)}-01`, n: 12 },
  ];
  const title = pnl
    ? "Korxonaning moliyaviy natijalarini ko'rsatuvchi «Foyda va zarar hisoboti» (so'm, QQSsiz)"
    : dds ? "Pul mablag'lari harakati (DDS) — pul oqimlari to'g'risida ma'lumot, so'm" : "Balans, so'm";

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {tabs && <Tabs className="mb-0" current={tab} items={[
          { key: "pnl", label: "Foyda va zarar (PNL)", href: q({ tab: "pnl" }) },
          { key: "dds", label: "Pul oqimi (DDS)", href: q({ tab: "dds" }) },
          { key: "balans", label: "Balans (BSH)", href: q({ tab: "balans" }) },
        ]} />}
        {tab === "pnl" && (
          <Tabs className="mb-0" current={mode} items={[
            { key: "accrual", label: "Hisoblangan", href: q({}, "accrual") },
            { key: "cash", label: "Pul asosida", href: q({}, "cash") },
          ]} />
        )}
        {period ? <div className="ml-auto"><ExcelButton file={`Foyda va zarar (PNL) ${period.query.from} — ${period.query.to}`} sheets={sheets} /></div> : <form method="get" action={base} className="ml-auto flex flex-wrap items-center gap-2">
          {Object.entries(keep).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <input type="hidden" name="tab" value={tab} />
          <label className="text-xs text-slate-500">Boshlanish oyi <input type="month" name="oy" defaultValue={from} className="ml-1 h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm" /></label>
          <Select name="n" defaultValue={String(n)} className="h-9 w-28">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((k) => <option key={k} value={k}>{k} oy</option>)}
          </Select>
          <button className="h-9 rounded-lg bg-slate-900 px-3 text-sm font-medium text-white hover:bg-slate-800">Ko&apos;rsatish</button>
          <ExcelButton file={`${tab === "dds" ? "Pul oqimi (DDS)" : "Balans (BSH)"} ${from}`} sheets={sheets} />
        </form>}
      </div>
      {!period && <div className="mb-4 flex flex-wrap gap-1.5">
        {shortcuts.map((s) => {
          const on = s.from === from && s.n === n;
          return <Link key={s.label} href={q({ oy: s.from, n: String(s.n) })} className={cn("rounded-full border px-3 py-1 text-[13px] font-medium", on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>{s.label}</Link>;
        })}
      </div>}

      <h2 className="mb-3 border-l-4 border-brand-400 pl-2.5 text-[17px] font-bold text-slate-900">{title}
        {bal && <span className="ml-1 inline-flex align-middle"><InfoButton title={title}>{bal.notes.slice(0, 2).map((t) => <p key={t}>{t}</p>)}</InfoButton></span>}
      </h2>

      {pnl && (
        <>
          <FinTable months={months} labels={cols} rows={pnl.rows} drill={drillHref} />
          <ul className="mt-3 space-y-1 text-[13px] text-slate-500">{pnl.notes.map((t) => <li key={t}>{t}</li>)}</ul>
          {div && div.months.length > 0 && (
            <Section title="Divident — kimga berilgan va qaytgan" info="Sof = berilgan − qaytgan. Qaytgan pul kassada «Divident» manbasiga kirim qilib yoziladi. Son bosilsa — kassadagi yozuvlari ochiladi.">
              <DividendTable months={months} data={div} href={drillHref} />
            </Section>
          )}
        </>
      )}

      {dds && (
        <>
          {dds.check.some((v) => Math.abs(v) >= 1) && <Callout tone="danger" title="Tekshiruv 0 emas">Hisoblararo o&apos;tkazmaning bir tomoni yetishmayapti yoki bekor qilingan. Kirim-Chiqim jurnalida o&apos;tkazmalarni tekshiring.</Callout>}
          <FinTable months={months} rows={dds.rows} firstHeader="Pul oqimi turi / Manba" drill={ddsHref} />
          <Section title="Hisoblar bo'yicha qoldiq" info="Boshlang'ich qoldiqlar — kassa va bank hisoblarining tizimga o'tish sanasidagi qoldig'i (Moliya → Boshlang'ich qoldiqlar).">
            <FinTable months={months} rows={dds.accountRows} totalLabel="JAMI" firstHeader="Hisob / Ko'rsatkich" drill={ddsHref} />
          </Section>
        </>
      )}

      {drillPanel}

      {bal && (
        <>
          <FinTable months={months} labels={bal.labels} rows={bal.rows} totalLabel={null} firstHeader="Sana" drill={balHref} />
          <Section title="KAPITALNI TEKSHIRISH (moliyaviy nazorat)" info={bal.notes[2]}>
            <FinTable months={months} labels={bal.labels} rows={bal.capitalRows} totalLabel={null} firstHeader="Ko'rsatkich" drill={balHref} />
          </Section>
        </>
      )}
    </div>
  );
}
