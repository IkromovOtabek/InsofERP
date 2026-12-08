import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { FileSpreadsheet, Plus, Search } from "lucide-react";
import { Card, EmptyState, Input, LinkButton, PageHeader, Tabs } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { crmOptions, crmUsers, listClients, LIST_LIMIT, type ClientFilter } from "@/lib/crm/clients";
import { T } from "@/lib/crm/labels";
import { crmOwnOnly } from "@/lib/crm/scope";
import { dbToIso } from "@/lib/crm/dates";
import { ClientsTable } from "./clients-table";
import { FilterSelect } from "./filters";

const FILTERS: ClientFilter[] = ["all", "new", "active", "answered", "noanswer", "waiting", "refusal"];

export default async function CrmClientsPage({ searchParams }: { searchParams: Promise<{ q?: string; f?: string; manba?: string; xodim?: string }> }) {
  const s = await requirePage("/crm/mijozlar");
  const sp = await searchParams;
  const ownOnly = crmOwnOnly(s);
  const filter = (FILTERS as string[]).includes(sp.f ?? "") ? (sp.f as ClientFilter) : "all";
  const [{ rows, total }, opts, users] = await Promise.all([
    listClients({ q: sp.q, filter, sourceId: sp.manba, ownerId: ownOnly ? undefined : sp.xodim, ownOnly: ownOnly ? s.userId : undefined }),
    crmOptions(),
    crmUsers(),
  ]);
  const canAdd = canDo(s, "crm", "client");
  const href = (f: ClientFilter) => {
    const p = new URLSearchParams(Object.entries({ q: sp.q, manba: sp.manba, xodim: sp.xodim, f: f === "all" ? undefined : f }).filter((e): e is [string, string] => !!e[1]));
    return `/crm/mijozlar${p.size ? `?${p}` : ""}`;
  };

  return (
    <div>
      <PageHeader title={T.clients.title} back={false} subtitle={sp.q ? T.clients.searchAllHint : undefined}
        action={<>
          {canDo(s, "crm", "import") && <ExcelImportOnly module="crm" win="mijozlar"><LinkButton href="/crm/import" variant="secondary" className="hidden sm:inline-flex"><FileSpreadsheet size={16} /> Import</LinkButton></ExcelImportOnly>}
          {canAdd && <LinkButton href="/crm/mijozlar/new" className="hidden sm:inline-flex"><Plus size={16} /> {T.clients.add}</LinkButton>}
        </>} />

      <form className="relative mb-3">
        {sp.f && <input type="hidden" name="f" value={sp.f} />}
        {sp.manba && <input type="hidden" name="manba" value={sp.manba} />}
        {sp.xodim && <input type="hidden" name="xodim" value={sp.xodim} />}
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <Input name="q" type="search" aria-label="Qidirish" placeholder={T.clients.search} defaultValue={sp.q} className="pl-9" enterKeyHint="search" />
      </form>

      <Tabs current={filter} scroll={false} className="mb-3" items={FILTERS.map((f) => ({ key: f, label: T.filter[f], href: href(f) }))} />
      <div className="mb-4 flex gap-2">
        <FilterSelect name="manba" value={sp.manba ?? ""} placeholder={T.clients.allSources} options={opts.SOURCE} />
        {!ownOnly && <FilterSelect name="xodim" value={sp.xodim ?? ""} placeholder={T.clients.allOwners} options={users.map((u) => ({ id: u.id, label: u.fullName }))} />}
      </div>

      {rows.length === 0 ? (
        <EmptyState title={sp.q || filter !== "all" || sp.manba || sp.xodim ? T.clients.empty : T.clients.emptyCrm} />
      ) : (
        <Card padded={false}>
          <ClientsTable manager={canDo(s, "crm", "manage")} users={users.map((u) => ({ id: u.id, label: u.fullName }))} notCrmLabel={T.clients.notCrm}
            canTask={canDo(s, "crm", "task")} myId={s.userId}
            rows={rows.map((c) => ({ id: c.id, name: c.name, phone: c.phone, status: c.status, inCrm: c.inCrm, owner: c.owner, source: c.source, region: c.region, next: c.nextContactAt ? dbToIso(c.nextContactAt) : null, blocked: c.blocked }))} />
          {total > LIST_LIMIT && <p className="border-t border-slate-100 px-4 py-3 text-center text-sm text-slate-500">{T.clients.more(total - LIST_LIMIT)}</p>}
        </Card>
      )}

      {/* Telefonda: pastki menyu ustida «＋» tugmasi */}
      {canAdd && (
        <Link href="/crm/mijozlar/new" aria-label={T.clients.add}
          className="fixed bottom-20 right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-slate-900 text-white shadow-lg sm:hidden">
          <Plus size={26} />
        </Link>
      )}
    </div>
  );
}
