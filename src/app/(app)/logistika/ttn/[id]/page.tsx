import Link from "next/link";
import { notFound } from "next/navigation";
import { Printer, Send } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { dateTime, isoDate } from "@/lib/format";
import { waybillStatus } from "@/lib/waybill";
import { waybillNoText } from "@/lib/waybill-no";
import { Badge, Callout, LinkButton, PageHeader } from "@/components/ui";
import { ConfirmButton } from "@/app/(app)/payments/confirm-button";
import { TtnForm } from "../ttn-form";
import { ttnOptions } from "../data";
import { cancelWaybillAction, postWaybillAction, reopenWaybillAction } from "../actions";
import { orderRest } from "@/lib/order-rest";
import { TripVideo } from "@/components/trip-video";
import { OrderRestButton } from "@/components/order-rest-dialog";

export default async function TtnCard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ xato?: string; yozildi?: string }> }) {
  const s = await requirePage("/logistika/ttn");
  const { id } = await params;
  const { xato, yozildi } = await searchParams;
  const w = await db.waybill.findUnique({ where: { id }, include: { lines: { orderBy: { pos: "asc" } } } });
  if (!w) notFound();
  const can = canDo(s, "logistika", "ttn");
  const options = await ttnOptions({ excludeWaybillId: w.id, keepOrderId: w.orderId });
  // Tanlangan zayavka ochiq ro'yxatdan chiqib ketgan bo'lsa ham ko'rinsin
  if (w.orderId && !options.orders.some((o) => o.id === w.orderId)) {
    const o = await db.order.findUnique({ where: { id: w.orderId }, select: { orderNo: true, deliveryDate: true, deliveryTime: true, customer: { select: { name: true } } } });
    if (o) options.orders.unshift({ id: w.orderId, customerName: o.customer.name, orderNo: o.orderNo, date: isoDate(o.deliveryDate), time: o.deliveryTime ?? "", restText: "", restShort: "", destination: "", payGroup: w.payGroup, loadPlace: w.loadPlace ?? "", lines: [] });
  }
  const st = waybillStatus(w);
  const users = await db.user.findMany({ where: { id: { in: [w.createdById, w.postedById, w.cancelledById].filter((x): x is string => !!x) } }, select: { id: true, fullName: true } });
  const who = (uid: string | null) => users.find((u) => u.id === uid)?.fullName ?? "—";
  const draft = w.status === "DRAFT";
  // Qoldiq markazi: zayavkaning TTN yozilmagan qismi — istalgan vaqtda ko'chirish / boshqa zayavkaga / bekor qilish
  const rest = w.orderId && w.status !== "CANCELLED" ? (await orderRest([w.orderId])).get(w.orderId) : undefined;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/logistika/ttn", label: "TTN" }} title={`Yuk xati №${waybillNoText(w)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge color={st.tone === "green" ? "green" : st.tone === "red" ? "red" : "slate"}>{st.label}</Badge>
            {rest?.hasRest && w.orderId && <OrderRestButton orderId={w.orderId} restText={rest.restText} />}
            {w.status !== "CANCELLED" && <LinkButton variant={w.status === "POSTED" ? "primary" : "secondary"} href={`/logistika/ttn/${w.id}/print`}><Printer size={16} /> Chop etish</LinkButton>}
            {can && draft && w.lines.length > 0 && (
              <ConfirmButton action={postWaybillAction.bind(null, w.id)} question={w.toWarehouseId ? `Saqlangan yuk «${w.customerName}» skladiga ko'chirilsinmi?` : "Saqlangan qatorlar realizatsiyaga yozilsinmi?"} icon={<Send size={16} />} label={w.toWarehouseId ? "Skladga ko'chirish" : "Realizatsiyaga yozish"} />
            )}
            {can && w.status === "POSTED" && (
              <ConfirmButton action={reopenWaybillAction.bind(null, w.id)} question={w.toWarehouseId ? "Yuk chiqqan skladiga qaytadi, yuk xati qoralama bo'ladi. Haydovchi reysi va haqi joyida qoladi. Davom etilsinmi?" : "Realizatsiya qatorlari o'chadi (sklad va Hisob varag'i ham qaytadi), yuk xati qoralamaga qaytadi. Davom etilsinmi?"} label="Tahrirga qaytarish" okText="Qaytarildi" />
            )}
            {can && w.status !== "CANCELLED" && (
              <ConfirmButton action={cancelWaybillAction.bind(null, w.id)} reason="required" question="Yuk xatini bekor qilish sababi?" label="Bekor qilish" okText="Bekor qilindi" />
            )}
          </div>
        } />
      {xato && <Callout tone="danger" title={w.toWarehouseId ? "Skladga ko'chirilmadi" : "Realizatsiyaga yozilmadi"}>{xato}</Callout>}
      {w.status === "POSTED" && (
        <Callout tone="success" title={yozildi ? (w.toWarehouseId ? "Saqlandi va skladga ko'chirildi" : "Saqlandi va realizatsiyaga yozildi") : undefined}>
          {yozildi && <div className="mb-2"><LinkButton href={`/logistika/ttn/${w.id}/print`}><Printer size={16} /> Chop etish</LinkButton></div>}
          {w.toWarehouseId ? <>«{w.customerName}» skladiga ko&apos;chirilgan</> : "Realizatsiyaga yozilgan"}: {dateTime(w.postedAt!)}, {who(w.postedById)}.{" "}
          {w.toWarehouseId ? <Link className="font-medium underline" href={`/stock?bolim=hovli&wh=${w.toWarehouseId}#hovli`}>Hovlida ko&apos;rish</Link> : <Link className="font-medium underline" href={`/sales/realizatsiya?from=${isoDate(w.date)}&to=${isoDate(w.date)}&q=${encodeURIComponent(w.no)}`}>Realizatsiyada ko&apos;rish</Link>}
        </Callout>
      )}
      {w.status === "CANCELLED" && <Callout tone="danger">Bekor qilingan: {dateTime(w.cancelledAt!)}, {who(w.cancelledById)} — {w.cancelReason}</Callout>}
      <TtnForm id={w.id} options={options} readOnly={!can || !draft} initial={{
        no: w.no, date: isoDate(w.date), orderId: w.orderId ?? "", customerName: w.customerName, refName: w.refName ?? "", loadPlace: w.loadPlace ?? "",
        fromWarehouseId: w.fromWarehouseId ?? "", toWarehouseId: w.toWarehouseId ?? "", destination: w.destination ?? "", vehicle: w.vehicle ?? "", driverId: w.driverId ?? "", driverName: w.driverName ?? "", payGroup: w.payGroup,
        seller: w.seller ?? "", delivery: Number(w.delivery) ? String(Number(w.delivery)) : "", note: w.note ?? "",
        lines: w.lines.map((l) => ({ productName: l.productName, unit: l.unit, qty: String(Number(l.qty)), price: String(Number(l.price)), note: l.note ?? "" })),
      }} />
      <TripVideo session={s} bruName={w.loadPlace} loadedAt={w.createdAt} leftAt={w.createdAt} />
      <p className="text-xs text-slate-500">Yozgan: {who(w.createdById)}, {dateTime(w.createdAt)}</p>
    </div>
  );
}
