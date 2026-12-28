import { BellRing, Cctv, CircleCheck, CircleDot, PlugZap, VideoOff } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { canManage } from "@/lib/kamera/access";
import { cameraStats } from "@/lib/kamera/stats";
import { pathAllowed } from "@/lib/nav";
import { Badge, Card, EmptyState, LinkButton, PageHeader, Section, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { camCaps, loadCams } from "./data";
import { CameraGrid } from "./grid";
import { CameraTabs } from "./nav";
import { dayTime, span } from "./tz";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kameralar" };

/** Zavod kameralari: holat raqamlari, oxirgi uzilishlar va suratlar to'ri, bosilganda jonli video. Uzatish — `lib/kamera/hub.ts`. */
export default async function CamerasPage() {
  const s = await requirePage("/kameralar");
  const manage = canManage(s);
  const [cams, st] = await Promise.all([loadCams(s), cameraStats(s)]);
  const events = pathAllowed("/kameralar/hodisalar", s.role, s.perms) ? "/kameralar/hodisalar" : undefined;
  const allUnknown = st.unknown === st.total, recUnknown = st.recordingUnknown === st.total;
  return (
    <div>
      <PageHeader title="Kameralar" info="Suratlar har 10 soniyada yangilanadi. Kamerani bossangiz jonli video ochiladi. Video faqat siz ko'rib turganda uzatiladi va serverda saqlanmaydi. «Yozib borilmoqda» — registrator oxirgi 15 daqiqada yozuv qilgani tasdiqlangan kameralar." />
      <CameraTabs s={s} current="/kameralar" />
      {st.total === 0
        ? <Card><EmptyState icon={Cctv} title="Hali kamera ulanmagan" text={manage ? "Zavod kompyuterini ulang, registrator yoki kamerani toping va kanallarini tanlang" : "Sizga ochiq kamera yo'q — direktordan so'rang"}
            action={manage && <LinkButton href="/kameralar/ulash"><PlugZap className="size-4" />Kamera ulash</LinkButton>} /></Card>
        : <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard small label="Jami kamera" value={st.total} icon={Cctv} />
            <StatCard small label="Aloqada" value={allUnknown ? "noma'lum" : st.online} icon={CircleCheck} tone={st.online ? "success" : "default"} hint={!allUnknown && st.unknown ? `${st.unknown} tasi noma'lum` : undefined} />
            <StatCard small label="Aloqa yo'q" value={allUnknown ? "noma'lum" : st.offline} icon={VideoOff} tone={st.offline ? "danger" : "default"} />
            <StatCard small label="Yozib borilmoqda" value={recUnknown ? "noma'lum" : st.recording} icon={CircleDot} hint={!recUnknown && st.recordingUnknown ? `${st.recordingUnknown} tasi noma'lum` : undefined} />
            <StatCard small label="Bugungi hodisalar" value={st.eventsToday} icon={BellRing} href={events} />
          </div>
          <Section title="Kameralar"><CameraGrid cams={cams} caps={camCaps(s)} /></Section>
          {st.recentDown.length > 0 && (
            <Section title="Oxirgi uzilishlar" action={events && <LinkButton href={events} variant="ghost" size="sm">Hammasi</LinkButton>}>
              <Table>
                <thead><tr><Th>Kamera yoki kompyuter</Th><Th>Uzilgan</Th><Th>Tiklangan</Th><Th right>Davomiyligi</Th></tr></thead>
                <tbody>
                  {st.recentDown.map((e) => (
                    <Tr key={e.id}>
                      <Td className="font-medium">{e.name}</Td><Td>{dayTime(e.at.getTime())}</Td>
                      <Td>{e.endedAt ? dayTime(e.endedAt.getTime()) : <Badge color="red">Hali tiklanmagan</Badge>}</Td>
                      <Td right>{e.endedAt ? span(e.endedAt.getTime() - e.at.getTime()) : "—"}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </Section>
          )}
        </>}
    </div>
  );
}
