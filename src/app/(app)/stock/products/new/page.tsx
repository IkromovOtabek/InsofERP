import { db } from "@/lib/db";
import { productCatalog } from "@/lib/product-catalog";
import { canEditProducts } from "@/lib/catalog";
import { canDo } from "@/lib/permissions";
import { requireRoles } from "@/lib/page-guard";
import { LinkButton, PageHeader, Tabs } from "@/components/ui";
import { FileSpreadsheet, ListPlus } from "lucide-react";
import { canSeePrixod } from "@/lib/stock-journal-access";
import { finishedUnitCosts } from "@/lib/bi/core";
import { yardMonth } from "@/lib/yard-month";
import { YardExcel } from "./yard-excel";
import { isoDate } from "@/lib/format";
import { ISSUE_BACK_DAYS } from "@/lib/stock-issue";
import { brigadeLabel } from "@/lib/issue-target";
import { AddForm } from "./add-form";
import { ReduceForm } from "./reduce-form";
import { DefectForm } from "./defect-form";
import { DEFECT_REASONS } from "@/lib/production-day";

/**
 * Sklad → Tayyor mahsulot qo'shish. Mahsulot zayavkadagi bilan bir xil 1C uslubidagi
 * spravochnikdan tanlanadi (papkalar, qidiruv, yangi mahsulot qo'shish) — shuning uchun
 * zayavkada ochilgan mahsulot shu yerda ham darrov ko'rinadi.
 * Beton (m³) hovlida saqlanmaydi, shuning uchun ro'yxatga tushmaydi.
 * Bir formada bir nechta qator va sana: kirim tanlangan kunga yoziladi (bugun yoki o'tgan 31 kun).
 */
