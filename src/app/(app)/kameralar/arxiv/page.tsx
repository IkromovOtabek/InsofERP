import { Archive } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { camCaps, loadCams } from "../data";
import { CameraTabs } from "../nav";
import { ArchiveViewer } from "./viewer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kamera arxivi" };

/** `k` — kamera, `t` — vaqt (ms): hodisalar jurnalidan shu paytga o'tish uchun. */
export default async function ArchivePage({ searchParams }: { searchParams: Promise<{ k?: string; t?: string }> }) {
  const s = await requirePage("/kameralar/arxiv");
  const { k, t } = await searchParams;
  const all = await loadCams(s), now = Date.now(), want = Math.trunc(Number(t));
  const at = want > now - 366 * 86_400_000 && want < now - 20_000 ? want : now - 5 * 60_000;
  // So'ralgan kamera, bo'lmasa yozuvi borligi ma'lum bo'lgani birinchi ochiladi
  const first = all.find((c) => c.id === k) ?? all.find((c) => c.info.archive) ?? all[0];
  const cams = first ? [first, ...all.filter((c) => c !== first)] : [];
  return (
    <div>
      <PageHeader title="Arxiv" back={{ href: "/kameralar", label: "Kameralar" }}
        info={<><p>Yozuv zavoddagi registrator (yoki kameraning SD kartasi) xotirasidan olinadi va u yerda saqlangan kunlar davomida ochiladi. Vaqt — Toshkent vaqti.</p><p>Yashil bo&apos;laklar — yozuv bor joylar. Chiziqni bosing yoki suring; klaviaturada chap/o&apos;ng — 10 soniya, yuqori/past — 1 daqiqa.</p><p>2× va 4× tezlikda registrator ulgurmasa, video o&apos;zi oddiy tezlikka qaytadi.</p></>} />
      <CameraTabs s={s} current="/kameralar/arxiv" />
      {cams.length ? <ArchiveViewer key={`${k}-${t}`} cams={cams} at={at} canDownload={camCaps(s).download} zoom={t ? 2 : 0} /> : <Card><EmptyState icon={Archive} title="Ko'rsatadigan kamera yo'q" text="Kamera ulangach yozuvlari shu yerda ochiladi" /></Card>}
    </div>
  );
}
