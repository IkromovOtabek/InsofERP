import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Table, Tabs, Td, Th, Tr, Empty } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { date, money } from "@/lib/format";
import { addDaysIso, isoToDb, todayIso } from "@/lib/crm/dates";
import { pipelines } from "@/lib/crm/deals";

type SP = { v?: string; t?: string; d?: string };
const PERIODS = [{ key: "30", label: "30 kun" }, { key: "90", label: "90 kun" }, { key: "365", label: "1 yil" }, { key: "all", label: "Hammasi" }];

/** Yopilgan sdelkalar: muvaffaqiyatli yoki rad etilgan (sababi bilan) — davr bo'yicha, eng so'nggisi tepada */
export default async function ClosedDeals({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm/sdelkalar");
  const sp = await searchParams;
  const pls = await pipelines();
  const p = pls.find((x) => x.id === sp.v) ?? pls[0];
  if (!p) notFound();
  const won = sp.t !== "lost";
  const per = PERIODS.find((x) => x.key === sp.d)?.key ?? "30";
  const mine = !canDo(s, "crm", "manage");
  const rows = await db.crmDeal.findMany({
    where: {
      pipelineId: p.id, stage: { kind: won ? "WON" : "LOST" }, ...(mine ? { ownerId: s.userId } : {}),
      ...(per !== "all" ? { closedAt: { gte: isoToDb(addDaysIso(todayIso(), -Number(per))) } } : {}),
    },
    orderBy: { closedAt: { sort: "desc", nulls: "last" } }, take: 500,
    select: { id: true, name: true, amount: true, closedAt: true, lossNote: true, customer: { select: { id: true, name: true } }, owner: { select: { fullName: true } }, lossReason: { select: { label: true } } },
  });
  const href = (x: Partial<SP>) => { const u = new URLSearchParams(Object.entries({ v: p.id, t: sp.t, d: sp.d, ...x }).filter((e): e is [string, string] => !!e[1])); return `/crm/sdelkalar/yopilgan?${u}`; };
  const sum = rows.reduce((n, r) => n + Number(r.amount), 0);
  return (
    <div className="w-full">
      <PageHeader title={won ? "Muvaffaqiyatli sdelkalar" : "Rad etilgan sdelkalar"} back={{ href: `/crm/sdelkalar?v=${p.id}`, label: p.name }}
        subtitle={`${rows.length} ta · ${money(sum)}`} />
      <div className="flex flex-wrap gap-2">
        <Tabs current={p.id} scroll={false} items={pls.map((x) => ({ key: x.id, label: x.name, href: href({ v: x.id }) }))} />
        <Tabs current={won ? "won" : "lost"} scroll={false} items={[{ key: "won", label: "Muvaffaqiyatli", href: href({ t: "won" }) }, { key: "lost", label: "Rad etildi", href: href({ t: "lost" }) }]} />
        <Tabs current={per} scroll={false} items={PERIODS.map((x) => ({ key: x.key, label: x.label, href: href({ d: x.key }) }))} />
      </div>
      <Table>
        <thead><tr><Th>Yopilgan</Th><Th>Sdelka</Th><Th>Mijoz</Th><Th right>Summa</Th>{!won && <Th>Rad sababi</Th>}<Th>Mas&apos;ul</Th></tr></thead>
        <tbody>
          {rows.length === 0 && <Empty text="Davrda yopilgan sdelka yo'q" />}
          {rows.map((r) => (
            <Tr key={r.id}>
              <Td>{r.closedAt ? date(r.closedAt) : "—"}</Td>
              <Td><Link href={`/crm/sdelkalar/${r.id}`} prefetch={false} className="font-medium text-slate-900 hover:underline">{r.name}</Link></Td>
              <Td><Link href={`/crm/mijozlar/${r.customer.id}`} prefetch={false} className="hover:underline">{r.customer.name}</Link></Td>
              <Td right>{Number(r.amount) ? money(r.amount) : "—"}</Td>
              {!won && <Td>{r.lossReason?.label ?? "—"}{r.lossNote ? <span className="block text-xs text-slate-500">{r.lossNote}</span> : null}</Td>}
              <Td>{r.owner?.fullName ?? "—"}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
