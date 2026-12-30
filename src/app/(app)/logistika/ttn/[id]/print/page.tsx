import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { getCompany } from "@/lib/company";
import { publicOrigin } from "@/lib/public-url";
import { waybillPublicPath } from "@/lib/waybill-qr";
import { waybillNoText } from "@/lib/waybill-no";
import { dateRu, fmtNum } from "@/lib/format";
import { PrintButton } from "@/components/print-button";
import { BackLink } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";

const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);

/**
 * TTN chop etish — jadvaldagi «🖨 PDF / chop etish»: narxlarsiz, bitta A4 varaqda ikki nusxa ustma-ust (biri mijozga, biri
 * zavodda qoladi; o'rtada qirqish chizig'i). Qobiq chekkalari olib tashlanadi, har nusxa yarim varaq (~133 mm). Qator 7 dan
 * ko'p bo'lsa nusxalar sig'maydi — har biri alohida varaqda. QR — ommaviy `/yx/<id>?k=` tekshiruv sahifasi.
 */
export default async function TtnPrint({ params }: { params: Promise<{ id: string }> }) {
  await requirePage("/logistika/ttn");
  const { id } = await params;
  const [w, company, { origin, fromEnv }] = await Promise.all([
    db.waybill.findUnique({ where: { id }, include: { lines: { orderBy: { pos: "asc" } } } }),
    getCompany(), publicOrigin(),
  ]);
  if (!w) notFound();
  const qr = await QRCode.toString(`${origin}${waybillPublicPath(w.id)}`, { type: "svg", margin: 1, width: 92, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
  const twoUp = w.lines.length <= 7; // muhr to'rtburchagi bilan yarim varaqqa 7 qatorgacha sig'adi
  const rows = [...w.lines.map((l) => ({ name: l.productName, unit: unitShort(l.unit), qty: fmtNum(Number(l.qty), 3), note: l.note ?? "" }))];
  while (rows.length < 6) rows.push({ name: "", unit: "", qty: "", note: "" });
  const units = [...new Set(w.lines.map((l) => l.unit))];
  const totals = units.map((u) => `${fmtNum(w.lines.filter((l) => l.unit === u).reduce((a, l) => a + Number(l.qty), 0), 3)} ${unitShort(u)}`).join(" · ");
  const cell = "border border-black px-1.5 py-0.5";
  const head = [["Sana:", dateRu(w.date)], ["Kimga:", w.customerName], ["Ortish joyi:", w.loadPlace ?? ""], ["Tushirish joyi:", w.destination ?? ""], ["Avtomashina:", w.vehicle ?? ""], ["Haydovchi:", w.driverName ?? ""]];

  const copy = (n: number) => (
    <section className={`ttn-copy flex flex-col ${twoUp ? "h-[133mm]" : ""} overflow-hidden`}>
      <div className="flex items-start justify-between gap-5">
        <div className="flex-1 space-y-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[10px] text-slate-600">{n}-nusxa</span>
            <span className="text-[18px] font-bold">Transport yuk xati № {waybillNoText(w)}</span>
          </div>
          {head.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[7rem_1fr] gap-2"><span className="font-bold">{k}</span><span className="border-b border-black/40 font-semibold">{k === "Avtomashina:" ? <PlateNo plate={v} /> : v}</span></div>
          ))}
        </div>
        <div className="w-[100px] shrink-0 text-center">
          <div className="mb-1 text-[11px] font-bold leading-tight">&quot;{company.legalName || company.name}&quot;</div>
          <div dangerouslySetInnerHTML={{ __html: qr }} />
        </div>
      </div>
      <table className="mt-3 w-full border-collapse">
        <thead>
          <tr className="font-bold"><th className={`${cell} w-8`}>№</th><th className={cell}>Yuk nomi</th><th className={`${cell} w-12`} /><th className={`${cell} w-20`}>Miqdori</th><th className={cell}>Izoh</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="h-[5.6mm]"><td className={`${cell} text-center font-bold`}>{i + 1}</td><td className={`${cell} font-semibold`}>{r.name}</td><td className={`${cell} text-center`}>{r.unit}</td><td className={`${cell} text-right font-semibold`}>{r.qty}</td><td className={cell}>{r.note}</td></tr>
          ))}
          <tr className="font-bold">
            <td className={`${cell} text-right`} colSpan={2}>Jami:</td>
            <td className={`${cell} text-right`} colSpan={2}>{totals}</td>
            <td className={cell} />
          </tr>
        </tbody>
      </table>
      <div className="mt-auto grid grid-cols-[1fr_1fr_1fr_45mm] items-end gap-5 pt-3">
        {[["Sotuv operatori:", w.seller ?? ""], ["Haydovchi:", w.driverName ?? ""], ["Qabul qildi:", ""]].map(([k, v]) => (
          <div key={k}><div className="font-bold">{k}</div><div className="mt-5 border-b border-black" /><div className="mt-0.5 min-h-[1.2em]">{v}</div></div>
        ))}
        {/* Muhr uchun joy — to'rtburchak */}
        <div className="flex h-[24mm] items-end justify-center border border-black pb-0.5 text-[9px] text-slate-500">M.O&apos;. (muhr o&apos;rni)</div>
      </div>
    </section>
  );

  return (
    <div className="overflow-x-auto print:overflow-visible">
    <div className="paper mx-auto w-[210mm] bg-white p-[10mm] text-[12px] leading-snug text-black [print-color-adjust:exact] print:w-auto print:p-0">
      <style>{`@media print {
  @page { size: A4 portrait; margin: 10mm }
  aside, nav, header { display: none }
  body { background: #fff }
  :has(> .app-main), .app-main, .app-main > div { padding: 0 !important; margin: 0 !important; max-width: none !important; min-height: 0 !important }
  .paper { box-shadow: none !important; width: 190mm !important; margin: 0 !important; padding: 0 !important }
  .ttn-copy { break-inside: avoid }
  .ttn-break { break-after: page }
}`}</style>
      <div className="mb-4 flex items-center justify-between gap-3 print:hidden">
        <BackLink href={`/logistika/ttn/${w.id}`} label={`TTN №${waybillNoText(w)}`} />
        <PrintButton />
      </div>
      {!fromEnv && <div className="mb-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 print:hidden">QR havolasi <b>{origin}</b> ga ishora qiladi — telefon ocha olmasligi mumkin.</div>}
      {w.status === "CANCELLED" && <div className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-[11px] text-red-800 print:hidden">Diqqat: yuk xati <b>bekor qilingan</b>.</div>}
      {!twoUp && <div className="mb-3 rounded border border-slate-300 bg-slate-50 px-3 py-2 text-[11px] text-slate-700 print:hidden">Qatorlar ko&apos;p — ikki nusxa bitta varaqqa sig&apos;maydi, har biri alohida varaqda chiqadi.</div>}
      {copy(1)}
      {/* Qirqish chizig'i — ikki nusxa orasida */}
      <div className={twoUp ? "my-[3mm] flex items-center gap-2 text-[9px] text-slate-500" : "ttn-break my-4 border-t border-dashed border-slate-400 print:my-0 print:border-0"}>
        {twoUp && <><span className="flex-1 border-t border-dashed border-slate-500" /><span>qirqish chizig&apos;i</span><span className="flex-1 border-t border-dashed border-slate-500" /></>}
      </div>
      {copy(2)}
    </div>
    </div>
  );
}
