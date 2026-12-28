import { PlugZap, Server } from "lucide-react";
import { requireRoles } from "@/lib/page-guard";
import { Badge, Callout, Card, CardHeader, EmptyState, LinkButton, PageHeader, Table, Td, Th, Tr } from "@/components/ui";
import { CameraTabs } from "../nav";
import { dayTime } from "../tz";
import { loadAgents } from "../ulash/agents";
import { AgentActions } from "../ulash/forms";
import { RemoveDevice } from "./remove-device";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kamera qurilmalari" };

const TYPES: Record<string, string> = { nvr: "NVR", dvr: "DVR", camera: "IP kamera" };

export default async function DevicesPage() {
  const s = await requireRoles([], { module: "kamera", actions: ["settings"] });
  const agents = await loadAgents();
  return (
    <div>
      <PageHeader title="Qurilmalar" back={{ href: "/kameralar", label: "Kameralar" }} info="Zavod kompyuterlari va ularga ulangan registrator yoki kameralar. Qurilma paroli ERP bazasida saqlanmaydi, faqat o'sha kompyuterda shifrlangan holda turadi."
        action={<LinkButton href="/kameralar/ulash"><PlugZap className="size-4" />Qurilma ulash</LinkButton>} />
      <CameraTabs s={s} current="/kameralar/qurilmalar" />
      {agents.length === 0 && <Card><EmptyState icon={Server} title="Hali kompyuter ulanmagan" action={<LinkButton href="/kameralar/ulash">Ulashni boshlash</LinkButton>} /></Card>}
      <div className="space-y-5">
        {agents.map((a) => (
          <Card key={a.id}>
            <CardHeader title={a.name} icon={Server} description={[a.version && `versiya ${a.version}`, `${a.cameras.length} ta kamera`, a.mark && `kalit izi: ${a.mark}`].filter(Boolean).join(" · ")}
              action={a.alive ? <Badge color="green">Aloqada</Badge> : a.lastSeenAt ? <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><Badge color="red">Aloqa yo&apos;q</Badge>oxirgi: {dayTime(a.lastSeenAt.getTime())}</span> : <Badge>O&apos;rnatilmagan</Badge>} />
            {a.keyMismatch && <Callout tone="danger" title="Dastur kaliti o'zgargan">Dasturni o&apos;zingiz qayta o&apos;rnatgan bo&apos;lsangiz, pastdan yangi faylni olib ishga tushiring. O&apos;rnatmagan bo&apos;lsangiz, kompyuterni tekshiring.</Callout>}
            {a.recorders.length === 0
              ? <p className="mb-4 text-sm text-slate-500">Bu kompyuterga hali qurilma ulanmagan</p>
              : <Table className="mb-4">
                <thead><tr><Th>IP manzil</Th><Th>Qurilma</Th><Th>Turi</Th><Th>Seriya raqami</Th><Th right>Kamera</Th><Th>Holat</Th><Th /></tr></thead>
                <tbody>
                  {a.recorders.map((r) => (
                    <Tr key={r.id}>
                      <Td className="font-medium">{r.host}</Td>
                      <Td>{[r.brand, r.model].filter(Boolean).join(" ") || "noma'lum"}</Td>
                      <Td>{(r.type && TYPES[r.type]) || "noma'lum"}</Td>
                      <Td>{r.serial || "noma'lum"}</Td>
                      <Td right>{r.channels}</Td>
                      <Td>{!a.alive ? <Badge>Noma&apos;lum</Badge> : r.error ? <><Badge color="red">Xato</Badge><div className="text-xs text-red-600">{r.error}</div></> : <Badge color="green">Ishlayapti</Badge>}</Td>
                      <Td right>{a.alive && a.fresh && <RemoveDevice agentId={a.id} id={r.id} name={r.host} />}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>}
            <AgentActions id={a.id} name={a.name} />
          </Card>
        ))}
      </div>
    </div>
  );
}
