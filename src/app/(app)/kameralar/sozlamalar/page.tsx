import { Building2, Cctv } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { activeBrus } from "@/lib/brigades";
import { canManage, canPlayback } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";
import { parsePerms } from "@/lib/perms-parse";
import { effectiveRole } from "@/lib/tenant";
import { Badge, Card, CardHeader, Empty, PageHeader, Table, Td, Th, Tr } from "@/components/ui";
import { Fold } from "@/components/fold";
import { CameraTabs } from "../nav";
import { CameraRow, SiteForm } from "./forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kamera sozlamalari" };

export default async function CameraSettingsPage() {
  const s = await requireRoles([], { module: "kamera", actions: ["settings"] });
  const sites = await db.cameraSite.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }], select: { id: true, name: true, sort: true, userIds: true } });
  const chosen = new Set(sites.flatMap((x) => x.userIds));
  const [cams, brus, staff] = await Promise.all([
    db.camera.findMany({ where: { removedAt: null, agent: { active: true } }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }, { ref: "asc" }], select: { id: true, agentId: true, ref: true, name: true, sourceName: true, sort: true, hidden: true, place: true, bruId: true, siteId: true, location: true } }),
    activeBrus(),
    db.user.findMany({ where: { OR: [{ isActive: true }, { id: { in: [...chosen] } }] }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, role: true, perms: true, isActive: true } }),
  ]);
  // Sozlay oladiganlar hammasini ko'radi — ro'yxatda faqat cheklash mumkin bo'lganlar (va avval belgilanganlar, bo'shatilgani ham:
  // saqlashda tushib qolsa ro'yxat bo'shab, obyekt hammaga ochilib ketardi)
  const users = staff.filter((u) => {
    const w = { role: effectiveRole(u.role), perms: parsePerms(u.perms) };
    return chosen.has(u.id) || (canPlayback(w) && !canManage(w));
  }).map((u) => ({ id: u.id, name: u.isActive ? u.fullName : `${u.fullName} (bo'shatilgan)` }));
  return (
    <div>
      <PageHeader title="Sozlamalar" back={{ href: "/kameralar", label: "Kameralar" }} />
      <CameraTabs s={s} current="/kameralar/sozlamalar" />
      <Card>
        <CardHeader title="Obyektlar" icon={Building2} info={<><p>Obyekt — filial, zavod yoki hovli. Xodim belgilanmasa, obyekt kameralarini kamera ruxsati bor hamma ko&apos;radi. Belgilansa, faqat o&apos;sha xodimlar va kameralarni sozlay oladiganlar ko&apos;radi.</p><p>Kamida bitta obyekt cheklangan bo&apos;lsa, obyektsiz kameralar faqat sozlay oladiganlarga ko&apos;rinadi. Kamerasi bor obyekt o&apos;chirilmaydi.</p></>} />
        {sites.map((x) => (
          <Fold key={x.id} title={x.name} meta={`${cams.filter((c) => c.siteId === x.id).length} ta kamera · ${x.userIds.length ? `${x.userIds.length} xodim` : "hammaga ochiq"}`} className="-mx-5 border-b border-slate-100">
            <div className="px-5 pb-4 pt-1"><SiteForm site={x} users={users} /></div>
          </Fold>
        ))}
        <div className={sites.length ? "pt-5" : undefined}><SiteForm users={users} /></div>
      </Card>
      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="Kameralar" icon={Cctv} info="Nom bo'sh qolsa registratordagi nom ko'rinadi. Tartib raqami kichik kamera oldin turadi. «Ko'rinsin» olib tashlansa, kamera hech kimga ko'rinmaydi. «Yuklash» yoki «Darvoza» tanlansa, reys va TTN sahifasida shu kameraning o'sha paytdagi yozuvi ochiladi." /></div>
        <Table>
          <thead><tr><Th>Registratordagi nom</Th><Th>Holat</Th><Th>Nomi, obyekti, joyi, tartibi, ko&apos;rinishi</Th></tr></thead>
          <tbody>
            {cams.length === 0 && <Empty text="Hali kamera ulanmagan" />}
            {cams.map((c) => {
              const online = hub.online(c.agentId, c.ref);
              return (
                <Tr key={c.id}>
                  <Td className="font-medium">{c.sourceName}</Td>
                  <Td>{online === false ? <Badge color="red">Aloqa yo&apos;q</Badge> : online ? <Badge color="green">Ishlayapti</Badge> : <Badge>Noma&apos;lum</Badge>}</Td>
                  <Td><CameraRow cam={c} brus={brus} sites={sites} /></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
