import Link from "next/link";
import { FileText, Plus } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { dateRu, fmtNum, fmtTiyin } from "@/lib/format";
import { waybillStatus, waybillTotals } from "@/lib/waybill";
import { waybillNoText } from "@/lib/waybill-no";
import { Badge, EmptyState, LinkButton, PageHeader, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { SectionTabs } from "@/components/section-tabs";

const TABS = [
  { key: "all", label: "Hammasi" },
  { key: "DRAFT", label: "Qoralama" },
  { key: "POSTED", label: "Yozilgan" },
  { key: "CANCELLED", label: "Bekor" },
] as const;

/** Logistika → TTN (transport yuk xati) ro'yxati — `lib/waybill.ts`. */
export default async function TtnList({ searchParams }: { searchParams: Promise<{ holat?: string }> }) {
  const s = await requirePage("/logistika/ttn");
  const sp = await searchParams;
  const holat = TABS.some((t) => t.key === sp.holat) ? sp.holat! : "all";
  const rows = await db.waybill.findMany({
    where: holat === "all" ? {} : { status: holat as "DRAFT" | "POSTED" | "CANCELLED" },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 300,
    include: { lines: { orderBy: { pos: "asc" } } },
  });
  const can = canDo(s, "logistika", "ttn");
  return (
    <div className="space-y-4">
      <SectionTabs section="ttn" current="/logistika/ttn" />
      <PageHeader title="TTN — transport yuk xati" info="Yuk xati yoziladi va «Realizatsiyaga yozish» bilan realizatsiyaga o'tadi: mijoz debitorkasi, sklad chiqimi va Hisob varag'i (mashina, haydovchi) shu yerdan to'ladi. Reys ochish shart emas."
        action={can ? <LinkButton href="/logistika/ttn/new"><Plus size={16} /> Yangi TTN</LinkButton> : undefined} />
      <Tabs current={holat} items={TABS.map((t) => ({ key: t.key, label: t.label, href: t.key === "all" ? "/logistika/ttn" : `/logistika/ttn?holat=${t.key}` }))} />
      {rows.length === 0 ? (
        <EmptyState icon={FileText} title="Yuk xati yo'q" text={can ? "«Yangi TTN» bilan birinchisini yozing" : undefined} />
      ) : (
        <Table>
          <thead>
            <tr><Th>TTN №</Th><Th>Sana</Th><Th>Kimga</Th><Th>Yuk</Th><Th>Mashina</Th><Th>Haydovchi</Th><Th right>Jami</Th><Th>Holat</Th></tr>
          </thead>
          <tbody>
            {rows.map((w) => {
              const t = waybillTotals(w.payGroup, w.lines.map((l) => ({ qty: Number(l.qty), price: Number(l.price) })), Number(w.delivery));
              const st = waybillStatus(w);
              return (
                <Tr key={w.id}>
                  <Td><Link href={`/logistika/ttn/${w.id}`} className="whitespace-nowrap font-semibold text-brand-700 hover:underline">№{waybillNoText(w)}</Link></Td>
                  <Td>{dateRu(w.date)}</Td>
                  <Td>{w.customerName}{w.toWarehouseId && <> <Badge color="blue">Sklad</Badge></>}</Td>
                  <Td className="max-w-80 truncate">{w.lines.map((l) => `${l.productName} — ${fmtNum(Number(l.qty), 3)} ${l.unit === "m3" ? "m³" : l.unit}`).join("; ")}</Td>
                  <Td>{w.vehicle ? <PlateNo plate={w.vehicle} /> : "—"}</Td>
                  <Td>{w.driverName ?? "—"}</Td>
                  <Td right className="tabular-nums">{w.toWarehouseId ? "—" : fmtTiyin(t.total)}</Td>
                  <Td><Badge color={st.tone === "green" ? "green" : st.tone === "red" ? "red" : "slate"}>{st.label}</Badge></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
