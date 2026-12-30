import { notFound, redirect } from "next/navigation";
import { requirePage } from "@/lib/page-guard";
import { canSeeRuns } from "@/lib/hr/payroll";
import { getCompany } from "@/lib/company";
import { fmtNum, dateTime } from "@/lib/format";
import { monthTitle } from "@/lib/davomat";
import { numWords } from "@/lib/num-words";
import { runSheet } from "@/lib/hr/vedomost-sheet";
import { tripPayByEmployee } from "@/lib/driver-pay";
import { driverMonthPays } from "@/lib/logistics-finance";
import { PrintButton } from "@/components/print-button";
import { AutoPrint } from "@/components/auto-print";
import { BackLink } from "@/components/ui";

/**
 * To'lov vedomosti (chop etish) — Excel «Аванс наличка» / «Зарплата» varaqlari kabi: bo'limlar bo'yicha F.I.O., summa va
 * imzo ustuni, jami so'z bilan, imzolar. `?tur=naqd` — naqd qismi (avansda — hammasi), `?tur=plastik` — plastik qismi.
 * Oy yakuni (naqd): barcha xodim chiqadi (summasi yo'q bo'lsa «—»), haydovchining oylikka yozilgan reys haqi alohida ustunda
 * (logistika hisobidan beriladi); naqd reys haqi kirmaydi — u oy davomida kassadan berilgan.
 */
