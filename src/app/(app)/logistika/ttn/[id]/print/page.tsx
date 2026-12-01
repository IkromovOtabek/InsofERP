import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { getCompany } from "@/lib/company";
import { publicOrigin } from "@/lib/public-url";
import { dateRu, fmtNum } from "@/lib/format";
import { PrintButton } from "@/components/print-button";
import { BackLink } from "@/components/ui";

const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);

/** TTN chop etish — jadvaldagi «🖨 PDF / chop etish»: narxlarsiz, QR — ERPdagi yuk xati kartasi. */
export default async function TtnPrint({ params }: { params: Promise<{ id: string }> }) {
  await requirePage("/logistika/ttn");
  const { id } = await params;
  const [w, company, { origin }] = await Promise.all([
    db.waybill.findUnique({ where: { id }, include: { lines: { orderBy: { pos: "asc" } } } }),
    getCompany(), publicOrigin(),
  ]);
  if (!w) notFound();
  const qr = await QRCode.toString(`${origin}/logistika/ttn/${w.id}`, { type: "svg", margin: 1, width: 110, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
  const rows = [...w.lines.map((l) => ({ name: l.productName, unit: unitShort(l.unit), qty: fmtNum(Number(l.qty), 3), note: l.note ?? "" }))];
  while (rows.length < 9) rows.push({ name: "", unit: "", qty: "", note: "" });
  const units = [...new Set(w.lines.map((l) => l.unit))];
  const total = w.lines.reduce((s, l) => s + Number(l.qty), 0);
  const cell = "border border-black px-2 py-1";
  const head = [["Sana:", dateRu(w.date)], ["Kimga:", w.customerName], ["Ortish joyi:", w.loadPlace ?? ""], ["Tushirish joyi:", w.destination ?? ""], ["Avtomashina:", w.vehicle ?? ""], ["Haydovchi:", w.driverName ?? ""]];
  return (
    <div className="paper mx-auto max-w-[210mm] bg-white p-8 text-[13px] leading-snug text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 portrait; margin: 12mm } aside, nav, header { display: none } body { background: #fff } }`}</style>
      <div className="mb-4 flex items-center justify-between gap-3 print:hidden">
        <BackLink href={`/logistika/ttn/${w.id}`} label={`TTN №${w.no}`} />
        <PrintButton />
      </div>
      {w.status === "CANCELLED" && <div className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-[11px] text-red-800 print:hidden">Diqqat: yuk xati <b>bekor qilingan</b>.</div>}
      <div className="flex items-start justify-between gap-6">
        <div className="flex-1 space-y-1.5">
          <div className="text-right text-[20px] font-bold">Transport yuk xati № {w.no}</div>
          {head.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[8rem_1fr] gap-2"><span className="font-bold">{k}</span><span className="border-b border-black/40 font-semibold">{v}</span></div>
          ))}
        </div>
        <div className="w-[120px] shrink-0 text-center">
          <div className="mb-1 font-bold">&quot;{company.legalName || company.name}&quot;</div>
          <div dangerouslySetInnerHTML={{ __html: qr }} />
        </div>
      </div>
      <table className="mt-5 w-full border-collapse">
        <thead>
          <tr className="font-bold"><th className={`${cell} w-10`}>№</th><th className={cell}>Yuk nomi</th><th className={`${cell} w-16`} /><th className={`${cell} w-24`}>Miqdori</th><th className={cell}>Izoh</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="h-7"><td className={`${cell} text-center font-bold`}>{i + 1}</td><td className={`${cell} font-semibold`}>{r.name}</td><td className={`${cell} text-center`}>{r.unit}</td><td className={`${cell} text-right font-semibold`}>{r.qty}</td><td className={cell}>{r.note}</td></tr>
          ))}
          <tr className="font-bold">
            <td className={`${cell} text-right`} colSpan={2}>Jami:</td>
            <td className={`${cell} text-center`}>{units.length === 1 ? unitShort(units[0]!) : ""}</td>
            <td className={`${cell} text-right`}>{units.length === 1 ? fmtNum(total, 3) : ""}</td>
            <td className={cell} />
          </tr>
        </tbody>
      </table>
      <div className="mt-8 grid grid-cols-3 gap-8">
        {[["Sotuv operatori:", w.seller ?? ""], ["Haydovchi:", w.driverName ?? ""], ["Qabul qildi:", ""]].map(([k, v]) => (
          <div key={k}><div className="font-bold">{k}</div><div className="mt-8 border-b border-black" /><div className="mt-1">{v}</div></div>
        ))}
      </div>
    </div>
  );
}
