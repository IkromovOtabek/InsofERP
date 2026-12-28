import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma";
import { requirePage } from "@/lib/page-guard";
import { canArchive, eventWhere } from "@/lib/kamera/access";
import { Badge, Button, Card, Empty, Input, LinkButton, PageHeader, Select, Table, Td, Th, Tr } from "@/components/ui";
import { pageOf, Pager } from "@/components/pager";
import { loadCams } from "../data";
import { CameraTabs } from "../nav";
import { DAY, dayTime, isoDay, parseDay, span } from "../tz";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kamera hodisalari" };

const TYPES: Record<string, string> = { CAMERA_DOWN: "Kamera uzildi", AGENT_DOWN: "Kompyuter uzildi" };

export default async function EventsPage({ searchParams }: { searchParams: Promise<{ kamera?: string; tur?: string; dan?: string; gacha?: string; sahifa?: string }> }) {
  const s = await requirePage("/kameralar/hodisalar");
  const q = await searchParams;
  const dan = parseDay(q.dan ?? ""), gacha = parseDay(q.gacha ?? ""), tur = q.tur && TYPES[q.tur] ? q.tur : "";
  const where: Prisma.CameraEventWhereInput = { AND: [
    await eventWhere(s),
    ...(q.kamera ? [{ cameraId: q.kamera }] : []), ...(tur ? [{ type: tur }] : []),
    ...(dan !== null ? [{ at: { gte: new Date(dan) } }] : []), ...(gacha !== null ? [{ at: { lt: new Date(gacha + DAY) } }] : []),
  ] };
  const [cams, total] = await Promise.all([loadCams(s), db.cameraEvent.count({ where })]);
  const p = pageOf(q.sahifa, total), archive = canArchive(s), open = new Set(cams.map((c) => c.id));
  const rows = await db.cameraEvent.findMany({ where, orderBy: [{ at: "desc" }, { id: "desc" }], skip: p.from, take: p.to - p.from, include: { agent: { select: { name: true } }, camera: { select: { name: true, sourceName: true } } } });
  const href = (n: number) => `/kameralar/hodisalar?${new URLSearchParams({ ...(q.kamera ? { kamera: q.kamera } : {}), ...(tur ? { tur } : {}), ...(dan !== null ? { dan: q.dan! } : {}), ...(gacha !== null ? { gacha: q.gacha! } : {}), sahifa: String(n) })}`;
  return (
    <div>
      <PageHeader title="Hodisalar" back={{ href: "/kameralar", label: "Kameralar" }} info="Kamera yoki zavod kompyuteri aloqadan chiqqan va tiklangan vaqtlar (Toshkent vaqti). Qisqa tebranishlar yozilmaydi. «Yozuv» tugmasi uzilishdan bir daqiqa oldingi joyni ochadi." />
      <CameraTabs s={s} current="/kameralar/hodisalar" />
      <Card className="mb-4">
        <form className="flex flex-wrap items-end gap-3">
          <Select name="kamera" aria-label="Kamera" defaultValue={q.kamera ?? ""} className="w-56"><option value="">Hamma kamera</option>{cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          <Select name="tur" aria-label="Hodisa turi" defaultValue={tur} className="w-48"><option value="">Hamma hodisa</option>{Object.entries(TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <Input name="dan" type="date" aria-label="Qaysi kundan" defaultValue={dan !== null ? isoDay(dan) : ""} className="w-40" />
          <Input name="gacha" type="date" aria-label="Qaysi kungacha" defaultValue={gacha !== null ? isoDay(gacha) : ""} className="w-40" />
          <Button variant="secondary">Ko&apos;rsatish</Button>
        </form>
      </Card>
      <Table>
        <thead><tr><Th>Hodisa</Th><Th>Qayerda</Th><Th>Boshlangan</Th><Th>Tiklangan</Th><Th right>Davomiyligi</Th><Th /></tr></thead>
        <tbody>
          {rows.length === 0 && <Empty text="Hodisa yo'q" />}
          {rows.map((e) => (
            <Tr key={e.id}>
              <Td><Badge color={e.endedAt ? "slate" : "red"}>{TYPES[e.type] ?? "Boshqa hodisa"}</Badge></Td>
              <Td className="font-medium">{e.camera ? e.camera.name || e.camera.sourceName : e.agent.name}</Td>
              <Td>{dayTime(e.at.getTime())}</Td>
              <Td>{e.endedAt ? dayTime(e.endedAt.getTime()) : "Hali tiklanmagan"}</Td>
              <Td right>{e.endedAt ? span(e.endedAt.getTime() - e.at.getTime()) : "—"}</Td>
              <Td right>{archive && e.cameraId && open.has(e.cameraId) && <LinkButton href={`/kameralar/arxiv?k=${e.cameraId}&t=${e.at.getTime() - 60_000}`} variant="ghost" size="sm">Yozuv</LinkButton>}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <Pager p={p} total={total} href={href} />
    </div>
  );
}
