import { Cctv, Download, MonitorDown } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { dateTime } from "@/lib/format";
import { activeBrus } from "@/lib/brigades";
import { hub } from "@/lib/kamera/hub";
import { Badge, Callout, Card, CardHeader, Empty, PageHeader, Table, Td, Th, Tr } from "@/components/ui";
import { AgentActions, CameraRow, NewAgent } from "./forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kameralarni ulash" };

type Recorder = { id: string; brand: string; model: string; host: string; error: string | null; channels: number };

export default async function ConnectCamerasPage() {
  await requireRoles([], { module: "kamera", actions: ["settings"] });
  const agents = await db.cameraAgent.findMany({ where: { active: true }, orderBy: { createdAt: "asc" }, include: { cameras: { orderBy: [{ sort: "asc" }, { ref: "asc" }] } } });
  const brus = await activeBrus();
  const cams = agents.flatMap((a) => a.cameras.map((c) => ({ ...c, online: hub.online(a.id, c.ref) })));
  return (
    <div>
      <PageHeader title="Kameralarni ulash" back={{ href: "/kameralar", label: "Kameralar" }} />
      <Card>
        <CardHeader title={agents.length ? "Yana bir kompyuter qo'shish" : "Zavod kompyuterini ulash"} icon={MonitorDown} />
        <ol className="mb-4 list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
          <li>O&apos;rnatish faylini oling va videoregistrator turgan tarmoqdagi doim yoniq <b>Windows</b> kompyuterga o&apos;tkazing.</li>
          <li>Faylni ikki marta bosing va ruxsat bering. Kerakli dasturlar (Node.js, ffmpeg) o&apos;zi o&apos;rnatiladi.</li>
          <li>Ochilgan sahifada «Tarmoqdan qidirish»ni bosing, registratorni tanlang va parolini kiriting.</li>
          <li>Agar shu kompyuterda go2rtc ishlayotgan bo&apos;lsa, «go2rtc orqali ulash» → «Oqimlarni olish» orqali ham kamera tanlashingiz mumkin. Bu usulda arxiv ochilmaydi.</li>
          <li>Kameralar shu yerda o&apos;zi paydo bo&apos;ladi.</li>
        </ol>
        <NewAgent />
        <div className="mt-4"><Callout tone="warning">Fayl ichida ulanish kaliti bor — uni boshqalarga yubormang. Kompyuter uyqu rejimiga o&apos;tmaydigan qilib sozlangan bo&apos;lsin.</Callout></div>
      </Card>

      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="Kompyuterlar va registratorlar" icon={Download} info="Registrator paroli faqat zavod kompyuterida saqlanadi. Uni almashtirish yoki yangi registrator qo'shish — o'sha kompyuterda http://127.0.0.1:8377 sahifasida." /></div>
        <Table>
          <thead><tr><Th>Kompyuter</Th><Th>Holat</Th><Th>Registratorlar</Th><Th right>Kamera</Th><Th /></tr></thead>
          <tbody>
            {agents.length === 0 && <Empty text="Hali kompyuter ulanmagan" />}
            {agents.map((a) => (
              <Tr key={a.id}>
                <Td className="font-medium">{a.name}{a.version && <div className="text-xs font-normal text-slate-500">versiya {a.version}</div>}</Td>
                <Td>{hub.alive(a.id) ? <Badge color="green">Aloqada</Badge> : a.lastSeenAt ? <><Badge color="red">Aloqa yo&apos;q</Badge><div className="text-xs text-slate-500">oxirgi: {dateTime(a.lastSeenAt)}</div></> : <Badge>O&apos;rnatilmagan</Badge>}</Td>
                <Td>{((a.recorders ?? []) as Recorder[]).map((r) => <div key={r.id} className="text-sm">{r.host} · {[r.brand, r.model].filter(Boolean).join(" ") || "aniqlanmagan"}{r.error && <div className="text-xs text-red-600">{r.error}</div>}</div>)}</Td>
                <Td right className="tabular">{a.cameras.length}</Td>
                <Td right><AgentActions id={a.id} name={a.name} /></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      {cams.length > 0 && (
        <Card padded={false} className="mt-5">
          <div className="px-5 pt-5"><CardHeader title="Kameralar" icon={Cctv} info="Nom bo'sh qolsa registratordagi nom ko'rinadi. Tartib raqami kichik kamera oldin turadi. «Ko'rinsin» olib tashlansa, kamera hech kimga ko'rinmaydi. «Yuklash» yoki «Darvoza» tanlansa, reys va TTN sahifasida shu kameraning o'sha paytdagi yozuvi ochiladi." /></div>
          <Table>
            <thead><tr><Th>Registratordagi nom</Th><Th>Holat</Th><Th>Nomi, tartibi, ko&apos;rinishi</Th></tr></thead>
            <tbody>
              {cams.map((c) => (
                <Tr key={c.id}>
                  <Td className="font-medium">{c.sourceName}</Td>
                  <Td>{c.online === false ? <Badge color="red">Aloqa yo&apos;q</Badge> : c.online ? <Badge color="green">Ishlayapti</Badge> : <Badge>Noma&apos;lum</Badge>}</Td>
                  <Td><CameraRow cam={c} brus={brus} /></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
