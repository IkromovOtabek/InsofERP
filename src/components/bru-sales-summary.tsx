import { Table, Th, Td, Tr } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import { MONTHS_UZ } from "@/lib/bi/plans";
import type { BruSalesReport } from "@/lib/bru-sales";

/** Kunlik jadvaldagi taqsimlangan hajmlarni davr bo'yicha ko'rsatish. */
export function BruSalesSummary({ summary, month }: { summary: NonNullable<BruSalesReport["summary"]>; month: string }) {
  const { throughDay, loadPlace, valid, expected, actual, rows, total } = summary;
  const [year, m] = month.split("-").map(Number);
  const label = MONTHS_UZ[m - 1].toLowerCase();
  const next = throughDay < new Date(year, m, 0).getDate();
  const cells = (r: typeof total) => (
    <>
      <Td right>{fmtNum(r.period, 3)}</Td>
      {next && <Td right>{fmtNum(r.next, 3)}</Td>}
      {total.later > 0 && <Td right>{fmtNum(r.later, 3)}</Td>}
      <Td right className="font-bold">{fmtNum(r.period + r.next + r.later, 3)}</Td>
    </>
  );
  return (
    <section className="mb-5">
      <h2 className="mb-2 font-semibold">Sotilgan beton · {MONTHS_UZ[m - 1]} {year}</h2>
      <Table>
        <thead>
          <tr>
            <Th>BRU</Th>
            <Th right>1–{throughDay}-{label}</Th>
            {next && <Th right>{throughDay + 1}-{label}</Th>}
            {total.later > 0 && <Th right>{throughDay + 2}-{label}dan</Th>}
            <Th right>Jami, m³</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => <Tr key={r.id}><Td className="whitespace-nowrap font-medium">{r.name}</Td>{cells(r)}</Tr>)}
          <Tr className="border-t bg-slate-50 font-bold"><Td>Jami, m³</Td>{cells(total)}</Tr>
        </tbody>
      </Table>
      {valid ? (
        <p className="mt-2 text-xs text-slate-600">
          1–{throughDay}-{label} jamiga «{loadPlace}»dan {fmtNum(actual, 3)} m³ kiritildi.
          {" "}{rows.filter((r) => r.share > 0).map((r) => r.name + " — " + fmtNum(r.share, 3) + " m³").join(", ")}.
        </p>
      ) : (
        <p role="alert" className="mt-2 text-sm text-amber-800">
          «{loadPlace}» bo‘yicha taqsimot qo‘llanmadi. Reyestrda {fmtNum(actual, 3)} m³, taqsimotda {fmtNum(expected, 3)} m³. Davr va BRUlarni tekshiring.
        </p>
      )}
    </section>
  );
}
