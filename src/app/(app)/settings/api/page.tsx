import Link from "next/link";
import { Activity, Database, Plug, Plus, ShieldAlert } from "lucide-react";
import { Card, Empty, LinkButton, PageHeader, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { db } from "@/lib/db";
import { todayIso } from "@/lib/crm/dates";
import { dateTime, fmtNum } from "@/lib/format";
import { requireRoles } from "@/lib/page-guard";
import { SETTINGS_TABS, settingsTabHref } from "../tabs";
import { ApiStatus } from "./status";

/** Tashqi xizmatlarga berilgan API kalitlari (`lib/api`): kim ulangan, bugun nima qilgan. */
export default async function ApiClientsPage() {
  await requireRoles(["DIRECTOR"]);
  const today = new Date(`${todayIso()}T00:00:00+05:00`);
  const [clients, ok, bad] = await Promise.all([
    db.apiClient.findMany({ orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }] }),
    db.apiRequestLog.groupBy({ by: ["clientId"], where: { createdAt: { gte: today }, error: null }, _count: { _all: true }, _sum: { rows: true } }),
    db.apiRequestLog.count({ where: { createdAt: { gte: today }, error: { not: null } } }),
  ]);
  const byId = new Map(ok.map((r) => [r.clientId, r]));
  const requests = ok.reduce((s, r) => s + r._count._all, 0), rows = ok.reduce((s, r) => s + (r._sum.rows ?? 0), 0);

  return (
    <div>
      <PageHeader title="Sozlamalar" action={<LinkButton href="/settings/api/new"><Plus size={16} /> Yangi API ulanish</LinkButton>}
        info="Tashqi xizmat (masalan ROP yordamchisi) ERP ma'lumotini o'qishi uchun unga alohida kalit beriladi. Har kalitning o'z ruxsatlari bor, har so'rov jurnalga yoziladi. API orqali ERP'da hech narsani o'zgartirib bo'lmaydi." />
      <Tabs current="api" className="mb-6" items={SETTINGS_TABS.map(([k, label, Icon]) => ({ key: k, label, href: settingsTabHref(k), icon: Icon }))} />
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Faol ulanishlar" value={String(clients.filter((c) => c.active && !c.revokedAt).length)} icon={Plug} />
        <StatCard label="Bugungi so'rovlar" value={fmtNum(requests)} icon={Activity} />
        <StatCard label="Bugun olingan yozuvlar" value={fmtNum(rows)} icon={Database} />
        <StatCard label="Bugun rad etilgan" value={fmtNum(bad)} icon={ShieldAlert} tone={bad ? "warning" : "default"} />
      </div>
      <Card padded={false}>
        {clients.length ? (
          <Table>
            <thead><tr><Th>Xizmat</Th><Th>Domen</Th><Th>Holat</Th><Th right>Ruxsatlar</Th><Th right>Bugun so'rov</Th><Th right>Bugun yozuv</Th><Th>Oxirgi so'rov</Th></tr></thead>
            <tbody>
              {clients.map((c) => (
                <Tr key={c.id}>
                  <Td><Link href={`/settings/api/${c.id}`} className="font-medium text-slate-900 hover:underline">{c.name}</Link></Td>
                  <Td>{c.domain ?? "—"}</Td>
                  <Td><ApiStatus c={c} /></Td>
                  <Td right>{c.scopes.length || "yo'q"}</Td>
                  <Td right>{fmtNum(byId.get(c.id)?._count._all ?? 0)}</Td>
                  <Td right>{fmtNum(byId.get(c.id)?._sum.rows ?? 0)}</Td>
                  <Td className="whitespace-nowrap">{c.lastUsedAt ? dateTime(c.lastUsedAt) : "—"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        ) : <div className="p-5"><Empty text="Hali hech kimga API berilmagan" icon={Plug} /></div>}
      </Card>
    </div>
  );
}
