import { Table, Th, Td, Tr, EmptyState } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BruSales } from "@/lib/bru-sales";

const sum = (m: Map<number, number>) => [...m.values()].reduce((s, x) => s + x, 0);
const q = (n: number) => (n ? fmtNum(Math.round(n * 1000) / 1000, 3) : "");

/** Sarlavha, marka va jami uchun bir xil kunlarni olamiz. */
export function BetonView({ brus, first = 1, last, today }: { brus: BruSales[]; first?: number; last: number; today: number | null }) {
  const dayList = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  if (!brus.length) return <EmptyState title="BRU yo'q" text="Brigadalar sahifasida «Turi: BRU» bilan oching" />;
  const visible = brus.flatMap((b) => {
    const rows = b.rows.map((r) => ({
      ...r, byDay: new Map([...r.byDay].filter(([day]) => day >= first && day <= last)),
    })).filter((r) => r.byDay.size);
    return rows.length || !b.rows.length ? [{ ...b, rows }] : [];
  });
  const all = new Map<number, number>();
  for (const b of visible) for (const r of b.rows) for (const [d, v] of r.byDay) all.set(d, (all.get(d) ?? 0) + v);
  const dayCls = (d: number) => cn("px-1.5 text-right", today === d && "bg-sky-50");
  return (
    <Table maxHeight="75vh">
      <thead>
        <tr>
          <Th className="sticky left-0 z-[2] min-w-56">BRU / beton markasi</Th>
          {dayList.map((d) => <Th key={d} right className={cn("px-1.5", today === d && "bg-sky-100")}>{d}</Th>)}
          <Th right>Jami, m³</Th>
        </tr>
      </thead>
      <tbody>
        {visible.map((b) => {
          const tot = new Map<number, number>();
          for (const r of b.rows) for (const [d, v] of r.byDay) tot.set(d, (tot.get(d) ?? 0) + v);
          return [
            <Tr key={b.id} className="bg-slate-50 font-semibold">
              <Td className="sticky left-0 z-[1] bg-slate-50">{b.name}{!b.isActive && <span className="ml-1 text-xs font-normal text-slate-400">(nofaol)</span>}</Td>
              {dayList.map((d) => <Td key={d} className={dayCls(d)}>{q(tot.get(d) ?? 0)}</Td>)}
              <Td right className="font-bold">{q(sum(tot)) || "0"}</Td>
            </Tr>,
            ...(b.rows.length ? b.rows.map((r) => (
              <Tr key={`${b.id}:${r.productId}`}>
                <Td className="sticky left-0 z-[1] bg-white pl-8 font-normal text-slate-700">{r.name}</Td>
                {dayList.map((d) => <Td key={d} className={dayCls(d)}>{q(r.byDay.get(d) ?? 0)}</Td>)}
                <Td right className="font-medium">{q(sum(r.byDay))}</Td>
              </Tr>
            )) : [<Tr key={`${b.id}:bo'sh`}><Td colSpan={dayList.length + 2} className="pl-8 text-xs text-slate-400">Bu davrda sotuv yo&apos;q</Td></Tr>]),
          ];
        })}
        <Tr className="border-t-2 border-slate-300 font-bold">
          <Td className="sticky left-0 z-[1] bg-white">Jami, m³</Td>
          {dayList.map((d) => <Td key={d} className={dayCls(d)}>{q(all.get(d) ?? 0)}</Td>)}
          <Td right>{q(sum(all)) || "0"}</Td>
        </Tr>
      </tbody>
    </Table>
  );
}
