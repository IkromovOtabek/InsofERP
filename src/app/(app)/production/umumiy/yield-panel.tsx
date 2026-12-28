import Link from "next/link";
import { X } from "lucide-react";
import type { YieldDetail, YieldPlace } from "@/lib/material-yield";
import { dateRu, fmtNum, pct, qty } from "@/lib/format";
import { fmtUnitTotals, unitLabel } from "@/lib/unit";
import { BackLink, Empty, Table, Td, Th, Tr } from "@/components/ui";
import { PlateText } from "@/components/ui/plate";
import { cn } from "@/lib/utils";

/** Samaradorlik: 90–110% — joyida, kam — xomashyo ortiqcha ketgan yoki hali turibdi, ko'p — chiqim yoki norma tekshirilsin. */
export function YieldPct({ value }: { value: number | null }) {
  if (value === null) return <span className="text-slate-400">—</span>;
  return <span className={cn("font-semibold", value < 70 ? "text-red-600" : value < 90 || value > 110 ? "text-amber-700" : "text-emerald-700")}>{pct(value, 0)}</span>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><div className="text-xs text-slate-500">{label}</div><div className="mt-0.5 font-semibold tabular text-slate-900">{children}</div></div>;
}

function Place({ p, unit, material, countHref }: { p: YieldPlace; unit: string; material: string; countHref?: string }) {
  const u = unitLabel(unit), val = (v: number) => `${fmtNum(v, 1)} ${u}`;
  const has = { made: p.products.some((x) => x.made > 0), open: p.products.some((x) => x.open > 0), issued: p.products.some((x) => x.fromIssued !== null), now: p.products.some((x) => x.fromNow !== null) };
  const cell = (v: number | null, un: string) => (v === null ? <span className="text-slate-400">—</span> : `${qty(v)} ${unitLabel(un)}`);
  return (
    <section>
      <h3 className="text-[15px] font-semibold text-slate-900">{p.name}</h3>
      <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {p.kind !== "sklad" && <><Fact label="Davrda berildi">{p.issued ? val(p.issued) : "—"}</Fact>
          <Fact label="Mahsulotga ketdi (norma)">{val(p.norm + p.forBrigades)}</Fact>
          <Fact label="Samaradorlik"><YieldPct value={p.pct} /></Fact></>}
        {p.now !== null && <Fact label="Hozir turibdi"><span className={cn(p.now < 0 && "text-red-600")}>{val(p.now)}</span></Fact>}
      </div>
      {p.kind === "bru" && p.forBrigades > 0 && <p className="mt-2 text-[13px] text-slate-600">Sotilgan betonga {val(p.norm)}, brigadalar mahsulotiga tayyor beton bo&apos;lib {val(p.forBrigades)} ketgan.</p>}
      {p.fromBru > 0 && <p className="mt-2 text-[13px] text-slate-600">{p.issued > 0 ? `Skladdan olgani yetmagan: ${val(p.fromBru)} qismi` : `Skladdan olmagan: ${val(p.fromBru)} hammasi`} BRU&apos;dan tayyor beton bo&apos;lib kelgan.</p>}
      {p.kind === "bru" && p.now !== null && !p.counted && <p className="mt-2 text-[13px] text-amber-700">«Hozir turibdi» taxminiy: BRU hali sanalmagan va brigadalarga berilgan beton ayirilmagan.{countHref && <> <Link href={countHref} className="font-medium underline underline-offset-2">Sanab kiritish</Link></>}</p>}
      {p.counted && <p className="mt-2 text-[13px] text-slate-600">Qoldiq {dateRu(p.counted)} dagi sanoqdan hisoblangan. Undan keyin brigadalarga berilgan beton ayirilmagan.</p>}

      {p.members.length > 0 && (
        <Table className="mt-3">
          <thead><tr><Th>Qaysi BRU</Th><Th right>Berildi</Th><Th right>Beton chiqdi</Th><Th right>Berilganidan chiqishi mumkin</Th><Th right>Sotilgan betonga ketdi</Th></tr></thead>
          <tbody>
            {p.members.map((m) => (
              <Tr key={m.name}>
                <Td className="font-medium">{m.name}</Td>
                <Td right>{m.issued ? val(m.issued) : <span className="text-slate-400">—</span>}</Td>
                <Td right>{m.concrete > 0 ? `${qty(m.concrete)} ${unitLabel("m3")}` : <span className="text-slate-400">—</span>}</Td>
                <Td right>{cell(m.possible, "m3")}</Td>
                <Td right>{m.pct === null ? <span className="text-slate-400">—</span> : pct(m.pct, 0)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {p.members.some((m) => m.pct !== null) && <p className="mt-1.5 text-xs text-slate-500">Foizga brigadalar mahsulotiga ketgan beton va qaysi BRU&apos;dan ekani yozilmagan beton kirmagan, ular faqat umumiy samaradorlikda.</p>}

      {p.products.length > 0 && (
        <Table className="mt-3">
          <thead><tr><Th>Mahsulot</Th><Th right>1 birlikka ketadi</Th>{has.made && <Th right>{p.kind === "sklad" ? "Davrda chiqdi (jami)" : "Davrda chiqdi"}</Th>}{has.open && <Th right>Topshiriqda qoldi</Th>}{has.issued && <Th right>Berilganidan chiqadi</Th>}{has.now && <><Th right>{p.viaBru ? "BRU qoldig'idan chiqadi" : "Qoldiqdan chiqadi"}</Th><Th right>Hamma xomashyo bilan</Th></>}</tr></thead>
          <tbody>
            {p.products.map((x) => (
              <Tr key={x.id}>
                <Td className="font-medium">{x.name}</Td>
                <Td right className="text-slate-500">{fmtNum(x.per, 3)} {u}</Td>
                {has.made && <Td right>{x.made > 0 ? cell(x.made, x.unit) : <span className="text-slate-400">—</span>}</Td>}
                {has.open && <Td right>{x.open > 0 ? cell(x.open, x.unit) : <span className="text-slate-400">—</span>}</Td>}
                {has.issued && <Td right className="font-semibold">{cell(x.fromIssued, x.unit)}</Td>}
                {has.now && <><Td right className="font-semibold">{cell(x.fromNow, x.unit)}</Td><Td right>{x.full ? <>{cell(x.full.qty, x.unit)}{x.full.by !== material && <span className="block text-xs text-slate-500">cheklaydi: {x.full.by}</span>}</> : "—"}</Td></>}
              </Tr>
            ))}
            {p.more > 0 && <Tr><Td colSpan={8} className="text-xs text-slate-500">Yana {p.more} xil mahsulot</Td></Tr>}
          </tbody>
        </Table>
      )}
      {p.products.length > 1 && (has.issued || has.now) && <p className="mt-1.5 text-xs text-slate-500">Har qator — xomashyoning hammasi faqat shu mahsulotga ishlatilsa. Qatorlar qo&apos;shilmaydi.</p>}
    </section>
  );
}

/**
 * Xomashyo bosilganda: qaysi BRU / brigadada undan nima chiqqan va nechta chiqishi mumkin (`lib/material-yield.ts`).
 * Holat URL'da (`?xomashyo=`), server chizadi — `DrillPanel` bilan bir xil naqsh.
 */
export function YieldPanel({ d, period, closeHref, countHref }: { d: YieldDetail; period: string; closeHref: string; countHref?: string }) {
  const u = unitLabel(d.unit);
  return (
    <div className="fixed inset-0 z-50 print:hidden" role="dialog" aria-modal="true" aria-label={`${d.name} — nima chiqishi mumkin`}>
      <Link href={closeHref} scroll={false} aria-label="Yopish" className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" />
      <aside className="absolute inset-y-0 right-0 flex w-[min(60rem,100vw)] flex-col bg-white shadow-(--shadow-pop) animate-fade-up">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 flex-1">
            <BackLink href={closeHref} scroll={false} className="mb-3" />
            <div className="text-xs text-slate-500">{period}</div>
            <h2 className="mt-1 text-[17px] font-bold leading-snug text-slate-900">{d.name}: qayerda nima chiqdi va nechta chiqishi mumkin</h2>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Fact label="Chiqim (davr)">{fmtNum(d.issued, 1)} {u}</Fact>
              <Fact label="Ishlab chiqarildi">{d.made.length ? fmtUnitTotals(d.made) : "—"}</Fact>
              <Fact label="Chiqishi mumkin edi">{d.possible.length ? fmtUnitTotals(d.possible) : "—"}</Fact>
              <Fact label="Samaradorlik"><YieldPct value={d.pct} /></Fact>
            </div>
          </div>
          <Link href={closeHref} scroll={false} aria-label="Yopish" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"><X size={20} /></Link>
        </div>

        <div className="flex-1 space-y-7 overflow-y-auto px-5 py-4">
          {d.norm === null && <p className="text-[13px] text-amber-700">Bu xomashyo birorta faol retseptda yo&apos;q, shuning uchun undan nechta mahsulot chiqishini hisoblab bo&apos;lmaydi. Mahsulot retseptiga qo&apos;shilsa, hisob o&apos;zi chiqadi.</p>}
          {d.pct !== null && d.pct > 110 && <p className="text-[13px] text-amber-700">Chiqarilgan mahsulotga {fmtNum(d.norm!, 1)} {u} kerak edi, chiqim esa {fmtNum(d.issued, 1)} {u} yozilgan. Chiqim to&apos;liq kiritilmagan, oldingi qoldiq ishlatilgan yoki retsept normasi katta.</p>}
          {d.norm !== null && d.noRecipe.kinds > 0 && <p className="text-[13px] text-amber-700">Retsepti yo&apos;q {d.noRecipe.kinds} xil mahsulot ({fmtUnitTotals(d.noRecipe.units)}) hisobga kirmagan, haqiqiy samaradorlik yuqoriroq bo&apos;lishi mumkin.</p>}
          {d.places.length === 0 && d.others.length === 0 && <Empty text="Bu davrda chiqim ham, ishlab chiqarish ham yo'q" />}
          {d.places.map((p) => <Place key={p.key} p={p} unit={d.unit} material={d.name} countHref={countHref} />)}
          {d.others.length > 0 && (
            <section>
              <h3 className="text-[15px] font-semibold text-slate-900">Boshqa joylar</h3>
              <p className="mt-1 text-[13px] text-slate-600">Bu joylarda ishlab chiqarish yozilmaydi, nimaga ketgani noma&apos;lum.</p>
              <Table className="mt-3">
                <thead><tr><Th>Joy</Th><Th right>Davrda berildi</Th></tr></thead>
                <tbody>{d.others.map((x, i) => <Tr key={i}><Td className="font-medium"><PlateText text={x.name} /></Td><Td right>{fmtNum(x.issued, 1)} {u}</Td></Tr>)}</tbody>
              </Table>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