const MONTHS = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"];
const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/** `?korinish=excel` — «Mahsulot 12» varag'i kabi oy matritsasi (`yard-excel.tsx`), `&oy=YYYY-MM&ombor=<id>` */
export default async function AddStockPage({ searchParams }: { searchParams: Promise<{ korinish?: string; oy?: string; ombor?: string; amal?: string }> }) {
  const sp = await searchParams;
  const excel = sp.korinish === "excel";
  const s = await requireRoles(["WAREHOUSE", "PRODUCTION"], { module: "stock", actions: ["products"] });
  const [catalog, warehouses, brigades] = await Promise.all([
    productCatalog({ pieceOnly: true }), // hamma joyda bir xil ro'yxat; beton (m³) hovlida saqlanmaydi
    db.warehouse.findMany({ where: { isActive: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    db.brigade.findMany({ where: { isActive: true, isBru: false }, orderBy: { name: "asc" }, select: { id: true, name: true, leader: { select: { fullName: true } } } }),
  ]);
  // Sana chegaralari server vaqti bilan (brauzer soati boshqa bo'lsa ham bir xil)
  const today = new Date();
  const min = new Date(today); min.setDate(min.getDate() - ISSUE_BACK_DAYS);
  const toggle = excel
    ? <LinkButton href="/stock/products/new" variant="secondary"><ListPlus size={16} /> Oddiy forma</LinkButton>
    : <LinkButton href="/stock/products/new?korinish=excel" variant="secondary"><FileSpreadsheet size={16} /> Excel ko&apos;rinish</LinkButton>;
  const canReduce = canDo(s, "stock", "yard_edit");
  const reduce = canReduce && sp.amal === "kamaytirish";
  const brak = sp.amal === "brak";
  if (excel) {
    const curYm = ymOf(today);
    const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.oy ?? "") && sp.oy! <= curYm ? sp.oy! : curYm;
    const wh = warehouses.find((w) => w.id === sp.ombor) ?? warehouses[0];
    const showPrices = canSeePrixod(s);
    const [y, m] = ym.split("-").map(Number);
    const href = (o: { oy?: string; ombor?: string }) => `/stock/products/new?korinish=excel&oy=${o.oy ?? ym}${(o.ombor ?? wh?.id) ? `&ombor=${o.ombor ?? wh?.id}` : ""}`;
    const prev = ymOf(new Date(y, m - 2, 1)), next = ymOf(new Date(y, m, 1));
    const data = wh ? await yardMonth(ym, wh.id, showPrices ? await finishedUnitCosts() : undefined) : { days: 0, blocks: [] };
    return (
      <div>
        <PageHeader back={{ href: "/stock?tab=balance&bolim=hovli", label: "Tayyor mahsulotlar" }} title="Tayyor mahsulot qo'shish" action={toggle}
          info="Excel ko'rinish — «Mahsulot» varag'i kabi: brigada bloklari, har kunda Ishlab ch. / Chiqim / Qoldiq, oxirida oy jami. Bugun va o'tgan 31 kundagi «Ishlab ch.» katagiga son yozib «Saqlash» bosing: oshgan farq brigada omboriga kirim bo'ladi (xomashyo retsept bo'yicha sarflanadi, brigada varag'iga tushadi). «Brak» katagi — o'sha kuni aniqlangan brak: brigada omboridan chiqadi va oyligidan ushlanadi (sabab yuqorida tanlanadi). Chiqim — reys, ko'chirish va boshqa harakatlar. Kamaytirish, 0 qilish yoki katakni bo'shatish — faqat direktor (Ruxsatlar: «kirim/chiqim yozuvini tahrirlash»): qo'lda kiritilgan kirim kamayadi yoki o'chadi, xomashyo sarfi qaytadi." />
        {wh ? (
          <YardExcel ym={ym} monthLabel={`${MONTHS[m - 1]} ${y}`} prevHref={href({ oy: prev })} nextHref={next <= curYm ? href({ oy: next }) : null}
            days={data.days} blocks={data.blocks} today={isoDate(today)} minDate={isoDate(min)}
            warehouses={warehouses.map((w) => ({ id: w.id, name: w.name, href: href({ ombor: w.id }) }))} warehouseId={wh.id}
            products={catalog.products} groups={catalog.groups}
            canCreateProduct={canEditProducts(s.role) ? true : canDo(s, "stock", "products") ? "add" : false}
            showPrices={showPrices} canReduce={canReduce} reasons={DEFECT_REASONS} />
        ) : <p className="text-sm text-slate-500">Faol sklad yo&apos;q</p>}
      </div>
    );
  }
  return (
    <div>
      <PageHeader back={{ href: "/stock?tab=balance&bolim=hovli", label: "Tayyor mahsulotlar" }} title="Tayyor mahsulot qo'shish" action={toggle} info="Brigada ishlab chiqargan dona mahsulotni kiritish: sana, har qatorda qaysi brigada va nechta. Brigada tanlangan qator shu brigada omboriga kirim bo'ladi, xomashyo retsept bo'yicha brigada qo'lidan sarflanadi (yetmasa skladdan avtomatik beriladi) va Ish haqi → Tabel → brigada varag'iga o'sha kunning soni bo'lib avtomatik tushadi (oylik shundan hisoblanadi). «Shundan brak» — miqdor ichidan nechtasi brak chiqqani: hovliga yaroqlisi qoladi, brak summasi (soni × sotuv narxi) brigada oyligidan ushlanadi. «Umumiy hovli» — faqat skladga, varaqqa tushmaydi. Bitta mahsulotni bir nechta brigadaga bo'lish — qatordagi «bo'lish» tugmasi." />
      <Tabs className="mb-4" current={reduce ? "kamaytirish" : brak ? "brak" : "qoshish"} items={[
        { key: "qoshish", label: "Qo'shish", href: "/stock/products/new" },
        { key: "brak", label: "Brak", href: "/stock/products/new?amal=brak" },
        ...(canReduce ? [{ key: "kamaytirish", label: "Kamaytirish / o'chirish", href: "/stock/products/new?amal=kamaytirish" }] : []),
      ]} />
      {brak ? (
        <DefectForm products={catalog.products} groups={catalog.groups} reasons={DEFECT_REASONS} today={isoDate(today)} minDate={isoDate(min)}
          brigades={brigades.map((b) => ({ id: b.id, name: brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }) }))} />
      ) : reduce ? (
        <ReduceForm products={catalog.products} groups={catalog.groups} warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
          brigades={brigades.map((b) => ({ id: b.id, name: brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }) }))} today={isoDate(today)} />
      ) : (
      <AddForm
        clientToken={crypto.randomUUID()}
        reasons={DEFECT_REASONS}
        products={catalog.products}
        groups={catalog.groups}
        // Qator qo'shish ruxsati (`stock.products`) «Yangi mahsulot» va «Nomini tahrirlash»ni ham beradi;
        // tanlagichdagi o'chirish/Excel/birlashtirish — avvalgidek faqat spravochnik rollarida
        canCreateProduct={canEditProducts(s.role) ? true : canDo(s, "stock", "products") ? "add" : false}
        warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
        brigades={brigades.map((b) => ({ id: b.id, name: brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }) }))}
        today={isoDate(today)}
        minDate={isoDate(min)}
      />
      )}
    </div>
  );
}
