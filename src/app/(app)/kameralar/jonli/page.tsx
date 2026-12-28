import { Cctv } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { camCaps, loadCams } from "../data";
import { CameraTabs } from "../nav";
import { LiveWall } from "../wall";

export const dynamic = "force-dynamic";
export const metadata = { title: "Jonli kuzatuv" };

export default async function LivePage() {
  const s = await requirePage("/kameralar/jonli");
  const cams = await loadCams(s);
  return (
    <div>
      <PageHeader title="Jonli kuzatuv" back={{ href: "/kameralar", label: "Kameralar" }}
        info={<><p>Katakni bossangiz kamera katta oynada tiniq sifatda ochiladi, shu payt devor to&apos;xtab turadi.</p><p>Kataklar joyini sudrab yoki «Joyini almashtirish» tugmasi bilan o&apos;zgartiring: avval birinchi, keyin ikkinchi kamerani bosing. Tartib shu brauzerda saqlanadi.</p><p>«Jonli» belgisi faqat tasvir haqiqatan kelib turganda chiqadi. Boshqa oynaga o&apos;tsangiz video uzatilmaydi.</p></>} />
      <CameraTabs s={s} current="/kameralar/jonli" />
      {cams.length ? <LiveWall cams={cams} caps={camCaps(s)} /> : <Card><EmptyState icon={Cctv} title="Ko'rsatadigan kamera yo'q" text="Kamera ulangach shu yerda chiqadi" /></Card>}
    </div>
  );
}
