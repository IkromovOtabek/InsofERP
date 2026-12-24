import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { pathAllowed } from "@/lib/nav";
import { Card, CardHeader, LinkButton, PageHeader } from "@/components/ui";
import { SettingsForm } from "./settings-form";
import { activeBrus } from "@/lib/brigades";
import Link from "next/link";
import { DRUM_MAX_MIN } from "@/lib/logistics";

/** Menyudan olingan bo'limlar (`lib/nav.ts` da `hidden`) — ma'lumoti joyida, shu yerdan ochiladi. */
const ARCHIVE = [
  { href: "/trips", label: "Reyslar" },
  { href: "/logistika/haydovchilar", label: "Haydovchilar" },
  { href: "/logistika/kalendar", label: "Dispetcher kalendari" },
  { href: "/mexanik-sorovlar", label: "Mexanik so'rovlari" },
  { href: "/logistika/monitoring", label: "GPS / Monitoring" },
];

export const dynamic = "force-dynamic";

/** Logistika sozlamalari: kechikish/GPS/yuklash chegaralari, smena, ETA uchun o'rtacha tezlik. */
export default async function LogisticsSettingsPage() {
  const me = await requireRoles(["LOGISTICS"], { module: "logistika" });
  const [s, brus] = await Promise.all([db.companySettings.findUnique({ where: { id: "main" } }), activeBrus()]);
  const archive = ARCHIVE.filter((a) => pathAllowed(a.href, me.role, me.perms));
  return (
    <div>
      <PageHeader title="Logistika sozlamalari" info="Dashbord, ogohlantirishlar, kalendar va hisobotlar shu qiymatlarga qaraydi" />
      <Card>
        <CardHeader title="Chegaralar" info={<>
          <p>Zavod nuqtasi (masofa hisobi uchun) — umumiy Sozlamalarda, direktor belgilaydi.</p>
          <p>Baraban vaqti (beton yuklangandan quyilishigacha): <b>{DRUM_MAX_MIN} daqiqa</b> — o&apos;zgarmas qoida; 80% dan e&apos;tibor, oshsa kritik ogohlantirish (faqat mikserdagi beton).</p>
          <p>GPS ogohlantirishlari (yo&apos;ldagi mashina, har daqiqada tekshiriladi): &quot;GPS jim&quot;, &quot;uzoq turibdi&quot; va &quot;yo&apos;ldan chiqdi&quot; holatlari logistikaga bir marta xabar bo&apos;lib keladi va holat o&apos;tgach o&apos;zi yopiladi. Yo&apos;ldan chiqish haydovchi ilovasida qurilgan marshrut bo&apos;yicha tekshiriladi.</p>
          <p>&quot;O&apos;rtacha tezlik&quot; GPS soxtaligini tekshirishda ham ishlatiladi: obyektgacha to&apos;g&apos;ri chiziq masofasini shu tezlikdan tez bosib o&apos;tgan reysga &quot;shubhali tez yetkazish&quot; muammosi yoziladi.</p>
        </>} />
        <SettingsForm v={{
          lateWarnMin: s?.lateWarnMin ?? 15, lateCritMin: s?.lateCritMin ?? 45, gpsSilentMin: s?.gpsSilentMin ?? 15, loadedWarnMin: s?.loadedWarnMin ?? 30,
          assignLeadMin: s?.assignLeadMin ?? 60, shiftStartHour: s?.shiftStartHour ?? 8, shiftEndHour: s?.shiftEndHour ?? 20, avgSpeedKmh: s?.avgSpeedKmh ?? 35,
          stopAlertMin: s?.stopAlertMin ?? 20, offRouteM: s?.offRouteM ?? 500,
        }} />
      </Card>
      <Card className="mt-5">
        <CardHeader title="BRU ro'yxati" info="Beton qorishma uzellari — brigada kabi «Brigadalar» sahifasida (Turi: BRU) ochiladi: a'zolari, brigadiri bo'ladi. Zayavkada beton qatori qaysi BRU dan olinishi majburiy tanlanadi, reysga va nakladnoyga o'tadi, BRU varag'iga (Ish haqi → Tabel) yetkazilgan m³ tushadi" />
        <div className="text-sm">
          {brus.length ? <span className="font-medium">{brus.map((b) => b.name).join(", ")}</span> : <span className="text-slate-500">BRU yo&apos;q</span>}
          {" · "}<Link href="/brigades" className="text-brand-700 underline">Brigadalar sahifasida tahrirlash</Link>
        </div>
      </Card>
      {archive.length > 0 && (
        <Card className="mt-5">
          <CardHeader title="Arxivlangan bo'limlar" info="Menyudan olingan sahifalar. Ma'lumotlar o'chirilmagan, eski yozuvlar va havolalar ishlaydi." />
          <div className="flex flex-wrap gap-2">
            {archive.map((a) => <LinkButton key={a.href} href={a.href} variant="secondary" size="sm">{a.label}</LinkButton>)}
          </div>
        </Card>
      )}
    </div>
  );
}
