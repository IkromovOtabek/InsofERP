import Link from "next/link";
import { Table, Td, Th } from "@/components/ui";
import { DRILL_LINK } from "@/components/drill-panel";
import { dividendKey, type DividendPart, type DividendReport, type DividendRow } from "@/lib/fin-report/dividend";
import { type MonthKey, monthLabel } from "@/lib/fin-report/period";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";

const PARTS: { key: DividendPart; label: string }[] = [{ key: "given", label: "Berilgan" }, { key: "returned", label: "Qaytgan" }, { key: "net", label: "Sof" }];

/** Divident: oy × kimniki — berilgan, qaytgan, sof. Son bosilsa yozuvlar ro'yxati (`dividendDrill`) ochiladi. */
export function DividendTable({ months, data, href }: { months: MonthKey[]; data: DividendReport; href: (key: string, col: number | null) => string }) {
  const nums = (r: DividendRow, owner: string, col: number | null) => PARTS.map((p) => (
    <Td key={p.key} className="whitespace-nowrap text-right">
      {r[p.key] === 0 ? "–" : <Link href={href(dividendKey(p.key, owner), col)} scroll={false} className={cn(DRILL_LINK, r[p.key] < 0 && "text-red-600")}>{fmtNum(r[p.key], 0)}</Link>}
    </Td>
  ));
  const total = "bg-slate-50 font-bold text-slate-900";
  return (
    <Table>
      <thead><tr><Th>Oy</Th><Th>Kimniki</Th>{PARTS.map((p) => <Th key={p.key} className="text-right">{p.label}, so&apos;m</Th>)}</tr></thead>
      <tbody>
        {data.months.map((m) => {
          const col = months.indexOf(m.month);
          return [
            ...m.rows.map((r, i) => <tr key={`${m.month}:${r.name}`}><Td className="whitespace-nowrap text-slate-500">{i === 0 ? monthLabel(m.month) : ""}</Td><Td>{r.name}</Td>{nums(r, r.name, col)}</tr>),
            <tr key={`${m.month}:jami`} className={total}><Td /><Td>{monthLabel(m.month)} jami</Td>{nums(m.total, "", col)}</tr>,
          ];
        })}
        {data.months.length > 1 && data.rows.map((r, i) => <tr key={`all:${r.name}`}><Td className="whitespace-nowrap text-slate-500">{i === 0 ? "Butun davr" : ""}</Td><Td>{r.name}</Td>{nums(r, r.name, null)}</tr>)}
        {data.months.length > 1 && <tr className={total}><Td /><Td>Butun davr jami</Td>{nums(data.total, "", null)}</tr>}
      </tbody>
    </Table>
  );
}

/** Excel varag'i uchun qatorlar. */
export const dividendSheetRows = (d: DividendReport) =>
  [...d.months.flatMap((m) => [...m.rows, m.total].map((r) => ({ oy: monthLabel(m.month), r }))), ...(d.months.length > 1 ? [...d.rows, d.total].map((r) => ({ oy: "Butun davr", r })) : [])]
    .map(({ oy, r }) => ({ "Oy": oy, "Kimniki": r.name, "Berilgan": r.given, "Qaytgan": r.returned, "Sof": r.net }));
