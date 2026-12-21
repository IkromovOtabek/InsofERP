import Link from "next/link";
import { Fragment } from "react";
import { Factory } from "lucide-react";
import { EmptyState, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { BruSalesSummary } from "@/components/bru-sales-summary";
import { bruSalesMonth, type BruSalesReport } from "@/lib/bru-sales";
import { MONTHS_UZ } from "@/lib/bi/plans";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DayRangeBar, type DayRange } from "../../month-bar";

/**
 * «Betonlar» oynasi: tanlangan davr (`dan`/`gacha` yoki `oy`) bo'yicha har BRU kartasi (jami m³ + markalar),
 * oylar qatori (oyma-oy) va jadval — bitta oy ichida kunlar bo'yicha, bir necha oyda oylar bo'yicha.
 * Ma'lumot `bruSalesMonth` dan (har oy alohida), davrga kirmagan kunlar chiqarib tashlanadi.
 */
const MAX_MONTHS = 24;
const mk = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const round = (v: number) => Math.round(v * 1000) / 1000;

type Mark = { name: string; byMonth: Map<string, number>; total: number };
type Bru = { id: string; name: string; isActive: boolean; total: number; byMonth: Map<string, number>; marks: Map<string, Mark> };

/** Oy hisobotidan faqat davrga kirgan kunlarni qoldiradi. */
function clip(report: BruSalesReport, month: string, range: DayRange): BruSalesReport {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(range.to.getTime() - 1);
  const inRange = (day: number) => { const d = new Date(y, m - 1, day); return d >= range.from && d <= last; };
  return {
    summary: report.summary,
    detail: report.detail.map((b) => ({
      ...b, rows: b.rows.map((r) => ({ ...r, byDay: new Map([...r.byDay].filter(([day]) => inRange(day))) })).filter((r) => r.byDay.size),
    })),
  };
}

