import { MonitorDown } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { Callout, Card, CardHeader, PageHeader } from "@/components/ui";
import { Fold } from "@/components/fold";
import { CameraTabs } from "../nav";
import { loadAgents } from "./agents";
import { NewAgent } from "./forms";
import { ConnectWizard } from "./wizard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kamera ulash" };

const Install = () => (
  <>
    <ol className="mb-4 list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
      <li>O&apos;rnatish faylini oling va kameralar turgan tarmoqdagi doim yoniq kompyuterga o&apos;tkazing.</li>
      <li>Windows&apos;da faylni ikki marta bosib, ruxsat bering. Mac&apos;da uni pastda chiqadigan buyruq bilan oching.</li>
      <li>Kompyuter aloqaga chiqqach, shu sahifada qurilmani qidiring va ulang.</li>
    </ol>
    <NewAgent />
    <div className="mt-4"><Callout tone="warning">Fayl ichida ulanish kaliti bor, uni boshqalarga yubormang. Kompyuter uyqu rejimiga o&apos;tmaydigan qilib sozlangan bo&apos;lsin.</Callout></div>
  </>
);

export default async function ConnectCamerasPage() {
  const s = await requireRoles([], { module: "kamera", actions: ["settings"] });
  const [agents, sites] = await Promise.all([loadAgents(), db.cameraSite.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }], select: { id: true, name: true } })]);
  return (
    <div>
      <PageHeader title="Kamera ulash" back={{ href: "/kameralar", label: "Kameralar" }} />
      <CameraTabs s={s} current="/kameralar/ulash" />
      {agents.length === 0
        ? <Card><CardHeader title="Zavod kompyuterini ulash" icon={MonitorDown} info="ERP serveri zavod ichki tarmog'idagi kameralarga to'g'ridan-to'g'ri ulana olmaydi. Shuning uchun zavoddagi bitta kompyuterda kichik dastur ishlaydi: u kameralarga ulanadi va tasvirni ERP'ga o'zi yuboradi. Routerda port ochish kerak emas." /><Install /></Card>
        : <>
          <ConnectWizard sites={sites} agents={agents.map((a) => ({ id: a.id, name: a.name, version: a.version, alive: a.alive, fresh: a.fresh, publicKey: a.publicKey, keyMismatch: a.keyMismatch, mark: a.mark, cameras: a.cameras.filter((c) => !c.hidden).map((c) => ({ id: c.id, name: c.name || c.sourceName })) }))} />
          <Card padded={false} className="mt-5 overflow-hidden"><Fold title="Yana bir kompyuter qo'shish"><div className="px-5 pb-4 pt-2"><Install /></div></Fold></Card>
        </>}
    </div>
  );
}
