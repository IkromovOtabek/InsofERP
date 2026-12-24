import { Cctv, Settings2 } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { visibleCameras } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { CameraGrid } from "./grid";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kameralar" };

/** Zavod kameralari: suratlar to'ri, bosilganda jonli video. Uzatish — `lib/kamera/hub.ts`. */
export default async function CamerasPage() {
  const s = await requirePage("/kameralar");
  const canSetup = canDo(s, "kamera", "settings");
  const cams = await visibleCameras();
  return (
    <div>
      <PageHeader title="Kameralar" info="Suratlar har 10 soniyada yangilanadi. Kamerani bossangiz jonli video ochiladi. Video faqat siz ko'rib turganda uzatiladi va serverda saqlanmaydi."
        action={canSetup && <LinkButton href="/kameralar/ulash" variant="secondary"><Settings2 className="size-4" />Kameralarni ulash</LinkButton>} />
      {cams.length === 0
        ? <Card><EmptyState icon={Cctv} title="Hali kamera ulanmagan" text={canSetup ? "Zavoddagi kompyuterga dastur o'rnating — videoregistratordagi kameralar shu yerda o'zi chiqadi" : "Kameralarni direktor ulaydi"}
            action={canSetup && <LinkButton href="/kameralar/ulash">Kameralarni ulash</LinkButton>} /></Card>
        : <CameraGrid cams={cams.map((c) => ({ id: c.id, name: c.name || c.sourceName, online: hub.online(c.agentId, c.ref) }))} />}
    </div>
  );
}