export default async function PayrollPrintPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tur?: string; print?: string }> }) {
  const s = await requirePage("/ish-haqi");
  if (!canSeeRuns(s)) redirect("/ish-haqi?denied=1");
  const { id } = await params;
  const sp = await searchParams;
  const [sh, company] = await Promise.all([runSheet(id), getCompany()]);
  if (!sh) notFound();
  const card = sp.tur === "plastik";
  const full = !card && sh.run.kind === "FINAL";
  const [trips, given] = full ? await Promise.all([tripPayByEmployee(sh.run.month), driverMonthPays(sh.run.month)]) : [null, null];
  const groups = sh.groups.map((g) => ({
    label: g.label,
    rows: g.rows.map((r) => {
      const own = Math.round(card ? r.v.card : r.v.cash);
      const t = trips?.get(r.employeeId);
      const trip = Math.round(t?.payroll ?? 0);
      // Ikki qism alohida beriladi: ish haqi — vedomostdan, reys haqi — logistika hisobidan
      const ownDone = own > 0 && r.paid;
      const tripDone = trip > 0 && Math.round(given?.rows.find((x) => x.driverId === r.employeeId)?.paid ?? 0) >= trip;
      const status = (own <= 0 || ownDone) && (trip <= 0 || tripDone) ? (own + trip > 0 ? "berildi" : "")
        : ownDone ? "ish haqi berildi" : tripDone ? "reys haqi berildi" : own > 0 && r.refused ? "berilmadi" : "";
      return { ...r, own, trip, wait: Math.round(t?.wait ?? 0), sum: own + trip, status };
    }).filter((r) => full || r.sum > 0),
  })).filter((g) => g.rows.length);
  const all = groups.flatMap((g) => g.rows);
  const ownTotal = all.reduce((t, r) => t + r.own, 0), tripTotal = all.reduce((t, r) => t + r.trip, 0), waitTotal = all.reduce((t, r) => t + r.wait, 0);
  const total = ownTotal + tripTotal;
  const paidCount = all.filter((r) => r.sum > 0).length;
  const withTrip = tripTotal > 0;
  const cols = withTrip ? 7 : 5;
  const som = (v: number) => (v > 0 ? fmtNum(v) : "—");
  const what = sh.run.kind === "ADVANCE" ? "avans" : sh.run.kind === "EXTRA" ? "alohida to'lov" : "ish haqi";
  const words = numWords(total);
  let no = 0;
  return (
    <div className="paper mx-auto max-w-[210mm] bg-white p-8 text-black print:max-w-none print:p-0">
      <AutoPrint enabled={sp.print === "1"} />
      <style>{`@media print { @page { size: A4 portrait; margin: 10mm } aside, nav, header { display: none } body { background: #fff } tr { break-inside: avoid } }`}</style>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href={`/ish-haqi/${sh.run.id}`} label={sh.run.docNo} />
        <PrintButton />
      </div>
      {waitTotal > 0 && <p className="mb-3 border border-black px-3 py-2 text-sm font-medium text-black print:hidden">Reys haqining {fmtNum(waitTotal)} so&apos;mi hali tasdiqlanmagan — tasdiqlangach berilsin.</p>}
      <div className="text-[13px] font-bold">{company.legalName ?? company.name}</div>
      <h1 className="mt-2 text-center text-[16px] font-bold uppercase">To&apos;lov vedomosti № {sh.run.docNo}</h1>
      <div className="text-center text-[13px]">{monthTitle(sh.run.month)} uchun {what} — {card ? "plastik kartaga" : "naqd"}</div>
      <table className="mt-4 w-full border-collapse text-[12.5px]">
        <thead>
          <tr className="bg-slate-100">
            <th className="w-10 border border-black px-1 py-1">№</th>
            <th className="border border-black px-2 py-1 text-left">F.I.O.</th>
            {withTrip && <><th className="w-24 border border-black px-2 py-1 text-right">Ish haqi</th><th className="w-24 border border-black px-2 py-1 text-right">Reys haqi</th></>}
            <th className={`${withTrip ? "w-24" : "w-36"} border border-black px-2 py-1 text-right`}>{withTrip ? "Jami" : "Summa"}, so&apos;m</th>
            <th className={`${withTrip ? "w-28" : "w-40"} border border-black px-2 py-1`}>Imzo</th>
            <th className="w-20 border border-black px-1 py-1 text-[11px]">Berildi</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => [
            <tr key={`g-${g.label}`}><td colSpan={cols} className="border border-black bg-slate-50 px-2 py-0.5 text-center font-semibold">{g.label}</td></tr>,
            ...g.rows.map((r) => (
              <tr key={r.lineId} className="h-7">
                <td className="border border-black px-1 text-center">{++no}</td>
                <td className="border border-black px-2">{r.fullName}</td>
                {withTrip && <><td className="border border-black px-2 text-right tabular-nums">{som(r.own)}</td><td className="border border-black px-2 text-right tabular-nums">{som(r.trip)}</td></>}
                <td className="border border-black px-2 text-right tabular-nums">{som(r.sum)}</td>
                <td className="border border-black" />
                <td className="border border-black px-1 text-center text-[11px]">{r.status}</td>
              </tr>
            )),
          ])}
          {groups.length === 0 && <tr><td colSpan={cols} className="border border-black px-2 py-4 text-center text-slate-500">{card ? "Plastik qismi yo'q" : "To'lanadigan summa yo'q"}</td></tr>}
        </tbody>
        <tfoot>
          <tr className="font-bold"><td className="border border-black" /><td className="border border-black px-2 py-1">Jami ({no} kishi{paidCount < no ? `, summasi bor ${paidCount}` : ""})</td>{withTrip && <><td className="border border-black px-2 text-right tabular-nums">{fmtNum(ownTotal)}</td><td className="border border-black px-2 text-right tabular-nums">{fmtNum(tripTotal)}</td></>}<td className="border border-black px-2 text-right tabular-nums">{fmtNum(total)}</td><td className="border border-black" /><td className="border border-black" /></tr>
        </tfoot>
      </table>
      <div className="mt-2 text-[12px] italic">Jami so&apos;z bilan: {words.charAt(0).toUpperCase() + words.slice(1)} so&apos;m</div>
      <div className="mt-8 grid grid-cols-2 gap-x-10 gap-y-6 text-[12.5px]">
        {["Direktor", "Bosh buxgalter", "Hisobchi", "Kassir"].map((r) => (
          <div key={r}>{r}: <span className="inline-block w-40 border-b border-black align-baseline" /></div>
        ))}
      </div>
      <div className="mt-6 text-[10px] text-slate-500">Chop etildi: {dateTime(new Date())}</div>
    </div>
  );
}
