import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { FileSpreadsheet, LayoutTemplate } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { blacklistedIds, customersCredit, customersHistory, contractedIds, defaultCreditLimit } from "@/lib/finance";
import { stockSnapshot } from "@/lib/stock";
import { brigadeStockFor } from "@/lib/brigade-stock-source";
import { PageHeader, Tabs } from "@/components/ui";
import { StockSnapshotCard } from "@/components/stock-snapshot";
import { BLOCK_ORDER } from "@/lib/site-blocks";
import { activeBrus, activeLoadBrigades } from "@/lib/brigades";
import { OrderForm, type CustomerOpt, type OrderPrefill, type ProductStock } from "../order-form";
import { STOCK_ORDER_ROLES } from "@/lib/stock-orders";
import { canDo, writeScripts } from "@/lib/permissions";
import { unitLabel } from "@/lib/unit";
import { OrderGrid, RememberView, type GridCustomer, type GridExisting } from "../order-grid";
import { orderDaySheet, type PayGroupKey } from "@/lib/order-day-sheet";
import { isoDate } from "@/lib/format";

/** Tanlangan ko'rinish (tizim / excel) — keyingi «Yangi zayavka» shu bilan ochiladi */
const ORDER_VIEW_COOKIE = "zayavka_view";
import { geoSearchEnabled } from "@/lib/geo";
import { CONTRACT_ACCEPT } from "@/lib/uploads";
import { productCatalog } from "@/lib/product-catalog";
import { productCreateLevel } from "@/lib/catalog";
import { getCompany } from "@/lib/company";
import { OFFER_DEFAULT_INTRO } from "@/lib/offers";
import { PrintHeaderArt, brandTitle } from "@/components/print-header-art";

/** Blanka sarlavhasi — chop etiladigan zayavka (`orders/[id]/print`) bilan bir xil: nom, kran-bino rasmi, rekvizitlar. */
async function DocHeader() {
  const c = await getCompany();
  const phones = [c.phone, c.phone2].filter(Boolean) as string[];
  const intro = c.offerIntro ?? OFFER_DEFAULT_INTRO;
  return (
    <div>
      <div className="text-center font-serif italic text-[#2f6fc9]">
        <div className="text-[30px] font-bold leading-none tracking-wide">{brandTitle(c)}</div>
        <div className="mt-1 text-[17px] font-semibold">Temir-beton mahsulotlari</div>
      </div>
      <div className="mt-2 grid grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <PrintHeaderArt className="mx-auto h-auto w-full max-w-[300px]" />
        <div className="text-center font-serif text-[13px] italic leading-relaxed text-slate-900">
          {c.address && <div>{c.address}</div>}
          {c.bankAccount && <div>H/r № {c.bankAccount}</div>}
          {c.bankName && <div>{c.bankName}</div>}
          <div className="flex flex-wrap justify-center gap-x-4">
            {c.mfo && <span>MFO: {c.mfo}</span>}
            {c.inn && <span>INN: {c.inn}</span>}
            {c.oked && <span>OKED: {c.oked}</span>}
          </div>
          {c.vatRegNo && <div>QQS ro&apos;yxat № {c.vatRegNo}</div>}
          {phones.map((ph) => <div key={ph}>Telefon: {ph}</div>)}
        </div>
      </div>
      {intro && <p className="mx-auto mt-3 max-w-[70ch] border-t-2 border-slate-900 pt-2 text-center font-serif text-xs italic leading-relaxed text-slate-600">{intro}</p>}
    </div>
  );
}

/**
 * Yangi zayavka — mijoz uchun sotuv formasi (narx, to'lov, shartnoma, yetkazish).
 * Sklad (zaxira) zayavkasi bu yerdan olindi: u Ishlab chiqarish → «Skladga zayavka» da (`/production/sklad`),
 * eski `?tur=sklad` havolasi va sotuv ruxsati yo'q xodim (ishlab chiqarish, sklad) o'sha yerga yo'naltiriladi.
 */
