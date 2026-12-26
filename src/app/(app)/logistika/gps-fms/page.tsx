import { Link2, Satellite, Truck } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { dateTime } from "@/lib/format";
import { publicOrigin } from "@/lib/public-url";
import { fmsInviteToken, syncFmsIfStale } from "@/lib/fms";
import { Badge, Card, CardHeader, Empty, PageHeader, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { AccountActions, DeviceVehicle, InviteLink } from "./forms";

export const dynamic = "force-dynamic";

const ageMin = (d: Date | null) => (d ? Math.max(0, Math.round((Date.now() - d.getTime()) / 60000)) : null);
function ageLabel(m: number | null) {
  if (m == null) return "—";
  if (m < 1) return "hozir";
  if (m < 60) return `${m} daq oldin`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} soat oldin` : `${Math.floor(h / 24)} kun oldin`;
}

/**
 * GPS integratsiya (FMS): xodimlarga yuboriladigan taklif havolasi, ulangan FMS hisoblari va qurilmalar → transport.
 * Ulanish va sinxron mantig'i — `lib/fms.ts`; xaritada qurilmalar «GPS / Monitoring» sahifasida.
 */
export default async function GpsFmsPage() {
  const s = await requireRoles(["LOGISTICS"], { module: "logistika", actions: ["gps_fms"] });
  const canEdit = canDo(s, "logistika", "gps_fms");
  await syncFmsIfStale().catch(() => null);
  const [token, { origin, fromEnv }, accounts, devices, vehicles] = await Promise.all([
    fmsInviteToken(),
    publicOrigin(),
    db.fmsAccount.findMany({ orderBy: [{ active: "desc" }, { createdAt: "desc" }], include: { _count: { select: { devices: true } } } }),
    db.fmsDevice.findMany({ where: { account: { active: true } }, orderBy: { name: "asc" }, include: { account: { select: { personName: true } } } }),
    db.vehicle.findMany({ where: { hiddenAt: null }, orderBy: { plate: "asc" }, select: { id: true, plate: true } }),
  ]);
  const url = `${origin}/fms/${token}`;
  const active = accounts.filter((a) => a.active);
  const online = devices.filter((d) => (ageMin(d.fixAt) ?? 1e9) <= 15).length;
  const linked = devices.filter((d) => d.vehicleId).length;

  return (
    <div>
      <PageHeader title="GPS integratsiya (FMS)" info="Mashinalarga o'rnatilgan FMS GPS-trekerlarini ulash. Havolani xodimlarga yuboring — ular FMS API kalitini kiritadi va qurilmalari «GPS / Monitoring» xaritasida ko'rinadi" />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Ulangan hisoblar" value={active.length} icon={Link2} />
        <StatCard label="Qurilmalar" value={devices.length} icon={Satellite} />
        <StatCard label="Signal bor (15 daq)" value={online} tone={online > 0 ? "success" : "default"} />
        <StatCard label="Transportga bog'langan" value={`${linked} / ${devices.length}`} icon={Truck} />
      </div>

      <Card className="mt-5">
        <CardHeader title="Xodimlar uchun havola" icon={Link2} info={<>
          <p>Havolani Telegram orqali haydovchi yoki mashina egasiga yuboring. U havolani ochib, ismi, telefoni va FMS kabinetidagi <b>API kalitini</b> kiritadi.</p>
          <p>API kalit: gps2.fms.uz → Sozlamalar → Foydalanuvchi (API bo&apos;limi). Bo&apos;lim ko&apos;rinmasa — FMS operatori yoqib beradi. FMS paroli so&apos;ralmaydi.</p>
          <p>Havolani yangilasangiz eskisi ishlamaydi; ulangan hisoblar o&apos;z joyida qoladi.</p>
        </>} />
        <InviteLink url={url} canEdit={canEdit} />
        {!fromEnv && <p className="mt-2 text-xs text-amber-700">APP_URL sozlanmagan — havola joriy manzildan olindi, telefonda ochilmasligi mumkin.</p>}
      </Card>

      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="Ulangan FMS hisoblari" info="Kim, qachon ulagan; oxirgi sinxron va xato. Uzilgan hisob kaliti o'chiriladi" /></div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Telefon</Th><Th right>Qurilma</Th><Th>Ulangan</Th><Th>Oxirgi sinxron</Th><Th>Holat</Th><Th /></tr></thead>
          <tbody>
            {accounts.length === 0 && <Empty text="Hali hech kim ulanmagan — havolani xodimlarga yuboring" />}
            {accounts.map((a) => (
              <Tr key={a.id}>
                <Td className="font-medium">{a.personName}</Td>
                <Td className="tabular">{a.phone ?? "—"}</Td>
                <Td right className="tabular">{a._count.devices}</Td>
                <Td className="tabular text-sm">{dateTime(a.createdAt)}</Td>
                <Td className="text-sm">{ageLabel(ageMin(a.lastSyncAt))}</Td>
                <Td>
                  {!a.active ? <Badge color="slate">Uzilgan</Badge> : a.lastError ? <Badge color="red">Xato</Badge> : <Badge color="green">Ulangan</Badge>}
                  {a.active && a.lastError && <div className="max-w-[16rem] text-xs text-red-600">{a.lastError}</div>}
                </Td>
                <Td right>{a.active && <AccountActions id={a.id} canEdit={canEdit} />}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="GPS qurilmalar" icon={Satellite} info="Davlat raqami transport raqamiga mos kelsa — o'zi bog'lanadi. Mos kelmasa, ro'yxatdan tanlang: shunda xaritada transport raqami chiqadi" /></div>
        <Table>
          <thead><tr><Th>Qurilma (FMS)</Th><Th>IMEI</Th><Th>Transport</Th><Th right>Tezlik</Th><Th>Oxirgi signal</Th><Th>Kim ulagan</Th></tr></thead>
          <tbody>
            {devices.length === 0 && <Empty text="Qurilma yo'q" />}
            {devices.map((d) => {
              const m = ageMin(d.fixAt);
              return (
                <Tr key={d.imei}>
                  <Td><div className="font-medium">{d.name}</div>{d.plate && d.plate !== d.name && <div className="text-xs text-slate-500"><PlateNo plate={d.plate} /></div>}</Td>
                  <Td className="tabular text-xs text-slate-500">{d.imei}</Td>
                  <Td><DeviceVehicle imei={d.imei} vehicleId={d.vehicleId} vehicles={vehicles} canEdit={canEdit} /></Td>
                  <Td right className="tabular">{d.speedKmh != null ? `${d.speedKmh} km/s` : "—"}</Td>
                  <Td>{d.lat == null ? <Badge color="slate">nuqta yo&apos;q</Badge> : <Badge color={(m ?? 1e9) <= 15 ? "green" : "amber"}>{ageLabel(m)}</Badge>}</Td>
                  <Td className="text-sm">{d.account.personName}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
