import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { getCompany } from "@/lib/company";
import { dateRu } from "@/lib/format";
import { plateText, techSheet } from "@/lib/tech-sheet";
import { Card, CardHeader, PageHeader } from "@/components/ui";
import { PrintButton } from "@/components/print-button";
import { SheetRow } from "./sheet-row";
import { UnitForm } from "./unit-form";

export const dynamic = "force-dynamic";

const th = "border border-black px-1.5 py-1 text-center font-bold";
/** Ustun kengliklari Exceldagi nisbatda: №, № tur, Avtomobil, Haydovchi, Tex holati, Sabab */
const COLS = [4.5, 5.5, 24, 30, 11, 25];

/**
 * Tex sozlik — «avtomobillar texnik holati» varag'i: ekranda ham, qog'ozda ham foydalanuvchining Exceli ko'rinishida.
 * Nosoz qator to'liq to'q sariq (#FF6600), pastda Soz / Nosoz jami. Ma'lumot va qoidalar — `lib/tech-sheet.ts`.
 */
export default async function TechSheetPage({ searchParams }: { searchParams: Promise<{ tahrir?: string }> }) {
  const s = await requirePage("/logistika/tex-sozlik");
  const { tahrir } = await searchParams;
  const canEdit = canDo(s, "logistika", "service");
  const [sheet, company, vehicles, edit] = await Promise.all([
    techSheet(), getCompany(),
    canEdit ? db.vehicle.findMany({ where: { isActive: true, external: false }, orderBy: { plate: "asc" }, select: { id: true, plate: true, brand: true } }) : [],
    canEdit && tahrir ? db.techUnit.findFirst({ where: { id: tahrir, isActive: true }, select: { id: true, name: true, kind: true, driverName: true, vehicleId: true } }) : null,
  ]);

  return (
    <div>
      <style>{`@media print {
  @page { size: A4 portrait; margin: 10mm }
  aside, nav, header { display: none }
  body { background: #fff }
  :has(> .app-main), .app-main, .app-main > div { padding: 0 !important; margin: 0 !important; max-width: none !important; min-height: 0 !important }
  .tex-varaq { -webkit-print-color-adjust: exact; print-color-adjust: exact }
  .tex-varaq tr { break-inside: avoid }
}`}</style>
      <div className="print:hidden">
        <PageHeader title="Tex sozlik" action={<PrintButton />} info={<>
          <p>Transport bo&apos;limidagi faol mashinalar ro&apos;yxatga o&apos;zi tushadi. Holat Transport sahifasi bilan bitta: «nosoz» — u yerda «Ta&apos;mirda», bunday mashina reysga berilmaydi.</p>
          <p>Pritsep, yuklagich, avtokran kabi Transportda yo&apos;q texnika pastdagi formadan qo&apos;shiladi.</p>
        </>} />
      </div>

      <div className="overflow-x-auto print:overflow-visible">
        <div className="tex-varaq paper mx-auto w-full min-w-[720px] max-w-[1000px] bg-white p-5 text-[13px] leading-tight text-black print:min-w-0 print:max-w-none print:p-0 print:text-[11px]">
          <div className="relative mb-1.5 flex items-end justify-center">
            <h2 className="px-24 text-center text-[15px] font-bold">{company.legalName || company.name} avtomobillar texnik holati</h2>
            <span className="absolute bottom-0 right-0">{dateRu(new Date())}</span>
          </div>
          <table className="w-full table-fixed border-collapse">
            <colgroup>{COLS.map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
            <thead><tr><th className={th}>№</th><th className={th}>№ tur</th><th className={th}>Avtomobil</th><th className={th}>Haydovchi F.I.Sh.</th><th className={th}>Tex holati</th><th className={th}>Sabab</th></tr></thead>
            <tbody>
              {sheet.rows.length === 0 && <tr><td colSpan={6} className="border border-black p-4 text-center">Texnika yo&apos;q — Transport bo&apos;limida qo&apos;shing</td></tr>}
              {sheet.rows.map((r) => <SheetRow key={r.id} r={r} canEdit={canEdit} />)}
              <tr className="text-[15px] font-bold">
                <td colSpan={3} className="pt-0.5 text-center">Jami</td>
                <td className="bg-[#FFFF99] px-1.5 py-0.5 text-right">Soz</td><td className="bg-[#FFFF99] text-center tabular">{sheet.ok}</td><td />
              </tr>
              <tr className="text-[15px] font-bold">
                <td colSpan={3} />
                <td className="bg-[#FFCC99] px-1.5 py-0.5 text-right">Nosoz</td><td className="bg-[#FFCC99] text-center tabular">{sheet.broken}</td><td />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {canEdit && (
        <div id="texnika" className="mt-5 scroll-mt-20 print:hidden">
          <Card>
            <CardHeader title={edit ? `Tahrirlash — ${edit.name}` : "Ro'yxatga texnika qo'shish"} info="Faqat Transport bo'limida yo'q texnika uchun: pritsep, yuklagich, avtokran, xizmat mashinasi. Pritsep o'z mashinasi ostida raqamsiz turadi." />
            <UnitForm key={edit?.id ?? "yangi"} edit={edit} vehicles={vehicles.map((v) => ({ id: v.id, label: `${plateText(v.plate)}${v.brand ? ` ${v.brand}` : ""}` }))} />
          </Card>
        </div>
      )}
    </div>
  );
}
