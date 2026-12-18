import { biContext, BiPage } from "../../shell";
import { requirePage } from "@/lib/page-guard";
import { finishedReport, monthBounds } from "@/lib/fin-report/sklad";
import { monthTitle, parseMonth } from "../../month-bar";
import { STOCK_DRILL_KINDS, stockDrill, type StockDrillKind } from "@/lib/stock-drill";
import { FinishedView, finishedTotalDrill } from "../sklad-view";
import { db } from "@/lib/db";
import { finishedUnitCosts } from "@/lib/bi/core";
import { yardMonth } from "@/lib/yard-month";
import { isoDate } from "@/lib/format";
import { Tabs } from "@/components/ui";
import { YardExcel } from "@/app/(app)/stock/products/new/yard-excel";
import { bruSalesMonth } from "@/lib/bru-sales";
import { BruSalesSummary } from "@/components/bru-sales-summary";
import { MonthBar } from "../../month-bar";
import { BetonView } from "./beton-view";

export const dynamic = "force-dynamic";

const BASE = "/bi-tahlil/ombor/tayyor-mahsulot";

const MONTHS = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"];
const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/**
 * Sukut — «Mahsulot 12» ko'rinishi (brigada bloklari × kun: Ishlab ch. / Chiqim / Qoldiq), Sklad → «Excel ko'rinish» bilan bir xil
 * ma'lumot (`yardMonth`), faqat ko'rish. `?kor=royxat` — mahsulotlar ro'yxati (oy boshi, brak, sotildi, qiymat, raqam manbasi).
 * `?kor=beton` — «Betonlar»: qaysi BRU qaysi kuni qancha beton sotgani (`lib/bru-sales.ts`).
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePage(BASE);
  const { sp, range } = await biContext(searchParams);
  const list = sp.kor === "royxat", beton = sp.kor === "beton";
  const ym = parseMonth(sp.oy);
  const tabs = (
    <Tabs current={beton ? "beton" : list ? "royxat" : "jadval"} items={[
      { key: "jadval", label: "Mahsulot 12 ko'rinish", href: `${BASE}?oy=${ym}` },
      { key: "royxat", label: "Ro'yxat", href: `${BASE}?oy=${ym}&kor=royxat` },
      { key: "beton", label: "Betonlar", href: `${BASE}?oy=${ym}&kor=beton` },
    ]} />
  );
  if (beton) {
    const [y, m] = ym.split("-").map(Number) as [number, number];
    const now = new Date();
    const today = ymOf(now) === ym ? now.getDate() : null;
    const { detail, summary } = await bruSalesMonth(ym);
    const days = new Date(y, m, 0).getDate();
    const label = MONTHS[m - 1].toLowerCase();
    const end = summary?.valid ? summary.throughDay : days;
    return (
      <BiPage title="Ombor" info="Betonlar: har BRU qaysi kuni qancha beton (m³) sotgani, marka bo'yicha. Manba — Logistika → Realizatsiya qatorlari («Ortilgan joy» = BRU nomi yoki Brigadalar kartasidagi «Boshqa nomlari»; TTN «Realizatsiyaga yozish» ham shu yerga tushadi) va zayavkada BRU tanlangan reyslar (TTN yozilgan yoki yetkazilgan). Bir jo'natma ikki marta sanalmaydi." tab="stock" range={range} period={false}>
        {tabs}
        <MonthBar base={BASE} month={ym} keep={{ kor: "beton" }} />
        {summary && <BruSalesSummary summary={summary} month={ym} />}
        {summary?.valid && <>
          <h2 className="mb-2 font-semibold">1–{end}-{label} · Kunlik sotuvlar</h2>
          <p className="mb-2 text-sm text-slate-600">BRU ko‘rsatilmagan hajm har bir kun va beton markasi bo‘yicha yuqoridagi ulushlarga mutanosib taqsimlandi. Asl TTNlar o‘zgarmadi.</p>
        </>}
        <BetonView brus={detail} last={end} today={today} />
        {summary?.valid && end < days && (summary.total.next > 0 || summary.total.later > 0) && <>
          <h2 className="mb-2 mt-6 font-semibold">{end + 1}{summary.total.later > 0 && `–${days}`}-{label} · Kunlik sotuvlar</h2>
          <BetonView brus={detail} first={end + 1} last={summary.total.later > 0 ? days : end + 1} today={today} />
        </>}
      </BiPage>
    );
  }
  if (!list) {
    const now = new Date(), curYm = ymOf(now);
    const month = ym > curYm ? curYm : ym;
    const warehouses = await db.warehouse.findMany({ where: { isActive: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true } });
    const wh = warehouses.find((w) => w.id === sp.ombor) ?? warehouses[0];
    const [y, m] = month.split("-").map(Number) as [number, number];
    const href = (o: { oy?: string; ombor?: string }) => `${BASE}?oy=${o.oy ?? month}${(o.ombor ?? wh?.id) ? `&ombor=${o.ombor ?? wh?.id}` : ""}`;
    const prev = ymOf(new Date(y, m - 2, 1)), next = ymOf(new Date(y, m, 1));
    const data = wh ? await yardMonth(month, wh.id, await finishedUnitCosts()) : { days: 0, blocks: [] };
    const today = isoDate(now);
    return (
      <BiPage title="Ombor" info="Tayyor mahsulot «Mahsulot 12» varag'i kabi: har brigada bo'yicha har kuni ishlab chiqarilgan, chiqim va qoldiq; oxirida oy jami, tannarx va sotuv qiymati. Ishlab ch. — topshiriq va «Qo'lda qo'shildi»; Chiqim — sotuv, brak, boshqa omborga ko'chirish. Bo'sh qatorlar sukut bo'yicha yashirin. Son kiritish — Sklad → Tayyor mahsulot qo'shish → Excel ko'rinish." tab="stock" range={range} period={false}>
        {tabs}
        {wh ? (
          <YardExcel ym={month} monthLabel={`${MONTHS[m - 1]} ${y}`} prevHref={href({ oy: prev })} nextHref={next <= curYm ? href({ oy: next }) : null}
            days={data.days} blocks={data.blocks} today={today} minDate={today}
            warehouses={warehouses.map((w) => ({ id: w.id, name: w.name, href: href({ ombor: w.id }) }))} warehouseId={wh.id}
            showPrices canReduce={false} readOnly />
        ) : <p className="text-sm text-slate-500">Faol sklad yo&apos;q</p>}
      </BiPage>
    );
  }
  const r = await finishedReport(ym);
  // Raqam manbasi: `drill` — ustun, `prod` — mahsulot yoki «jami» (jami / guruh jami qatori: mahsulotlar bo'yicha)
  const kind = STOCK_DRILL_KINDS.find((k) => k === sp.drill) as StockDrillKind | undefined;
  const drill = !kind || !sp.prod ? null
    : sp.prod === "jami" ? finishedTotalDrill(r, sp, BASE, kind)
    : await stockDrill({ productId: sp.prod, ...monthBounds(r.month), kind, period: monthTitle(r.month) });
  return (
    <BiPage title="Ombor" info="Tayyor mahsulot: oy boshi, ishlab chiqarilgan, jo'natilgan va qoldiq qiymati" tab="stock" range={range} period={false}>
      {tabs}
      <FinishedView r={r} sp={sp} base={BASE} drill={drill} />
    </BiPage>
  );
}
