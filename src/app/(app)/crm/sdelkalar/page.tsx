import Link from "next/link";
import { Plus, Search, Settings2 } from "lucide-react";
import { EmptyState, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { crmOwnOnly } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { moneyShort } from "@/lib/format";
import { addDaysIso, isoToDb, todayIso } from "@/lib/crm/dates";
import { board, pipelines } from "@/lib/crm/deals";
import { crmUsers } from "@/lib/crm/clients";
import { DealBoard } from "./board";

type SP = { v?: string; kim?: string; q?: string };

/**
 * Sdelkalar doskasi (amoCRM «Сделки» kanban): voronka tablari, ochiq bosqichlar — ustunlar (soni va summasi),
 * kartani sudrab boshqa bosqichga o'tkazish. Yopilganlar (oxirgi 30 kun) pastda jami bilan.
 */
export default async function DealsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/crm/sdelkalar");
  const sp = await searchParams;
  const pls = await pipelines();
  const manager = canDo(s, "crm", "manage");
  const canDeal = canDo(s, "crm", "deal");
  const p = pls.find((x) => x.id === sp.v) ?? pls[0];
  const ownOnly = crmOwnOnly(s);
  const mine = ownOnly || sp.kim === "men" || (sp.kim !== "hammasi" && !manager);
  const q = sp.q?.trim() || undefined;
  const href = (extra: Partial<SP>) => {
    const u = new URLSearchParams(Object.entries({ ...sp, ...extra }).filter((e): e is [string, string] => !!e[1]));
    return `/crm/sdelkalar${u.size ? `?${u}` : ""}`;
  };

  if (!p) {
    return (
      <div className="w-full">
        <PageHeader title="Sdelkalar" back={false} />
        <EmptyState title="Voronka yo'q" text={manager ? "CRM → Sozlamalar → Voronkalar bo'limida voronka qo'shing" : "CRM menejeri voronka qo'shishi kerak"} />
      </div>
    );
  }
  const [b, reasons, users] = await Promise.all([
    board(p, { ownerId: mine ? s.userId : null, q, closedFrom: isoToDb(addDaysIso(todayIso(), -30)) }),
    db.crmOption.findMany({ where: { kind: "LOSS_REASON", isActive: true }, orderBy: [{ sort: "asc" }, { label: "asc" }], select: { id: true, label: true } }),
    manager ? crmUsers() : Promise.resolve([]),
  ]);
  const total = b.columns.reduce((n, c) => n + c.count, 0);
  const sum = b.columns.reduce((n, c) => n + c.sum, 0);

  return (
    <div className="w-full">
      <PageHeader title="Sdelkalar" back={false} subtitle={`${p.name}: ${total} ta ochiq · ${moneyShort(sum)} so'm`}
        action={<div className="flex gap-2">
          {manager && <LinkButton href="/crm/sozlamalar?tab=PIPELINE" variant="secondary" size="sm"><Settings2 size={14} /> Voronkalar</LinkButton>}
          {canDeal && <LinkButton href={`/crm/sdelkalar/new?v=${p.id}`} size="sm"><Plus size={14} /> Yangi sdelka</LinkButton>}
        </div>} />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Tabs current={p.id} scroll={false} items={pls.map((x) => ({ key: x.id, label: x.name, href: href({ v: x.id }) }))} />
        {!ownOnly && <Tabs current={mine ? "men" : "hammasi"} scroll={false} items={[
          { key: "hammasi", label: "Hammasi", href: href({ kim: "hammasi" }) },
          { key: "men", label: "Meniki", href: href({ kim: "men" }) },
        ]} />}
        <form action="/crm/sdelkalar" className="relative ml-auto w-full sm:w-72">
          {sp.v && <input type="hidden" name="v" value={sp.v} />}
          {sp.kim && <input type="hidden" name="kim" value={sp.kim} />}
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input name="q" defaultValue={q} placeholder="Sdelka, mijoz yoki telefon" aria-label="Qidirish"
            className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-slate-400" />
        </form>
      </div>
      <DealBoard pipelineId={p.id} columns={b.columns} canMove={canDeal} reasons={reasons}
        wonStageId={b.closed.won.stageId} lostStageId={b.closed.lost.stageId}
        canTask={canDo(s, "crm", "task")} canDelete={canDo(s, "crm", "deal_delete")} manager={manager} myId={s.userId} users={users.map((u) => ({ id: u.id, label: u.fullName }))} />
      <div className="mt-3 flex flex-wrap gap-4 text-[13px] text-slate-600">
        <span>Oxirgi 30 kunda yopilgan:</span>
        <Link href={`/crm/sdelkalar/yopilgan?v=${p.id}&t=won`} className="font-medium text-emerald-700 hover:underline">Muvaffaqiyatli — {b.closed.won.count} ta · {moneyShort(b.closed.won.sum)}</Link>
        <Link href={`/crm/sdelkalar/yopilgan?v=${p.id}&t=lost`} className="font-medium text-red-700 hover:underline">Rad etildi — {b.closed.lost.count} ta · {moneyShort(b.closed.lost.sum)}</Link>
      </div>
    </div>
  );
}
