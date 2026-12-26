import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Unlock, XCircle, Factory, Truck, Wallet, Package, CreditCard, FileSignature, HardHat, Zap, Download, ScrollText, Paperclip, Upload, Boxes, MapPin, TriangleAlert, CalendarDays, FileBadge2, Printer, Pencil, PackageCheck } from "lucide-react";
import { db } from "@/lib/db";
import { BlockTag } from "@/components/site-blocks";
import { requirePage } from "@/lib/page-guard";
import { pathAllowed } from "@/lib/nav";
import { customerCredit } from "@/lib/finance";
import { stockSnapshot } from "@/lib/stock";
import { money, date, dateTime, qty, deliveryAt, isoDate, opAt, tripAt } from "@/lib/format";
import { Badge, Button, Callout, Card, CardHeader, DL, Empty, LinkButton, PageHeader, Progress, StatCard, StatusSteps, Td, Th, Tr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { TaskStatusBadge } from "../../tasks/status";
import { itemTasks } from "@/lib/production";
import { unitLabel, fmtUnitTotals, soleUnit, donePercent } from "@/lib/unit";
import { OrderStatusBadge, SALES_STATUSES } from "../status";
import { TripStatusBadge } from "../../trips/status";
import { LiveDrivers } from "../../trips/live-drivers";
import { ecoEnabled } from "@/lib/eco/client";
import { InvoiceStatusBadge } from "../../invoices/status";
import { confirmOrder, unblockOrder, cancelOrder, toggleGuarantee, closeStockOrder } from "../actions";
import { canDo } from "@/lib/permissions";
import { BlacklistMark, ContractMark, CustomerName } from "@/components/customer-name";
import { ContractForm } from "./contract-form";
import { OrderDateForm } from "./date-form";
import { contractedIds } from "@/lib/finance";
import { NDS_LABEL, ndsPart } from "@/lib/nds";
import { CONTRACT_ACCEPT } from "@/lib/uploads";
import { expectedAdvance } from "@/lib/payments";
import { PAY_METHOD_LABEL, PAYREQ_STATUS_COLOR, PAYREQ_STATUS_LABEL } from "@/lib/payment-requests";
import { ConfirmButton } from "../../payments/confirm-button";
import { ActionButton } from "@/components/action-button";
import { orderTotal } from "@/lib/order-total";
import { orderRealizationDelivery } from "@/lib/waybill";
import { closeAtDeliveredPlan, isEditable, orderCancelMode } from "@/lib/orders";
import { closeOrderAtDelivered } from "./close-actions";
import { lastEdits } from "@/lib/audit";
import { orderActivity } from "@/lib/activity";
import { ActivityLog } from "@/components/activity-log";
import { EditedMark } from "@/components/edited-mark";
import { orderRest } from "@/lib/order-rest";
import { OrderRestButton } from "@/components/order-rest-dialog";

const STEPS = [
  { key: "DRAFT", label: "Qoralama" }, { key: "CONFIRMED", label: "Tasdiqlangan" }, { key: "IN_PRODUCTION", label: "Ishlab chiqarish" },
  { key: "DELIVERED", label: "Yetkazildi" }, { key: "CLOSED", label: "Yopildi" },
];
/** Sklad zaxirasi hech qayerga yetkazilmaydi — "Yetkazildi" qadami bo'lmaydi. */
const STOCK_STEPS = [
  { key: "DRAFT", label: "Qoralama" }, { key: "CONFIRMED", label: "Tasdiqlangan" }, { key: "IN_PRODUCTION", label: "Ishlab chiqarish" },
  { key: "CLOSED", label: "Zaxira tayyor" },
];

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ guarantee?: string; contract?: string; edited?: string }> }) {
  const { id } = await params;
  const { guarantee, contract: justContracted, edited } = await searchParams;
  const s = await requirePage("/orders");
  const o = await db.order.findUnique({
    where: { id },
    include: {
      customer: true, createdBy: true,
      items: { include: { product: true, block: { select: { name: true } }, stockBrigade: { select: { name: true } }, bru: { select: { name: true } }, tasks: { include: { brigade: { select: { name: true } } }, orderBy: { createdAt: "asc" } } } },
      batches: { include: { product: true }, orderBy: { date: "desc" } },
      trips: { include: { vehicle: true, driver: true }, orderBy: { createdAt: "desc" } },
      invoices: { where: { status: { not: "CANCELLED" } }, include: { payments: true } },
      payments: { include: { cashAccount: true }, orderBy: { date: "asc" } },
    },
  });
  if (!o || !s) notFound();
  const total = orderTotal(o);
  // "NDS 12%" belgilangan qatorlarda narx soliq bilan saqlanadi — jamida shundan qanchasi soliq ekani ko'rsatiladi
  const ndsTotal = o.items.reduce((sum, i) => sum + (i.nds ? Number(i.qtyM3) * ndsPart(Number(i.price)) : 0), 0);
  // Hajm har doim mahsulot birligida: beton m³, ustun/blok dona. Turli birlik bitta
  // songa qo'shilmaydi — 12 m³ + 500 dona "512 m³" emas.
  const itemRows = o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 }));
  // Ishlab chiqarilgani: dona mahsulotni brigada chiqaradi (topshiriq qaydi — o'shanda hovliga kirim bo'ladi).
  // Beton sexga tushmaydi (to'g'ridan-to'g'ri logistikaga) — foiz faqat dona qatorlardan
  const workRows = itemRows.filter((r) => r.unit !== "m3");
  const producedRows = o.items.filter((i) => i.product.unit !== "m3" && i.tasks.length).map((i) => ({ unit: i.product.unit, qty: i.tasks.reduce((s, t) => s + Number(t.doneQty), 0) }));
  const orderUnit = soleUnit(itemRows); // aralash birlikli zayavkada — null
  const totalQty = itemRows.reduce((sum, r) => sum + Number(r.qty), 0);
  const shippedM3 = o.trips.filter((t) => t.status !== "CANCELLED").reduce((sum, t) => sum + Number(t.qtyM3), 0);
  const producedPct = donePercent(producedRows, workRows);
  const shippedPct = totalQty > 0 ? Math.min(100, (shippedM3 / totalQty) * 100) : 0;
  // To'langan: schyot to'lovlari + zayavkaga bog'langan avans (bir to'lov ikkala joyda bo'lishi mumkin — id bo'yicha bir marta)
  const paidMap = new Map<string, number>();
  for (const i of o.invoices) for (const x of i.payments) paidMap.set(x.id, Number(x.amount));
  for (const x of o.payments) paidMap.set(x.id, Number(x.amount));
  // Sklad zaxirasi zayavkasi: mijoz, narx, schyot, reys — hech biri yo'q
  const isStock = o.kind === "STOCK";
  // Tugmalar amal ruxsatidan (rol yoki direktor bergan) — server action ham xuddi shu qoidani tekshiradi
  const can = (a: string) => canDo(s, "orders", a);
  const canStock = can("stock");
  const canClose = isStock && ["CONFIRMED", "IN_PRODUCTION"].includes(o.status) && canStock;
  const paid = [...paidMap.values()].reduce((a, b) => a + b, 0);
  const prepaid = o.payments.reduce((sum, x) => sum + Number(x.amount), 0);
  // Sotuvchi zayavka ochganda yozgan kutilayotgan avans — pulni kassir qabul qiladi
  const expected = expectedAdvance(o);
  const [credit, contractedSet, snapshot, payReq, edits, activity, realFee] = await Promise.all([customerCredit(o.customerId), contractedIds([o.customerId]), stockSnapshot(), db.paymentRequest.findUnique({ where: { orderId: id } }), lastEdits("Order", [id]), orderActivity(id),
    // TTN orqali Realizatsiyada kiritilgan dostavka: zayavkada yozilmagan yoki boshqa summa bo'lsa — shu yerda farqi bilan ko'rinadi
    // (zayavka jamiga qo'shilmaydi: sotuv va debitorka Realizatsiyadan)
    !isStock ? orderRealizationDelivery(id) : Promise.resolve({ total: 0, ttns: [] as string[] })]);
  const orderFee = Number(o.deliveryFee) > 0 ? Number(o.deliveryFee) : 0;
  const feeDiff = realFee.total - orderFee;
  const realFeeText = realFee.total > 0 && Math.abs(feeDiff) >= 1 ? `${money(realFee.total)} — Realizatsiyada${realFee.ttns.length ? ` (TTN ${realFee.ttns.join(", ")})` : ""}` : null;
  const diffText = orderFee > 0 && realFeeText ? `farq ${feeDiff > 0 ? "+" : "−"}${money(Math.abs(feeDiff))}` : null;
  // Bosh to'lov so'rovi (PS-…): naqd — Kassa xodimi, perechisleniye — Buxgalter qabul qiladi. Eski zayavkalarda so'rov yo'q — «Kutilayotgan avans»
  const payReqLeft = payReq ? Math.max(0, Number(payReq.amount) - Number(payReq.received)) : 0;
  const payReqHref = payReq && pathAllowed("/pul-qabul", s.role, s.perms) ? `/pul-qabul?tab=all&q=${encodeURIComponent(payReq.docNo)}` : null;
  // Zayavkani qabul qilishdan oldin: har mahsulot bo'yicha tayyor qoldiq va xomashyodan yana qancha chiqishi
  const stockByProduct = new Map([...snapshot.pieces, ...snapshot.concrete].map((x) => [x.id, x]));
  const contracted = contractedSet.has(o.customerId); // mijozning boshqa shartnomali zayavkasi ham bo'lishi mumkin
  const hasContract = !!o.contractNo && o.contractAmount != null;
  const contractAmount = hasContract ? Number(o.contractAmount) : 0;
  const contractLeft = contractAmount - total; // shartnoma summasidan mahsulot summasi ayirilgan qoldiq
  const canContract = !isStock && can("contract") && o.status !== "CANCELLED";
  const hasFile = !!o.contractFile;
  const fileHref = `/orders/${id}/contract/file`;
  const accepted = SALES_STATUSES.includes(o.status);

  // Zayavkani qabul qilish / bekor qilish / blokni ochish — amal ruxsati bo'yicha
  const canConfirm = isStock ? canStock : can("confirm");
  const canUnblock = can("unblock");
  const stepKey = o.status === "BLOCKED" ? "CONFIRMED" : o.status === "CANCELLED" ? "DRAFT" : o.status;
  const isProduction = ["PRODUCTION", "DIRECTOR"].includes(s.role);
  // «Brigadadan olish» qatori brigada omborida tayyor — tayinlash kutilmaydi
  const unassigned = ["DRAFT", "CONFIRMED", "IN_PRODUCTION"].includes(o.status) && o.items.some((i) => !i.stockBrigadeId && !itemTasks(i.qtyM3, i.tasks).full);
  // Brigada faqat qabul qilingan zayavkaga tayinlanadi (server ham DRAFT ni rad etadi) — qoralamada tugma yo'q
  const needsAssign = unassigned && o.status !== "DRAFT";
  // Yetkazish sanasi qoralamada tahrirlanadi; "Sana aniq emas" bo'lsa belgilanmaguncha qabul qilinmaydi
  const canEditDate = o.status === "DRAFT" && (isStock ? canStock : can("create"));
  // To'liq tahrirlash — ishlab chiqarish boshlanguncha (zames, reys yo'q); mijoz zayavkasi «edit», sklad zayavkasi «stock»
  const canEdit = isEditable(o) && (isStock ? canStock : can("edit"));
  // Yetkazilganicha yopish: kamida bitta reys yetkazilgan va qoldiq bor (mijoz qolganidan voz kechdi). Yo'ldagi reys bo'lsa —
  // tugma chiqadi, server sababini aytadi (avval yetkazilsin yoki bekor qilinsin). Ruxsat bekor qilish bilan bir xil
  const closePlan = ["CONFIRMED", "IN_PRODUCTION"].includes(o.status) && o.trips.some((t) => t.status === "DELIVERED") ? closeAtDeliveredPlan(o) : null;
  const canCloseDelivered = !!closePlan && closePlan.hasRest && closePlan.deliveredQty > 0.0005 && (isStock ? canStock : can("cancel"));
  // Qoldiq markazi: TTN / reys bilan jo'natilmagan qism — boshqa kunga, boshqa zayavkaga, bekor qilish (`lib/order-rest.ts`)
  const rest = !isStock && ["CONFIRMED", "IN_PRODUCTION"].includes(o.status) ? (await orderRest([id])).get(id) : undefined;
  const cancelMode = orderCancelMode(o);
  const canCancel = !!cancelMode && (isStock ? canStock : can("cancel")) && (cancelMode === "plain" || (can("cancel_started") && !rest?.shippedAny));
  const noDate = o.dateUnknown;
  const dateText = noDate ? "Aniq emas" : date(o.deliveryDate);

  return (
    <div>
      <PageHeader
        back={isStock ? { href: "/orders?tur=sklad", label: "Zayavkalar" } : accepted && pathAllowed("/sales", s.role, s.perms) ? { href: "/sales", label: "Sotuv" } : { href: "/orders", label: "Zayavkalar" }}
        title={isStock ? "Sklad zayavkasi" : "Zayavka"}
        subtitle={<>{opAt(o.date, o.createdAt)} · ochdi: {o.createdBy.fullName} · {isStock ? <Badge color="slate"><Boxes size={11} /> Zaxiraga ishlab chiqarish</Badge> : <CustomerName name={o.customer.name} blacklisted={credit.blacklisted} contracted={contracted} />} <EditedMark edit={edits.get(id)} full /></>}
        action={
          <>
            {o.status === "DRAFT" && canConfirm && !noDate && <ActionButton action={confirmOrder.bind(null, id)} variant="success"><CheckCircle2 size={16} /> Qabul qilish</ActionButton>}
            {canClose && <ActionButton action={closeStockOrder.bind(null, id)} variant="success"><Boxes size={16} /> Zaxira tayyor — yopish</ActionButton>}
            {canEdit && <LinkButton href={`/orders/${id}/edit`} variant="secondary"><Pencil size={16} /> Tahrirlash</LinkButton>}
            {o.status === "BLOCKED" && canUnblock && <ActionButton action={unblockOrder.bind(null, id)} variant="success"><Unlock size={16} /> Blokdan chiqarish</ActionButton>}
            {needsAssign && isProduction && <LinkButton href={`/production?order=${id}`} variant="secondary"><HardHat size={16} /> Brigada tayinlash</LinkButton>}
            {/* Tijorat taklifi (KP) — zayavka mahsulot va narxlari bilan oldindan to'ldiriladi; ruxsat «offers» moduli bo'yicha */}
            {/* Zayavka hujjati — tijorat taklifi shaklida A4 (Ctrl+P → PDF) */}
            {!isStock && <LinkButton href={`/orders/${id}/print`} variant="secondary"><Printer size={16} /> Chop etish / PDF</LinkButton>}
            {!isStock && canDo(s, "offers", "create") && <LinkButton href={`/takliflar/new?order=${id}`} variant="secondary"><FileBadge2 size={16} /> Tijorat taklifi</LinkButton>}
            {o.onCredit && o.status !== "CANCELLED" && <LinkButton href={`/orders/${id}/guarantee`} variant={o.guaranteeAt ? "secondary" : "primary"}><FileSignature size={16} /> Kafolat xati</LinkButton>}
            {hasContract && hasFile && <a href={fileHref} target="_blank" rel="noopener" className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"><ScrollText size={16} /> Shartnoma {o.contractNo}</a>}
            {rest?.hasRest && <OrderRestButton orderId={id} restText={rest.restText} />}
            {canCloseDelivered && closePlan && <ConfirmButton action={closeOrderAtDelivered.bind(null, id)} label="Yetkazilganicha yopish" icon={<PackageCheck size={16} />} question={`Zayavka yetkazilgan miqdorda yopilsinmi? Qolgan ${closePlan.restText} olib tashlanadi, summa ${money(closePlan.oldTotal)} → ${money(closePlan.newTotal)}, ochiq brigada topshiriqlari yopiladi.`} reason="required" okText="Yopildi" className="h-10 px-4 text-amber-700 hover:bg-amber-50" />}
            {canCancel && <ConfirmButton action={cancelOrder.bind(null, id)} label="Bekor qilish" icon={<XCircle size={16} />} question={`${isStock ? "Sklad zayavkasi" : `Zayavka (${o.customer.name})`} bekor qilinsinmi? Zayavka tizimdan butunlay o'chiriladi.${cancelMode === "started" ? " Rejadagi reyslari ham bekor bo'ladi, zames betoni skladda qoladi." : ""}`} reason="required" okText="Bekor qilindi" goTo={isStock ? "/orders?tur=sklad" : "/orders"} className="h-10 px-4" />}
          </>
        }
      />

      {edited && (
        <Callout tone={edited === "blocked" ? "warning" : "success"} title={edited === "blocked" ? "Zayavka saqlandi, lekin bloklandi" : "Zayavka saqlandi"}>
          {edited === "blocked" ? "Summa oshgani uchun kredit limiti yetmadi — direktor blokdan chiqaradi yoki to'lov kutiladi." : "O'zgarishlar audit jurnaliga yozildi."}
        </Callout>
      )}
      {o.status === "DRAFT" && noDate && (
        <Callout tone="warning" title="Yetkazish sanasi aniq emas — sana belgilanmaguncha zayavka qabul qilinmaydi">
          {canEditDate
            ? <div className="pt-1"><OrderDateForm orderId={id} min={isoDate()} /></div>
            : "Sanani zayavka ochgan sotuv xodimi belgilaydi."}
        </Callout>
      )}
      {canEditDate && !noDate && (
        <details className="mb-5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm">
          <summary className="cursor-pointer text-slate-600">Yetkazish sanasini o&apos;zgartirish · hozir {date(o.deliveryDate)}</summary>
          <div className="pt-3"><OrderDateForm orderId={id} current={isoDate(o.deliveryDate)} min={isoDate()} /></div>
        </details>
      )}
      {o.status === "BLOCKED" && (
        <Callout tone="danger" title="Kredit limiti yetmadi">
          Limit {money(credit.limit)}, ishlatilgan {money(credit.used)} (qarz {money(credit.debt)} + ochiq zayavkalar {money(credit.open)}), bu zayavka {money(total)}{!o.onCredit && " — naqd/perechisleniye zayavka endi bloklanmaydi (eski qoida bilan bloklangan), blokdan chiqarish mumkin"}. Faqat direktor blokdan chiqara oladi.
        </Callout>
      )}
      {!isStock && credit.blacklisted && (
        <Callout tone={o.onCredit ? "danger" : "warning"} title="Kredit limiti to'lgan — qarzga berilmaydi">
          Limit {money(credit.limit)} to'liq ishlatilgan (qarz {money(credit.debt)}, ochiq zayavkalar {money(credit.open)}).{" "}
          {!o.onCredit
            ? "Naqd/perechisleniye zayavka limitga bog'liq emas — qabul qilinadi; mijozning eski qarzini eslatib qo'ying."
            : o.status === "DRAFT"
              ? "Qabul qilinsa zayavka bloklanadi — avval qarz to'lansin, direktor limitni oshirsin yoki zayavka naqd/perechisleniyega o'tkazilsin."
              : "Qarz to'langach belgi avtomatik olinadi."}{" "}
          <Link href={`/customers/${o.customerId}`} className="underline">Mijoz kartasi</Link>
        </Callout>
      )}
      {o.status === "CONFIRMED" && (
        <Callout tone="success" title="Zayavka qabul qilindi">
          {isStock
            ? <>Zaxira zayavkasi ishlab chiqarishga tushdi. Tayyor bo&apos;lgan mahsulot hovlida <b>erkin qoldiq</b> bo&apos;lib turadi — hech kimga band qilinmaydi. <Link href="/production" className="underline">Ishlab chiqarish</Link>.</>
            : <>Zayavka Sotuv bo&apos;limiga o&apos;tdi va ishlab chiqarishga tushdi. Sotuv ro&apos;yxati: <Link href="/sales" className="underline">Sotuv</Link>.</>}
        </Callout>
      )}
      {isStock && o.status === "CLOSED" && <Callout tone="success" title="Zaxira tayyor">So&apos;ralgan mahsulot hovliga chiqarib qo&apos;yilgan — <Link href="/stock?tab=capacity" className="underline">Sklad qoldig&apos;i</Link>.</Callout>}
      {o.status === "CANCELLED" && <Callout tone="warning">Bu zayavka bekor qilingan.</Callout>}
      {hasContract && (
        <Callout tone={hasFile ? (justContracted ? "success" : "info") : "warning"} title={hasFile ? `Shartnoma ${o.contractNo} · ${dateTime(o.contractAt ?? o.createdAt)}` : `Shartnoma ${o.contractNo} saqlandi — Didox'da imzolangan faylni tizimga yuklang`}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span>Shartnoma summasi <b>{money(contractAmount)}</b> − mahsulot <b>{money(total)}</b> = {contractLeft >= 0 ? <>qoldiq <b className="text-emerald-700">{money(contractLeft)}</b></> : <b className="text-red-600">mahsulot summasi shartnomadan {money(-contractLeft)} ga oshdi</b>}</span>
            {hasFile ? (
              <>
                <a href={fileHref} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"><Paperclip size={14} /> {o.contractFileName ?? "Shartnoma fayli"}</a>
                <a href={`${fileHref}?download=1`} className="inline-flex items-center gap-1 text-xs underline"><Download size={12} /> yuklab olish</a>
                {o.contractFileAt && <span className="text-xs opacity-70">yuklandi {dateTime(o.contractFileAt)}</span>}
              </>
            ) : (
              <span className="text-xs">Fayl hali yuklanmagan — isbot uchun imzolangan shartnoma tizimda bo&apos;lishi kerak.</span>
            )}
          </div>
        </Callout>
      )}
      {canContract && (!hasContract || !hasFile) && (
        <Card className="mb-5 border-blue-200/70">
          <CardHeader title={hasContract ? "Imzolangan shartnomani yuklash" : "Shartnoma qilish"} icon={hasContract ? Upload : ScrollText}
            description={hasContract ? "Didox'da imzolangan shartnoma faylini (PDF yoki rasm) tizimga yuklang — u isbot sifatida saqlanadi." : "Summa kiritilsa shartnoma raqami beriladi va mahsulot summasi shartnomadan ayirilib qoldiq ko'rsatiladi. Didox'dagi imzolangan faylni shu yerda yoki keyin yuklaysiz."} />
          <ContractForm orderId={id} current={hasContract ? contractAmount : null} hasFile={hasFile} accept={CONTRACT_ACCEPT} />
        </Card>
      )}
      {canContract && hasContract && hasFile && (
        <details className="mb-5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm">
          <summary className="cursor-pointer text-slate-600">Shartnoma summasini o&apos;zgartirish yoki faylni almashtirish</summary>
          <div className="pt-3"><ContractForm orderId={id} current={contractAmount} hasFile accept={CONTRACT_ACCEPT} /></div>
        </details>
      )}
      {o.onCredit && o.status !== "CANCELLED" && (
        <Callout tone={o.guaranteeAt ? "success" : "warning"} title={o.guaranteeAt ? `Kafolat xati qabul qilingan · ${dateTime(o.guaranteeAt)}` : guarantee ? "Zayavka qarzga saqlandi — kafolat xatini chop eting" : "Kafolat xati hali olinmagan"}>
          <div className="flex flex-wrap items-center gap-3">
            <span>Qarzga beriladigan mahsulot uchun mijoz kafolat xatini to&apos;ldirib, imzo va muhr qo&apos;yadi. <Link href={`/orders/${id}/guarantee`} prefetch={false} className="underline">Xatni ochish / chop etish</Link></span>
            {can("contract") && <form action={toggleGuarantee.bind(null, id)}><Button variant={o.guaranteeAt ? "ghost" : "secondary"} className="h-8 text-xs">{o.guaranteeAt ? "Belgini olib tashlash" : "Imzolangan xat qabul qilindi"}</Button></form>}
          </div>
        </Callout>
      )}

      {["DRAFT", "BLOCKED", "CONFIRMED"].includes(o.status) && (
        <Card className="mb-5" padded={false}>
          <div className="px-5 pt-5">
            <CardHeader
              title="Mahsulot yetarliligi"
              icon={Boxes}
              description="Qabul qilishdan oldin: skladda tayyor qancha bor va xomashyodan yana qancha ishlab chiqarish mumkin"
              action={<Link href="/stock?tab=capacity" className="text-sm text-slate-500 hover:text-slate-900">Ishlab chiqarish imkoni</Link>}
            />
          </div>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr><Th>Mahsulot</Th><Th right>Kerak</Th><Th right>Tayyor (sklad)</Th><Th right>Xomashyodan yana</Th><Th>Holat</Th></tr></thead>
            <tbody>
              {o.items.map((i) => {
                const st = stockByProduct.get(i.productId);
                const need = Number(i.qtyM3);
                const ready = st?.free ?? 0;
                const canMake = st?.make?.canMake ?? null;
                const short = Math.max(0, need - ready);
                const enough = short === 0 || (canMake != null && canMake >= short);
                const u = unitLabel(i.product.unit);
                return (
                  <Tr key={i.id}>
                    <Td className="font-medium">{i.product.name}{i.block && <BlockTag name={i.block.name} className="ml-2 align-middle" />}</Td>
                    <Td right>{qty(need)} {u}</Td>
                    <Td right className={ready > 0 ? "font-semibold text-emerald-700" : "text-slate-400"}>{qty(ready)} {u}</Td>
                    <Td right>{canMake == null ? <span className="text-slate-300" title="Retsept kiritilmagan">—</span> : <span className={canMake > 0 ? "" : "text-red-600"}>{qty(canMake)} {u}</span>}</Td>
                    <Td>{short === 0 ? <Badge color="green">Skladda bor</Badge> : enough ? <Badge color="amber">{qty(short)} {u} ishlab chiqariladi</Badge> : <Badge color="red">{qty(short - (canMake ?? 0))} {u} ga xomashyo yetmaydi</Badge>}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </table>
          </div>
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            Dona mahsulot qoldig&apos;i — <Link href="/stock?tab=capacity" className="underline">Sklad → Ishlab chiqarish imkoni</Link>, xomashyo — <Link href="/stock" className="underline">Sklad</Link> bo&apos;limidan olinadi.
          </p>
        </Card>
      )}

      <Card className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <StatusSteps steps={isStock ? STOCK_STEPS : STEPS} current={stepKey} failed={o.status === "BLOCKED"} />
          <OrderStatusBadge status={o.status} />
        </div>
      </Card>

      <div className={`grid grid-cols-2 gap-3 ${isStock ? "xl:grid-cols-3" : "xl:grid-cols-4"}`}>
        {isStock ? (
          <>
            {/* Sklad zayavkasida summa yo'q — o'rniga muddat va zaxira holati */}
            <StatCard label="So'ralgan zaxira" value={fmtUnitTotals(itemRows)} icon={Boxes} hint={o.items.map((i) => i.product.name).join(", ")} href="#mahsulotlar" />
            <StatCard label="Ishlab chiqarildi" value={fmtUnitTotals(producedRows)} icon={Factory} tone={producedPct >= 100 ? "success" : "default"} hint={<Progress value={producedPct} max={100} />} href="#zameslar" />
            <StatCard label="Tayyor bo'lish muddati" value={dateText} icon={CalendarDays} hint={o.isUrgent ? "zarur — birinchi navbatda" : undefined} href={noDate ? undefined : `/orders/kun/${isoDate(o.deliveryDate)}`} />
          </>
        ) : (
          <>
            <StatCard label="Summa" value={money(total)} icon={Wallet} hint={paid > 0 ? `to'landi ${money(paid)}` : undefined} href="#mahsulotlar" />
            <StatCard label="Hajm" value={fmtUnitTotals(itemRows)} icon={Package} hint={o.items.map((i) => i.product.name).join(", ")} href="#mahsulotlar" />
            {workRows.length ? (
              <StatCard label="Ishlab chiqarildi" value={fmtUnitTotals(producedRows)} icon={Factory} tone={producedPct >= 100 ? "success" : "default"} hint={<Progress value={producedPct} max={100} />} href="#zameslar" />
            ) : (
              <StatCard label="Ishlab chiqarish" value="Kerak emas" icon={Factory} hint="beton — to'g'ridan-to'g'ri logistikaga" href="#reyslar" />
            )}
            <StatCard label="Jo'natildi" value={orderUnit ? `${qty(shippedM3)} ${unitLabel(orderUnit)}` : qty(shippedM3)} icon={Truck} tone={shippedPct >= 100 ? "success" : "default"} hint={<Progress value={shippedPct} max={100} tone="success" />} href="#reyslar" />
          </>
        )}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-5">
        {isStock ? (
          <Card className="lg:col-span-2">
            <CardHeader title="Sklad zayavkasi" icon={Boxes} description="Mijozsiz — zaxiraga ishlab chiqarish" />
            <DL items={[
              { k: "Tayyor bo'lish muddati", v: <span className="font-medium">{dateText}</span> },
              { k: "Ustuvorlik", v: o.isUrgent ? <Badge color="red"><Zap size={11} /> Zarur</Badge> : "Oddiy" },
              { k: "Qayerda qoladi", v: o.deliveryAddress },
              { k: "Kim ochdi", v: o.createdBy.fullName },
              ...(o.note ? [{ k: "Izoh", v: o.note }] : []),
            ]} />
            <p className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
              Tayyor bo&apos;lgan mahsulot hech kimga band qilinmaydi: hovlida <b>erkin qoldiq</b> bo&apos;lib turadi va birinchi kelgan mijozga beriladi.
              Narx, schyot va reys — sotuv zayavkasi ochilganda yoziladi.
            </p>
          </Card>
        ) : (
        <Card className="lg:col-span-2">
          <CardHeader title="Mijoz va yetkazish" />
          <DL items={[
            { k: "Mijoz", v: <CustomerName name={o.customer.name} blacklisted={credit.blacklisted} href={`/customers/${o.customerId}`} /> },
            { k: "Telefon", v: o.customer.phone },
            { k: "Yetkazish", v: noDate ? <Badge color="amber"><CalendarDays size={11} /> Sana aniq emas</Badge> : <span className="font-medium">{deliveryAt(o.deliveryDate, o.deliveryTime)}</span> },
            {
              k: "Manzil",
              v: (
                <span>
                  {o.deliveryAddress}
                  {o.lat != null && o.lng != null ? (
                    <a
                      href={`https://yandex.uz/maps/?pt=${o.lng},${o.lat}&z=17&l=map`}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-2 inline-flex items-center gap-1 text-xs text-slate-500 underline hover:text-slate-900"
                    >
                      <MapPin size={11} /> xaritada
                    </a>
                  ) : (
                    // Nuqtasiz zayavkada haydovchida navigatsiya ishlamaydi — sotuvchi buni ko'rsin
                    <span className="ml-2 inline-flex items-center gap-1 text-xs text-amber-700">
                      <TriangleAlert size={11} /> xaritada belgilanmagan
                    </span>
                  )}
                </span>
              ),
            },
            ...(o.distanceKm != null
              ? [{
                  k: "Zavoddan masofa",
                  v: (
                    <span>
                      <span className="font-medium">{Number(o.distanceKm)} km</span>
                      <span className="ml-1 text-xs text-slate-400">
                        {o.distanceSource === "ROUTE" ? "(yo'l bo'yicha)" : "(to'g'ri chiziq)"}
                      </span>
                    </span>
                  ),
                }]
              : []),
            { k: "Nasos", v: o.needsPump ? "Kerak" : "Yo'q" },
            { k: "Dastavka", v: realFeeText ? <span className="inline-flex flex-col items-end text-right">{orderFee > 0 && <span>Zayavkada · {money(orderFee)}</span>}<span>{realFeeText}</span>{diffText && <span className="text-xs font-semibold text-amber-700">{diffText}</span>}</span> : o.needsDelivery ? (Number(o.deliveryFee) > 0 ? `Kerak · ${money(o.deliveryFee)}` : "Kerak") : "Mijoz o'zi olib ketadi" },
            { k: "Ustuvorlik", v: o.isUrgent ? <Badge color="red"><Zap size={11} /> Zarur</Badge> : "Oddiy" },
            { k: "To'lov", v: o.onCredit ? "Qarzga (kafolat xati)" : "Oldindan" },
            ...(o.payMethod ? [{ k: "To'lov usuli", v: PAY_METHOD_LABEL[o.payMethod] }] : []),
            ...(hasContract ? [
              { k: "Shartnoma", v: <span className="inline-flex items-center gap-1.5"><ContractMark short /><span className="font-medium">{o.contractNo}</span>{hasFile ? <a href={fileHref} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-xs text-blue-700 underline"><Paperclip size={12} /> fayl</a> : <span className="text-xs text-amber-700">fayl yuklanmagan</span>}</span> },
              { k: "Shartnoma summasi", v: <span className="font-semibold">{money(contractAmount)}</span> },
              { k: "Shartnoma qoldig'i", v: <span className={contractLeft >= 0 ? "font-semibold text-emerald-700" : "font-semibold text-red-600"}>{money(contractLeft)}</span> },
            ] : []),
            ...(!o.onCredit ? [{ k: "Oldindan olindi", v: prepaid > 0
              ? <span className="inline-flex flex-wrap items-center justify-end gap-2"><span className="whitespace-nowrap font-semibold text-emerald-700">{money(prepaid)}</span><span className="text-xs text-slate-500">{o.payments.map((x) => x.cashAccount.name).filter((v, i, a) => a.indexOf(v) === i).join(", ")}</span>{total - paid > 0.005 ? <Badge color="amber">qoldiq {money(total - paid)}</Badge> : <Badge color="green">to&apos;liq</Badge>}</span>
              : <span className="text-slate-400">hali olinmagan</span> }] : []),
            ...(payReq ? [{
              k: "Bosh to'lov so'rovi",
              v: (
                <span className="inline-flex flex-col items-end gap-1">
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    {payReqHref ? <Link href={payReqHref} className="font-medium text-blue-700 hover:underline">{payReq.docNo}</Link> : <span className="font-medium">{payReq.docNo}</span>}
                    <span className="text-xs text-slate-500">{PAY_METHOD_LABEL[payReq.method]}</span>
                    <Badge color={PAYREQ_STATUS_COLOR[payReq.status]}>{PAYREQ_STATUS_LABEL[payReq.status]}</Badge>
                  </span>
                  <span className="inline-flex flex-wrap justify-end gap-x-2 text-xs text-slate-500">
                    <span>tushgan <b className="text-emerald-700">{money(Number(payReq.received))}</b> / {money(Number(payReq.amount))}</span>
                    {payReq.status !== "CANCELLED" && payReqLeft > 0.005 && <span>qolgan <b className="text-amber-700">{money(payReqLeft)}</b></span>}
                    {["PENDING", "PARTIAL"].includes(payReq.status) && <span>{payReq.method === "CASH" ? "Kassa xodimi qabul qiladi" : "Buxgalter qabul qiladi"}</span>}
                  </span>
                </span>
              ),
            }] : []),
            ...(!payReq && expected > 0 && prepaid + 0.005 < expected && !["CANCELLED", "CLOSED"].includes(o.status) ? [{ k: "Kutilayotgan avans", v: <span className="inline-flex flex-wrap items-center justify-end gap-2"><span className="whitespace-nowrap font-semibold text-amber-700">{money(expected - prepaid)}</span><span className="text-xs text-slate-500">kassir qabul qiladi</span></span> }] : []),
            { k: "Kredit limit", v: <span className="inline-flex items-center gap-1.5"><CreditCard size={14} className="text-slate-400" />{money(credit.limit)}</span> },
            { k: "Bo'sh limit", v: <span className={credit.free <= 0 ? "font-semibold text-red-600" : "font-semibold text-emerald-700"}>{money(credit.free)}{credit.blacklisted && <BlacklistMark className="ml-1.5" />}</span> },
            ...(o.note ? [{ k: "Izoh", v: o.note }] : []),
            ...o.invoices.map((inv) => ({ k: `Schyot ${inv.invoiceNo}`, v: <span className="inline-flex flex-wrap items-center justify-end gap-2"><span className="whitespace-nowrap">{money(inv.amount)}</span><InvoiceStatusBadge status={inv.status} /></span> })),
          ]} />
        </Card>
        )}
        <Card padded={false} className="lg:col-span-3">
          <div id="mahsulotlar" className="scroll-mt-20 px-5 pt-5"><CardHeader title={isStock ? "Ishlab chiqariladi" : "Mahsulotlar"} /></div>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            {/* Sklad zayavkasida narx yo'q — narx/summa ustunlari ham chiqmaydi */}
            <thead><tr><Th>Mahsulot</Th><Th right>Miqdor</Th>{!isStock && <><Th right>Narx</Th><Th right>Summa</Th></>}<Th>Brigada</Th><Th right>Bajarildi / qoldiq</Th></tr></thead>
            <tbody>
              {o.items.map((i) => {
                // Qator bir nechta brigadaga bo'lingan bo'lishi mumkin — har brigada alohida qatorcha
                const live = i.tasks.filter((t) => t.status !== "CANCELLED"), st = itemTasks(i.qtyM3, i.tasks);
                const tq = live.reduce((s, t) => s + Number(t.qty), 0), td = live.reduce((s, t) => s + Number(t.doneQty), 0);
                return (
                  <Tr key={i.id}>
                    <Td>
                      {i.product.name}{i.block && <BlockTag name={i.block.name} className="ml-2 align-middle" />}
                      {/* «Brigadadan olish»: reys yuklanganda chiqim shu brigada omboridan */}
                      {i.bru && <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-sky-700" title="Beton shu BRU dan olinadi — reysga o'zi tushadi"><Factory size={12} /> {i.bru.name}</div>}
                      {i.stockBrigade && <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-amber-700" title="Tayyor mahsulot shu brigada omboridan beriladi — reys yuklanganda chiqim shu ombordan yoziladi"><HardHat size={12} /> {i.stockBrigade.name} omboridan</div>}
                    </Td><Td right>{qty(i.qtyM3)} {unitLabel(i.product.unit)}</Td>
                    {!isStock && <><Td right>{money(i.price)}{i.nds && <span className="ml-1 text-[11px] font-medium text-slate-500">{NDS_LABEL}</span>}</Td><Td right className="font-semibold">{money(Number(i.qtyM3) * Number(i.price))}</Td></>}
                    <Td>{live.length ? live.map((t) => <div key={t.id} className="flex flex-wrap items-center gap-1.5 py-0.5"><span>{t.brigade.name}</span>{live.length > 1 && <span className="text-xs tabular text-slate-500">{qty(t.qty)}</span>}<TaskStatusBadge status={t.status} /></div>) : <span className="text-slate-400">—</span>}{live.length > 0 && st.left > 0.0005 && <div className="mt-0.5 text-xs font-medium text-amber-700">Tayinlanmagan: {qty(st.left)} {unitLabel(i.product.unit)}</div>}</Td>
                    <Td right>{live.length ? <><span className="text-emerald-700">{qty(td)}</span> / <span className={tq - td > 0 ? "font-semibold text-amber-700" : "text-slate-400"}>{qty(Math.max(0, tq - td))}</span><div className="mt-1 ml-auto w-20"><Progress value={td} max={tq} tone={td >= tq ? "success" : "default"} /></div></> : <span className="text-slate-400">—</span>}</Td>
                  </Tr>
                );
              })}
              {!isStock && Number(o.deliveryFee) > 0 && (
                <Tr><Td>Dastavka</Td><Td /><Td /><Td right className="font-semibold">{money(o.deliveryFee)}</Td><Td /><Td /></Tr>
              )}
              {realFeeText && (
                <Tr><Td>Dastavka<div className="text-xs text-slate-500">Realizatsiyada kiritilgan{realFee.ttns.length ? ` · TTN ${realFee.ttns.join(", ")}` : ""} — zayavka jamiga kirmaydi</div>{diffText && <div className="text-xs font-semibold text-amber-700">Zayavkadagidan {diffText}</div>}</Td><Td /><Td /><Td right className="font-semibold">{money(realFee.total)}</Td><Td /><Td /></Tr>
              )}
              <tr className="bg-slate-50/70"><Td className="font-semibold">Jami</Td><Td right className="font-semibold whitespace-nowrap">{fmtUnitTotals(itemRows)}</Td>{!isStock && <><Td /><Td right className="font-semibold">{money(total)}{ndsTotal > 0 && <div className="mt-0.5 text-[11px] font-normal text-slate-500 whitespace-nowrap">shundan {NDS_LABEL}: {money(ndsTotal)}</div>}</Td></>}<Td colSpan={2} className="text-xs text-slate-500">{unassigned ? <span className="inline-flex items-center gap-1"><HardHat size={13} /> Brigada hali tayinlanmagan — {o.status === "DRAFT" ? "zayavka qabul qilingach" : ""} Ishlab chiqarish bo&apos;limida tayinlanadi</span> : <Link href="/tasks" className="inline-flex items-center gap-1 hover:underline"><HardHat size={13} /> Topshiriqlar</Link>}</Td></tr>
            </tbody>
          </table>
          </div>
        </Card>
      </div>

      <div className={`mt-5 grid grid-cols-1 gap-5 ${isStock ? "" : "lg:grid-cols-2"}`}>
        {(!isStock || o.batches.length > 0) && (
        <Card padded={false}>
          <div id="zameslar" className="scroll-mt-20 px-5 pt-5"><CardHeader title="Zameslar" icon={Factory} description={isStock ? "Zaxiraga qilingan zameslar — har biri hovlidagi erkin qoldiqni oshiradi" : undefined} /></div>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-sm">
            <thead><tr><Th>№</Th><Th>Sana</Th><Th>Smena</Th><Th right>Miqdor</Th></tr></thead>
            <tbody>
              {o.batches.length === 0 && <Empty text="Hali zames yo'q" icon={Factory} />}
              {o.batches.map((b) => <Tr key={b.id}><Td><Link href={`/production/${b.id}`} prefetch={false} className="hover:underline">{b.batchNo}</Link></Td><Td className="whitespace-nowrap">{opAt(b.date, b.createdAt)}</Td><Td>{b.shift}</Td><Td right className="whitespace-nowrap">{qty(b.qtyM3)} {unitLabel(b.product.unit)}</Td></Tr>)}
            </tbody>
          </table>
          </div>
        </Card>
        )}
        {!isStock && (
        <Card padded={false}>
          <div id="reyslar" className="scroll-mt-20 px-5 pt-5"><CardHeader title="Reyslar" icon={Truck} /></div>
          {/* Yo'ldagi mashina — sotuvchi mijozga "qayerda?" degan savolga o'zi javob bersin.
              Faol reys bo'lmasa blok o'zini ko'rsatmaydi. */}
          {ecoEnabled() && (
            <div className="px-5">
              <LiveDrivers orderRef={o.orderNo} title="Shu zayavka bo'yicha yo'lda" compact />
            </div>
          )}
          <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead><tr><Th>Reys</Th><Th>Mikser</Th><Th>Haydovchi</Th><Th right>Miqdor</Th><Th>Holat</Th></tr></thead>
            <tbody>
              {o.trips.length === 0 && <Empty text="Hali reys yo'q" icon={Truck} />}
              {o.trips.map((t) => <Tr key={t.id}><Td><Link href={`/trips/${t.id}`} prefetch={false} className="whitespace-nowrap tabular hover:underline">{dateTime(tripAt(t))}</Link>{t.ttn && <div className="text-xs text-slate-500">TTN {t.ttn}</div>}</Td><Td className="tabular"><PlateNo plate={t.vehicle.plate} /></Td><Td>{t.driver.fullName}</Td><Td right className="whitespace-nowrap">{qty(t.qtyM3)}{orderUnit ? ` ${unitLabel(orderUnit)}` : ""}</Td><Td><TripStatusBadge status={t.status} /></Td></Tr>)}
            </tbody>
          </table>
          </div>
        </Card>
        )}
      </div>
      {/* Kim ochdi, qabul qildi, tahrirladi, reys, to'lov, schyot — audit jurnalidan */}
      <ActivityLog rows={activity} className="mt-5" />
    </div>
  );
}