export default async function NewOrder({ searchParams }: { searchParams: Promise<{ customer?: string; site?: string; tur?: string; lead?: string; amo?: string; view?: string; sana?: string; crm?: string }> }) {
  // Direktor "create" yoki "stock" ruxsatini bergan xodim ham kiradi (rol ro'yxatida bo'lmasa ham)
  const s = await requireRoles([...STOCK_ORDER_ROLES], { module: "orders", actions: ["create", "stock"] });
  const { customer: customerParam, site: siteParam, tur, lead: leadId, amo: amoId, view: viewParam, sana, crm: crmId } = await searchParams;
  const canSale = canDo(s, "orders", "create");
  if (tur === "sklad" || !canSale) redirect("/production/sklad");

  // «Excel ko'rinish» (ruxsat: orders → excel) — tanlangan ko'rinish cookie'da eslab qolinadi; mijoz/ariza/amoCRM'dan
  // ochilgan zayavka doim tizim ko'rinishida (u yerdagi to'ldirishlar Excel varag'ida yo'q)
  const canExcel = canDo(s, "orders", "excel");
  const fromLink = !!(customerParam || siteParam || leadId || amoId);
  const view = viewParam ?? (fromLink ? "tizim" : (await cookies()).get(ORDER_VIEW_COOKIE)?.value);
  const excel = canExcel && view === "excel";
  const keep = new URLSearchParams(Object.entries({ customer: customerParam, site: siteParam, lead: leadId, amo: amoId, crm: crmId }).filter((e): e is [string, string] => !!e[1]));
  const viewTabs = canExcel ? (
    <Tabs className="mb-0" current={excel ? "excel" : "tizim"} items={[
      { key: "tizim", label: "Tizim ko'rinish", icon: LayoutTemplate, href: `/orders/new?${new URLSearchParams([...keep, ["view", "tizim"]])}` },
      { key: "excel", label: "Excel ko'rinish", icon: FileSpreadsheet, href: "/orders/new?view=excel" },
    ]} />
  ) : undefined;

  if (excel) {
    // Varaq sanasi (`?sana=YYYY-MM-DD`, sukut — ertaga): shu kunga olingan barcha zayavkalar varaq tepasida ko'rinadi
    const day = sana && /^\d{4}-\d{2}-\d{2}$/.test(sana) && isoDate(new Date(`${sana}T00:00:00`)) === sana ? sana : isoDate(new Date(Date.now() + 86_400_000));
    const [products, customers, black, sheet, brigadeStock] = await Promise.all([
      db.product.findMany({ where: { isActive: true }, orderBy: [{ name: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true, unit: true, price: true } }),
      db.customer.findMany({
        where: { isActive: true, isInternal: false }, orderBy: { name: "asc" },
        select: {
          id: true, name: true, aliases: true, phone: true,
          sites: { where: { isActive: true }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, address: true, lat: true, lng: true, blocks: { where: { isActive: true }, orderBy: BLOCK_ORDER, select: { name: true } } } },
        },
      }),
      blacklistedIds(), // «limit yo'q» belgisi — bunday mijozga «Qarzga» zayavka ochilmaydi
      orderDaySheet(new Date(`${day}T00:00:00`)), // kunlik «Realizatsiya zayavkasi» bilan bir xil hisob
      brigadeStockFor(), // «Brigadadan olish» — dona mahsulot brigada omborlarida qancha erkin
    ]);
    const SEC: Record<PayGroupKey, keyof GridExisting> = { BANK: "bank", CASH: "cash", DEBT: "credit" };
    const existing: GridExisting = { bank: [], cash: [], credit: [] };
    for (const g of sheet.groups) existing[SEC[g.key]] = g.rows;
    const opts: GridCustomer[] = customers.map((c) => ({
      id: c.id, name: c.name, aliases: c.aliases, phone: c.phone, blacklisted: black.has(c.id),
      sites: c.sites.map(({ blocks, ...x }) => ({ ...x, blocks: blocks.map((b) => b.name) })),
    }));
    return (
      <div>
        <RememberView cookie={ORDER_VIEW_COOKIE} view="excel" />
        <PageHeader back={{ href: "/orders", label: "Zayavkalar" }} title="Yangi zayavka" action={viewTabs}
          info="Excel ko'rinish: tanlangan kunga olingan barcha zayavkalar va yangi qatorlar — perechisleniye, naqd va qarzga bo'limlari. Saqlangach har biri qoralama bo'ladi, sotuv qabul qiladi." />
        <OrderGrid day={day} existing={existing} orderCount={sheet.orderCount} customers={opts} scripts={writeScripts(s)} geoSearch={geoSearchEnabled()} brigadeStock={brigadeStock} brus={await activeBrus()}
          products={products.map((p) => ({ id: p.id, code: p.code, name: p.name, unit: unitLabel(p.unit), price: Number(p.price) }))} />
      </div>
    );
  }

  const [catalog, stock, brigadeStock, lead, amoDeal, crmContact] = await Promise.all([
    productCatalog(), // hamma joyda bir xil mahsulot ro'yxati
    stockSnapshot(),
    brigadeStockFor(), // «Brigadadan olish»: dona mahsulot brigada omborlarida qancha erkin turibdi
    // Sayt arizasidan ochilgan zayavka: mahsulot, hajm va manzil arizadan olinadi
    leadId ? db.lead.findUnique({ where: { id: leadId }, select: { productId: true, qty: true, address: true, message: true, customerId: true } }) : null,
    // amoCRM kelishuvidan: mijoz, manzil va sdelka nomi; zayavka sdelkaga bog'lanadi (`lib/amocrm/sync.ts`)
    amoId ? db.amoDeal.findFirst({ where: { id: amoId, state: { in: ["READY", "ORDERED", "IN_AMO"] } }, select: { id: true, name: true, amoLeadId: true, address: true, customerId: true, lead: { select: { productId: true, qty: true } } } }) : null,
    // CRM «Zayafka oldim» aloqasidan: zayavka shu aloqaga bog'lanadi, izohga aloqa ma'lumoti
    crmId && customerParam ? db.crmContact.findFirst({ where: { id: crmId, customerId: customerParam, cancelledAt: null }, select: { id: true, note: true, objectName: true, objectArea: true, product: { select: { label: true } } } }) : null,
  ]);
  const customer = amoDeal?.customerId ?? customerParam;
  const prefill: OrderPrefill | undefined = amoDeal
    ? { productId: amoDeal.lead?.productId, qty: amoDeal.lead?.qty != null ? Number(amoDeal.lead.qty) : null, address: amoDeal.address, note: `amoCRM sdelka #${amoDeal.amoLeadId}: ${amoDeal.name}`, amoDealId: amoDeal.id }
    : lead && (!customer || lead.customerId === customer)
    ? { productId: lead.productId, qty: lead.qty != null ? Number(lead.qty) : null, address: lead.address, note: ["Sayt arizasidan", lead.message].filter(Boolean).join(": ") }
    : crmContact
    ? { address: crmContact.objectArea, note: ["CRM", crmContact.product?.label, crmContact.objectName, crmContact.note].filter(Boolean).join(" · "), crmContactId: crmContact.id }
    : undefined;

  // Zayavka qabul qilayotgan xodim har mahsulot bo'yicha nima borligini ko'rishi uchun:
  // hovlidagi dona mahsulot va beton — ikkalasi ham, xomashyodan yana qancha chiqishi bilan.
  const productStock: ProductStock = Object.fromEntries([
    ...stock.pieces.map((p) => [p.id, { free: p.free, total: p.total, owned: p.owned, canMake: p.make?.canMake ?? null, by: p.last?.by ?? null, kind: "piece" as const }] as const),
    ...stock.concrete.map((p) => [p.id, { free: p.free, total: p.total, owned: 0, canMake: p.make?.canMake ?? null, by: p.last?.by ?? null, kind: "concrete" as const }] as const),
  ]);

  const credit = await customersCredit();
  const [customers, history, contracted, sites, siteLast] = await Promise.all([
    db.customer.findMany({ where: { isActive: true, isInternal: false }, orderBy: { name: "asc" }, select: { id: true, name: true, phone: true, inn: true, address: true, createdAt: true } }),
    customersHistory(undefined, credit),
    contractedIds(),
    // «Obyekt» katagi uchun: mijozning faol obyektlari, oxirgi zayavka ochilgani birinchi
    db.site.findMany({ where: { isActive: true, customer: { isActive: true, isInternal: false } }, orderBy: { name: "asc" }, select: { id: true, customerId: true, name: true, address: true, lat: true, lng: true, blocks: { where: { isActive: true }, orderBy: BLOCK_ORDER, select: { name: true } } } }),
    db.order.groupBy({ by: ["siteId"], where: { siteId: { not: null } }, _max: { createdAt: true } }),
  ]);
  const lastAt = new Map(siteLast.map((r) => [r.siteId, r._max.createdAt?.getTime() ?? 0]));
  const sitesBy = new Map<string, CustomerOpt["sites"]>();
  for (const x of [...sites].sort((a, b) => (lastAt.get(b.id) ?? 0) - (lastAt.get(a.id) ?? 0))) {
    const list = sitesBy.get(x.customerId) ?? [];
    list.push({ id: x.id, name: x.name, address: x.address, lat: x.lat, lng: x.lng, blocks: x.blocks.map((b) => b.name) });
    sitesBy.set(x.customerId, list);
  }
  const opts: CustomerOpt[] = customers.map((c) => {
    const cr = credit.get(c.id);
    const h = history.get(c.id);
    return {
      id: c.id, name: c.name, phone: c.phone, inn: c.inn, address: c.address, since: c.createdAt.getTime(),
      limit: cr?.limit ?? 0, used: cr?.used ?? 0, free: cr?.free ?? 0, debt: cr?.debt ?? 0, blacklisted: cr?.blacklisted ?? false, contracted: contracted.has(c.id),
      bought: h?.bought ?? 0, orders: h?.orders ?? 0, paid: h?.paid ?? 0, lastOrderAt: h?.lastOrderAt?.getTime() ?? null,
      stars: h?.stars ?? 0, label: h?.label ?? "Yangi mijoz",
      sites: sitesBy.get(c.id) ?? [],
    };
  });

  return (
    <div>
      {canExcel && !fromLink && <RememberView cookie={ORDER_VIEW_COOKIE} view="tizim" />}
      <PageHeader
        back={{ href: "/orders", label: "Zayavkalar" }}
        title="Yangi zayavka"
        info="Mijoz uchun sotuv zayavkasi. Saqlangandan keyin “Qabul qilish” bosiladi."
        action={viewTabs}
      />
      {/* Blanka keng (QQS ustunli jadval) — to'liq kenglikda; sklad qoldig'i pastda */}
      <div className="space-y-5">
        <div>
          <OrderForm docHeader={<DocHeader />} managerName={s.fullName} brus={await activeBrus()} loadBrigades={await activeLoadBrigades()} customers={opts} products={catalog.products} groups={catalog.groups} canCreateProduct={productCreateLevel(s.role)} stock={productStock} brigadeStock={brigadeStock} preselectCustomer={customer} preselectSite={siteParam} prefill={prefill} contractAccept={CONTRACT_ACCEPT} geoSearch={geoSearchEnabled()} newCustomerLimit={await defaultCreditLimit()} />
        </div>
        <div>
          {/* Uzun jadval formani siqib qo'ymasligi uchun bo'limlar yig'iladi */}
          <StockSnapshotCard compact collapsible />
        </div>
      </div>
    </div>
  );
}
