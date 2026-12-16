import { Badge } from "@/components/ui";
import { money } from "@/lib/format";
import { DRIVER_NO_CASH, driverMonthPays, paySources } from "@/lib/logistics-finance";
import { CancelTx, MonthPayForm, type SourceOpt } from "../logistika/moliya/forms";

export type DriverGiven = Awaited<ReturnType<typeof driverMonthPays>>;

/** Kassasiz «berildi» varianti — pul oldin boshqa yo'l bilan berilgan (direktor yoki payroll.pay_nocash). */
export const NO_CASH_OPT: SourceOpt = { id: DRIVER_NO_CASH, group: "Kassasiz", type: "NONE", label: "Kassasiz — pul oldin berilgan (chiqim yozilmaydi)" };

/**
 * Oy bo'yicha haydovchilarning oylik reys haqi holati va (pul berish huquqi bo'lsa) logistika hisoblari ro'yxati;
 * `canNoCash` — oxirida «Kassasiz» varianti (logistika huquqi bo'lmasa ham, faqat shu variant).
 */
export async function driverGivenData(month: string, canPay: boolean, canNoCash = false): Promise<{ given: DriverGiven; payOpts: SourceOpt[] | null }> {
  const [given, sources] = await Promise.all([driverMonthPays(month), canPay ? paySources(true) : Promise.resolve([])]);
  const logi = canPay
    ? sources.filter((a) => a.group === "Logistika hisobi").map((a) => ({ id: a.id, group: a.group, type: a.type, label: `${a.name} (${a.type === "CASH" ? "naqd" : "bank"})` }))
    : [];
  const payOpts = canPay || canNoCash ? [...logi, ...(canNoCash ? [NO_CASH_OPT] : [])] : null;
  return { given, payOpts };
}

/**
 * «Oylik — berildimi»: tasdiqlangan oylik reys haqi logistika hisobidan berilganmi (Logistika moliya → To'lovlar bilan bir
 * mexanizm). Berilmagani — «Berildi» (`payDriverMonth`), berilgani — «Berilmadi» (`cancelLogiTx`, sabab bilan).
 */
export function DriverGivenCell({ driverId, month, given, payOpts, canUndo, compact = false }: {
  driverId: string; month: string; given: DriverGiven | null; payOpts: SourceOpt[] | null; canUndo: boolean; compact?: boolean;
}) {
  const g = given?.rows.find((r) => r.driverId === driverId);
  if (!g || (g.due <= 0 && g.paid <= 0)) return compact ? null : <span className="text-slate-300">—</span>;
  return (
    <div className="flex flex-col items-end gap-1">
      {g.paidTxs.map((p) => (
        <div key={p.id} className="flex flex-wrap items-center justify-end gap-1.5">
          <Badge color="green">{p.noCash ? "Reys haqi berildi (kassasiz)" : "Reys haqi berildi"}</Badge><span className="text-xs text-slate-500 tabular">{money(p.amount)} · {p.docNo}</span>
          {canUndo && !given?.lock && <CancelTx id={p.id} docNo={p.docNo} label="Berilmadi" />}
        </div>
      ))}
      {g.due > 0 && (given?.lock
        ? <span className="text-xs text-slate-500">vedomost orqali</span>
        : <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Badge color="amber">Reys haqi berilmadi</Badge><span className="text-xs text-slate-500 tabular">{money(g.due)}</span>
          {payOpts && payOpts.length > 0 && <MonthPayForm month={month} driverId={driverId} amount={money(g.due)} sources={payOpts} label="Berildi" />}
        </div>)}
    </div>
  );
}
