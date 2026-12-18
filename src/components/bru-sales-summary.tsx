import { Fragment } from "react";
import { EmptyState, Table, Th, Td, Tr } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import { MONTHS_UZ } from "@/lib/bi/plans";
import type { BruSalesReport, BruSalesRow } from "@/lib/bru-sales";
import { cn } from "@/lib/utils";

function totals(rows: BruSalesRow[]) {
  const byDay = new Map<number, number>();
  for (const row of rows) for (const [day, qty] of row.byDay) {
    if (qty > 0) byDay.set(day, (byDay.get(day) ?? 0) + qty);
  }
  return byDay;
}

/** Har oy uchun bitta jadval. Sana ustunlarini barcha BRUlarning sotuv kunlari belgilaydi. */
export function BruSalesSummary({ report, month, withProducts = false }: {
  report: BruSalesReport; month: string; withProducts?: boolean;
}) {
  const { detail, summary } = report;
  const [year, m] = month.split("-").map(Number);
  const now = new Date();
  const today = now.getFullYear() === year && now.getMonth() + 1 === m ? now.getDate() : null;
  const all = totals(detail.flatMap((b) => b.rows));
  const days = [...all.keys()].sort((a, b) => a - b);
  const cells = (byDay: Map<number, number>) => (
    <>
      {days.map((day) => (
        <Td key={day} right className={cn("px-2", day === today && "bg-sky-50")}>
          {byDay.has(day) ? fmtNum(byDay.get(day)!, 3) : ""}
        </Td>
      ))}
      <Td right className="font-semibold">{fmtNum(days.reduce((n, day) => n + (byDay.get(day) ?? 0), 0), 3)}</Td>
    </>
  );
  return (
    <section className="mb-5">
      <h2 className="mb-2 font-semibold">Sotilgan beton · {MONTHS_UZ[m - 1]} {year}</h2>
      {summary && (summary.valid ? (
        <p className="mb-3 text-xs text-slate-600">
          1–{summary.throughDay}-{MONTHS_UZ[m - 1].toLowerCase()} uchun {fmtNum(summary.total.period, 3)} m³.
          {" "}{summary.rows.filter((r) => r.period > 0).map((r) => r.name + " — " + fmtNum(r.period, 3) + " m³").join(", ")}.
          {" "}Shundan «{summary.loadPlace}»dagi {fmtNum(summary.actual, 3)} m³ kun va marka bo‘yicha tasdiqlangan ulushlarga mutanosib taqsimlangan.
        </p>
      ) : (
        <p role="alert" className="mb-3 text-sm text-amber-800">
          «{summary.loadPlace}» bo‘yicha taqsimot qo‘llanmadi. Reyestrda {fmtNum(summary.actual, 3)} m³, taqsimotda {fmtNum(summary.expected, 3)} m³. Davr va BRUlarni tekshiring.
        </p>
      ))}
      {!days.length ? (
        <EmptyState title={detail.length ? "Bu oyda beton sotilmagan" : "BRU yo‘q"} />
      ) : (
        <Table maxHeight="75vh">
          <thead>
            <tr>
              <Th className="sticky left-0 z-[2] min-w-44">{withProducts ? "BRU / beton markasi" : "BRU"}</Th>
              {days.map((day) => (
                <Th key={day} right className={cn("px-2", day === today && "bg-sky-100")}>
                  {String(day).padStart(2, "0")}.{month.slice(5)}
                </Th>
              ))}
              <Th right>Jami, m³</Th>
            </tr>
          </thead>
          <tbody>
            {detail.map((b) => (
              <Fragment key={b.id}>
                <Tr className="bg-slate-50 font-semibold">
                  <Td className="sticky left-0 z-[1] whitespace-nowrap bg-slate-50">{b.name}{!b.isActive && " (nofaol)"}</Td>
                  {cells(totals(b.rows))}
                </Tr>
                {withProducts && b.rows.map((r) => (
                  <Tr key={r.productId}>
                    <Td className="sticky left-0 z-[1] whitespace-nowrap bg-white pl-8 text-slate-700">{r.name}</Td>
                    {cells(r.byDay)}
                  </Tr>
                ))}
              </Fragment>
            ))}
            <Tr className="border-t-2 border-slate-300 font-bold">
              <Td className="sticky left-0 z-[1] bg-white">Jami, m³</Td>
              {cells(all)}
            </Tr>
          </tbody>
        </Table>
      )}
    </section>
  );
}