export async function BetonView({ base, range }: { base: string; range: DayRange }) {
  const months: string[] = [];
  for (let d = new Date(range.from.getFullYear(), range.from.getMonth(), 1); d < range.to && months.length < MAX_MONTHS; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(mk(d));
  const reports = await Promise.all(months.map(async (m) => [m, clip(await bruSalesMonth(m), m, range)] as const));

  const brus = new Map<string, Bru>();
  for (const [month, r] of reports) for (const b of r.detail) {
    const x = brus.get(b.id) ?? { id: b.id, name: b.name, isActive: b.isActive, total: 0, byMonth: new Map(), marks: new Map() };
    for (const row of b.rows) {
      const q = [...row.byDay.values()].reduce((n, v) => n + v, 0);
      if (!(q > 0)) continue;
      const mark = x.marks.get(row.productId) ?? { name: row.name, byMonth: new Map(), total: 0 };
      mark.total = round(mark.total + q);
      mark.byMonth.set(month, round((mark.byMonth.get(month) ?? 0) + q));
      x.marks.set(row.productId, mark);
      x.total = round(x.total + q);
      x.byMonth.set(month, round((x.byMonth.get(month) ?? 0) + q));
    }
    brus.set(b.id, x);
  }
  const list = [...brus.values()];
  const total = round(list.reduce((n, b) => n + b.total, 0));
  const truncated = months.length === MAX_MONTHS && new Date(Number(months.at(-1)!.slice(0, 4)), Number(months.at(-1)!.slice(5)), 1) < range.to;

  // Oyma-oy: oxirgi 12 oy, joriy oy oxirida
  const now = new Date();
  const chips = Array.from({ length: 12 }, (_, i) => mk(new Date(now.getFullYear(), now.getMonth() - 11 + i, 1)));
  const single = months.length === 1 ? months[0] : null;
  // Oy chipi faol: davr — oyning 1-kunidan oy oxirigacha (joriy oyda — bugungacha)
  const lastIncl = new Date(range.to.getTime() - 1);
  const fullMonth = single && range.from.getDate() === 1 && (range.to.getDate() === 1 || single === mk(now) && lastIncl.getDate() === now.getDate()) ? single : null;
  const mLabel = (m: string) => `${MONTHS_UZ[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

  return (
    <>
      <DayRangeBar base={base} range={range} keep={{ kor: "beton" }} />
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-slate-500">Oylar:</span>
        {chips.map((m) => (
          <Link key={m} href={`${base}?kor=beton&oy=${m}`} prefetch={false} aria-current={fullMonth === m ? "page" : undefined}
            className={cn("rounded-full border px-3 py-1 text-xs font-medium transition", fullMonth === m ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-100")}>
            {MONTHS_UZ[Number(m.slice(5)) - 1].slice(0, 3)} {m.slice(2, 4)}
          </Link>
        ))}
      </div>
      {truncated && <p className="mb-3 text-sm text-amber-800">Davr juda uzun — faqat birinchi {MAX_MONTHS} oy ko&apos;rsatildi.</p>}

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Jami sotilgan beton" value={`${fmtNum(total, 3)} m³`} hint={range.label} icon={Factory} tone="brand" />
        {list.map((b) => {
          const marks = [...b.marks.values()].sort((a, c) => c.total - a.total);
          return (
            <StatCard key={b.id} label={b.name + (b.isActive ? "" : " (nofaol)")} value={`${fmtNum(b.total, 3)} m³`}
              tag={total > 0 && b.total > 0 ? `${Math.round((b.total / total) * 100)}%` : undefined}
              hint={marks.length ? marks.slice(0, 3).map((x) => `${x.name} — ${fmtNum(x.total, 3)}`).join(" · ") + (marks.length > 3 ? ` · yana ${marks.length - 3}` : "") : "Bu davrda sotuv yo'q"} />
          );
        })}
      </div>

      {single ? (
        <BruSalesSummary report={reports[0][1]} month={single} withProducts />
      ) : !total ? (
        <EmptyState title="Bu davrda beton sotilmagan" />
      ) : (
        <section className="mb-5">
          <h2 className="mb-2 font-semibold">Sotilgan beton oylar bo&apos;yicha</h2>
          <Table maxHeight="75vh">
            <thead>
              <tr>
                <Th className="sticky left-0 z-[2] min-w-44">BRU / beton markasi</Th>
                {months.map((m) => <Th key={m} right>{mLabel(m)}</Th>)}
                <Th right>Jami, m³</Th>
              </tr>
            </thead>
            <tbody>
              {list.filter((b) => b.total > 0).map((b) => (
                <Fragment key={b.id}>
                  <Tr className="bg-slate-50 font-semibold">
                    <Td className="sticky left-0 z-[1] whitespace-nowrap bg-slate-50">{b.name}{!b.isActive && " (nofaol)"}</Td>
                    {months.map((m) => <Td key={m} right>{b.byMonth.get(m) ? fmtNum(b.byMonth.get(m)!, 3) : ""}</Td>)}
                    <Td right>{fmtNum(b.total, 3)}</Td>
                  </Tr>
                  {[...b.marks.entries()].sort((a, c) => a[1].name.localeCompare(c[1].name, "ru", { numeric: true })).map(([id, x]) => (
                    <Tr key={id}>
                      <Td className="sticky left-0 z-[1] whitespace-nowrap bg-white pl-8 text-slate-700">{x.name}</Td>
                      {months.map((m) => <Td key={m} right>{x.byMonth.get(m) ? fmtNum(x.byMonth.get(m)!, 3) : ""}</Td>)}
                      <Td right className="font-semibold">{fmtNum(x.total, 3)}</Td>
                    </Tr>
                  ))}
                </Fragment>
              ))}
              <Tr className="border-t-2 border-slate-300 font-bold">
                <Td className="sticky left-0 z-[1] bg-white">Jami, m³</Td>
                {months.map((m) => <Td key={m} right>{fmtNum(list.reduce((n, b) => n + (b.byMonth.get(m) ?? 0), 0), 3)}</Td>)}
                <Td right>{fmtNum(total, 3)}</Td>
              </Tr>
            </tbody>
          </Table>
        </section>
      )}
    </>
  );
}
