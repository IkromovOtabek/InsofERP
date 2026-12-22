import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { Plus, ArrowRight, History, X, FileSpreadsheet, CheckCircle2, CornerDownRight, Boxes, ScrollText, AlarmClock } from "lucide-react";
import { OPEN_ORDER_DAYS } from "@/lib/order-open";
import { OrdersBulkBar, ORDERS_BULK_FORM } from "./bulk-bar";
import { db } from "@/lib/db";
import { customerMarks } from "@/lib/finance";
import { CustomerName } from "@/components/customer-name";
import { date, fmtNum, opAt } from "@/lib/format";
import { fmtUnitTotals } from "@/lib/unit";
import { Empty, LinkButton, PageHeader, Table, Td, Th, Tr, Tabs } from "@/components/ui";
import { OrderLoadCalendar } from "./load-calendar";
import { SupplyApprovals } from "@/components/supply-approvals";
import { requirePage } from "@/lib/page-guard";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { ORDER_STATUS, OrderStatusBadge, OPEN_STATUSES } from "./status";
import type { OrderStatus } from "@/generated/prisma";
import { orderTotal } from "@/lib/order-total";
import { lastEdits } from "@/lib/audit";
import { EditedMark } from "@/components/edited-mark";
import { ROW_FLAGS_SELECT, orderRowFlags } from "./row-flags";
import { OrderRowActions } from "./order-row-actions";

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ status?: string; customer?: string; kun?: string; imported?: string; tur?: string; ochiq?: string }> }) {
  const { status, customer, kun, imported, tur, ochiq } = await searchParams;
  const s = await requirePage("/orders");
  // Tugmalar amal ruxsatidan: direktor bergan (masalan ishlab chiqarishga "Zayavka ochish") yoki rol bo'yicha
  const can = (a: string) => canDo(s, "orders", a);
  // Ta'minot zayavkasini tasdiqlash shu oynada: narx qo'yilgach ma'sul (sotuv) xodim ko'radi
  const canApproveSupply = ["SALES", "DIRECTOR"].includes(s.role); // ta'minot tasdig'i — sotuv xodimi yoki direktor
  // Har holat o'z tabida; sukut — «Ochiq» (yetkazilmaganlar, qabul qilinganlari ham)
  const ALL = Object.keys(ORDER_STATUS) as OrderStatus[];
  const st = status && ALL.includes(status as OrderStatus) ? (status as OrderStatus) : undefined;
  // Taqvimdan kun tanlansa — o'sha kunga yetkazilishi kerak bo'lgan barcha zayavkalar (bekor qilinganlardan tashqari)
  const day = kun && /^\d{4}-\d{2}-\d{2}$/.test(kun) ? new Date(`${kun}T00:00:00`) : null;
  const dayEnd = day ? new Date(day.getTime() + 864e5) : null;
  // Turi bo'yicha: mijoz zayavkalari yoki sklad zaxirasi zayavkalari (ikkalasi bitta ro'yxatda turadi)
  const kind = tur === "sklad" ? ("STOCK" as const) : tur === "mijoz" ? ("SALE" as const) : undefined;
  // «7 kundan ortiq ochiq» — kiritilganiga shuncha kun bo'lgan, hali yopilmagan mijoz zayavkalari (dispetcherga har kuni eslatma)
  const staleWhere = { kind: "SALE" as const, status: { in: OPEN_STATUSES }, date: { lt: new Date(Date.now() - OPEN_ORDER_DAYS * 864e5) } };
  const stale = ochiq === "1" && !day;
  const staleCount = await db.order.count({ where: staleWhere });
  const bulk = stale && can("cancel");
  const orders = await db.order.findMany({
    where: stale ? staleWhere : {
      ...(kind ? { kind } : {}),
      ...(day
        ? { deliveryDate: { gte: day, lt: dayEnd! }, dateUnknown: false, status: { not: "CANCELLED" as const }, ...(customer ? { customerId: customer } : {}) }
        : { status: st ?? { in: OPEN_STATUSES }, ...(customer ? { customerId: customer } : {}) }),
    },
    orderBy: [{ createdAt: "desc" }],
    // batches/trips — qatordagi qalam va «Bekor qilish» sharti uchun (kartadagi bilan bir xil)
    include: { customer: true, createdBy: true, items: { include: { product: true } }, batches: ROW_FLAGS_SELECT.batches, trips: ROW_FLAGS_SELECT.trips },
    take: 200,
  });
  const [marks, edits] = await Promise.all([customerMarks(orders.map((o) => o.customerId)), lastEdits("Order", orders.map((o) => o.id))]);
  // Bir xil mijoz + obyekt bo'yicha zayavkalar jadvalda yonma-yon tursin: aks holda
  // bitta obyektning bir necha zayavkasi ro'yxat bo'ylab sochilib ketadi va xodim
  // "shu obyektga yana nima olingan" deb qidirib chiqadi. Guruh ichida — yetkazish
  // sanasi bo'yicha (avval yaqini), guruhlar esa oxirgi kiritilgani tepada.
  const groupKey = (o: (typeof orders)[number]) => `${o.kind}|${o.customerId}|${o.deliveryAddress.trim().toLowerCase().replace(/\s+/g, " ")}`;
  const groupMap = new Map<string, typeof orders>();
  for (const o of orders) {
    const g = groupMap.get(groupKey(o));
    if (g) g.push(o);
    else groupMap.set(groupKey(o), [o]);
  }
  const groups = [...groupMap.values()]
    .map((g) => [...g].sort((a, b) => a.deliveryDate.getTime() - b.deliveryDate.getTime()))
    .sort((a, b) => Math.max(...b.map((o) => o.createdAt.getTime())) - Math.max(...a.map((o) => o.createdAt.getTime())));
  const q = (extra: Record<string, string>) => {
    const sp = new URLSearchParams({ ...(tur ? { tur } : {}), ...(st ? { status: st } : {}), ...extra });
    for (const [k, v] of [...sp]) if (!v) sp.delete(k);
    return sp.toString() ? `/orders?${sp}` : "/orders";
  };
  // Bekor qilingan zayavka bazadan o'chiriladi (`lib/purge-cancelled.ts`) — uning tabi yo'q
  const tabs = [{ key: "", label: "Ochiq", href: q({ status: "" }) }, ...ALL.filter((k) => k !== "CANCELLED").map((k) => ({ key: k, label: ORDER_STATUS[k].label, href: q({ status: k }) }))];
  // Turi bo'yicha filtr: mijoz zayavkasi / sklad zaxirasi
  const kindTabs = [
    { key: "", label: "Hammasi" },
    { key: "mijoz", label: "Mijoz uchun" },
    { key: "sklad", label: "Sklad uchun (zaxira)" },
  ].map((x) => ({ ...x, href: q({ tur: x.key }) }));

  return (
    <div>
      <PageHeader
        title="Zayavkalar"
        info="Zayavka ochilgandan yopilguncha shu yerda. «Ochiq» — hali yetkazilmaganlar: qoralama, tasdiqlangan, ishlab chiqarishdagi. Yetkazilgan va yopilganlar — o'z tabida. Bekor qilingan zayavka tizimdan o'chiriladi."
        action={<div className="flex flex-wrap gap-2"><LinkButton href="/orders/tarix" variant="ghost"><History size={16} /> Tarix</LinkButton>{pathAllowed("/sales/realizatsiya", s.role, s.perms) && <LinkButton href="/sales/realizatsiya" variant="secondary"><ScrollText size={16} /> Realizatsiya</LinkButton>}{pathAllowed("/sales", s.role, s.perms) && <LinkButton href="/sales" variant="secondary">Sotuv <ArrowRight size={16} /></LinkButton>}{can("import") && <ExcelImportOnly module="orders" win="zayavkalar"><LinkButton href="/orders/import" variant="secondary"><FileSpreadsheet size={16} /> Excel orqali</LinkButton></ExcelImportOnly>}{can("create") && <LinkButton href="/orders/new"><Plus size={16} /> Yangi zayavka</LinkButton>}</div>}
      />
      {/* Excel importidan keyin: nechta zayavka ochilgani — hammasi qoralama, quyidagi ro'yxatda turadi */}
      {imported && /^\d+$/.test(imported) && (
        <div className="mb-4 inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <CheckCircle2 size={16} /> Excel&apos;dan <b>{imported} ta</b> qoralama zayavka ochildi — tekshirib qabul qilasiz.
        </div>
      )}
      {/* 10 kunlik ish tartibi: qaysi kunga zayavka ko'p, qaysi kun bo'sh */}
      <OrderLoadCalendar canEdit={canDo(s, "orders", "capacity")} />
      {canApproveSupply && <SupplyApprovals mode="sales" />}
      {day ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm">
          <span className="text-slate-600">{date(day)} kuniga yetkazish: <b className="text-slate-900">{orders.length} ta zayavka</b> · {fmtUnitTotals(orders.flatMap((o) => o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 }))))}</span>
          <Link href="/orders" className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 hover:underline"><X size={14} /> Kun filtrini olib tashlash</Link>
        </div>
      ) : stale ? (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
            <span className="inline-flex items-center gap-1.5"><AlarmClock size={15} /> {OPEN_ORDER_DAYS} kundan ortiq ochiq mijoz zayavkalari: <b>{staleCount} ta</b>. Yetkazilganini yoping, bo&apos;lmaganini bekor qiling — aks holda «Stockout», kredit limiti va sex rejasi noto&apos;g&apos;ri chiqadi.</span>
            <Link href="/orders" className="inline-flex items-center gap-1 font-medium text-amber-900 hover:underline"><X size={14} /> Filtrni olib tashlash</Link>
          </div>
          {bulk && orders.length > 0 && <OrdersBulkBar total={orders.length} />}
        </>
      ) : (
        <>
          {/* Zayavka turi: mijoz uchun sotuv zayavkasi yoki sklad zaxirasi */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
              {kindTabs.map((k) => (
                <Link key={k.key} href={k.href}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${(tur ?? "") === k.key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                  {k.label}
                </Link>
              ))}
            </div>
            {staleCount > 0 && (
              <Link href="/orders?ochiq=1" className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100">
                <AlarmClock size={13} /> {OPEN_ORDER_DAYS} kundan ortiq ochiq: {staleCount} ta
              </Link>
            )}
          </div>
          <Tabs current={st ?? ""} items={tabs} />
        </>
      )}
      {/* Ixcham: odatiy noutbukda (≈1000px) ham gorizontal scrollsiz sig'adi — sarlavhalar qatorlanadi, soat sana ostida */}
      <Table className="[&_td]:px-2 [&_td]:py-2 [&_td]:text-[13px] [&_th]:px-2 [&_th]:py-2 [&_th]:whitespace-normal">
        <thead><tr>{bulk && <Th />}<Th>Kiritildi</Th><Th>Yetkazish</Th><Th className="min-w-52">Mijoz / obyekt</Th><Th>Mahsulot</Th><Th right>Hajm</Th><Th right>Summa, so&apos;m</Th><Th>Kim</Th><Th>Holat</Th><Th /></tr></thead>
        <tbody>
          {orders.length === 0 && <Empty text="Bu tabda zayavka yo'q" />}
          {groups.flatMap((g) => g.map((o, idx) => {
            // Hajm mahsulot birligida: beton m³, ustun/blok dona — aralashtirib qo'shilmaydi
            const vol = fmtUnitTotals(o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 })));
            const sum = orderTotal(o);
            // Kiritilgan payt: soat — yetkazish ustunidagidek sana ostida (ustun kengaymasin)
            const [enteredDay, enteredTime] = opAt(o.date, o.createdAt).split(" ");
            // Guruhning birinchi qatori — mijoz nomi, obyekt manzili va nechta zayavka ekani;
            // qolganlari o'sha guruhga tegishli ekani ko'rinib tursin deb ichkariroq chiziladi.
            const first = idx === 0;
            const acts = orderRowFlags(s, o);
            return (
              <Tr key={o.id} className={first && g.length > 1 ? "[&>td]:border-t-2 [&>td]:border-t-slate-200" : ""}>
                {bulk && <Td><input type="checkbox" form={ORDERS_BULK_FORM} name="ids" value={o.id} aria-label={`${o.orderNo} — belgilash`} className="h-4 w-4 accent-slate-900" /></Td>}
                <Td className="whitespace-nowrap"><Link href={`/orders/${o.id}`} prefetch={false} className="font-medium hover:underline">{enteredDay}</Link>{enteredTime && <div className="text-xs text-slate-500">{enteredTime}</div>}</Td>
                <Td className="whitespace-nowrap">{o.dateUnknown ? <span className="text-amber-700">Sana aniq emas</span> : <>{date(o.deliveryDate)}{o.deliveryTime && <div className="text-xs text-slate-500">{o.deliveryTime}</div>}</>}</Td>
                <Td>
                  {o.kind === "STOCK" ? (
                    // Sklad zaxirasi: mijoz yo'q — mahsulot hovlida erkin qoldiq bo'lib qoladi
                    first ? (
                      <div>
                        <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-px text-[11px] font-semibold text-slate-700"><Boxes size={11} /> SKLAD ZAXIRASI</span>
                        {g.length > 1 && <span className="ml-1.5 text-[11px] font-medium text-slate-500">{g.length} ta zayavka</span>}
                        <div className="mt-0.5 text-xs font-normal text-slate-500">Mijozsiz — zaxiraga ishlab chiqarish</div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 pl-3 text-slate-400"><CornerDownRight size={12} className="shrink-0" /><span className="text-xs font-normal">Sklad zaxirasi</span></div>
                    )
                  ) : first ? (
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <CustomerName name={o.customer.name} blacklisted={marks.black.has(o.customerId)} contracted={marks.contract.has(o.customerId)} href={`/customers/${o.customerId}`} />
                        {g.length > 1 && <span className="rounded bg-slate-100 px-1.5 py-px text-[11px] font-medium text-slate-600">{g.length} ta zayavka · {fmtUnitTotals(g.flatMap((x) => x.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 }))))}</span>}
                      </div>
                      <div className="mt-0.5 text-xs font-normal text-slate-500">{o.deliveryAddress}</div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 pl-3 text-slate-400"><CornerDownRight size={12} className="shrink-0" /><span className="text-xs font-normal">{o.customer.name}</span></div>
                  )}
                </Td>
                <Td>{[...new Set(o.items.map((i) => i.product.name))].join(", ")}{o.needsPump && " · nasos"}{!o.needsDelivery && " · o'zi oladi"}{o.isUrgent && <>{" "}<span className="rounded bg-red-50 px-1.5 py-px text-[11px] font-medium text-red-700">zarur</span></>}{o.onCredit && <>{" "}<span className="rounded bg-amber-50 px-1.5 py-px text-[11px] font-medium text-amber-700">qarzga</span></>}</Td>
                {/* Har birlik jami bo'linmaydi, birliklar orasida qator ko'chishi mumkin: «6 m³ ·» / «40 dona» */}
                <Td right className="whitespace-normal">{vol.split(" · ").map((v, i, a) => <span key={i}><span className="whitespace-nowrap">{v}{i < a.length - 1 && " ·"}</span>{i < a.length - 1 && " "}</span>)}</Td>
                <Td right>{o.kind === "STOCK" ? <span className="text-slate-300">—</span> : fmtNum(sum)}</Td>
                <Td className="text-slate-500">{o.createdBy.fullName}</Td>
                <Td className="whitespace-nowrap"><OrderStatusBadge status={o.status} />{edits.has(o.id) && <div className="mt-1"><EditedMark edit={edits.get(o.id)} /></div>}</Td>
                {/* Kartaga kirmasdan: qalam — tahrirlash, X — bekor qilish (sabab so'raladi) */}
                <Td><OrderRowActions id={o.id} edit={acts.edit} cancel={acts.cancel} subject={o.kind === "STOCK" ? "Sklad zayavkasi" : `Zayavka (${o.customer.name})`} /></Td>
              </Tr>
            );
          }))}
        </tbody>
      </Table>
    </div>
  );
}
