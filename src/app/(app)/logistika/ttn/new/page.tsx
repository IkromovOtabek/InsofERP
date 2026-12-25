import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { isoDate } from "@/lib/format";
import { nextWaybillNo } from "@/lib/waybill";
import { PageHeader } from "@/components/ui";
import { TtnForm } from "../ttn-form";
import { ttnOptions } from "../data";
import { OpenOrders } from "../open-orders";

export default async function NewTtn() {
  const s = await requirePage("/logistika/ttn");
  if (!canDo(s, "logistika", "ttn")) redirect("/logistika/ttn");
  const [options, no, me] = await Promise.all([
    ttnOptions(), nextWaybillNo(), db.user.findUnique({ where: { id: s.userId }, select: { fullName: true } }),
  ]);
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/logistika/ttn", label: "TTN" }} title="Yangi yuk xati" info="Sariq kataklarni to'ldiring. «Realizatsiyaga yozish» — saqlaydi va qatorlarni realizatsiyaga o'tkazadi; chop etish TTN kartasida. Yuk o'z skladimizga ketayotgan bo'lsa — «Skladga»: sotuv yozilmaydi, yuk bir skladdan chiqib ikkinchisiga kiradi." />
      <TtnForm id={null} options={options} initial={{
        no, date: isoDate(), orderId: "", customerName: "", refName: "", loadPlace: "", fromWarehouseId: "", toWarehouseId: "", destination: "", vehicle: "", driverId: "", driverName: "",
        payGroup: "BANK", seller: me?.fullName ?? "", delivery: "", note: "", lines: [],
      }} />
      <OpenOrders orders={options.orders} today={isoDate()} />
    </div>
  );
}
