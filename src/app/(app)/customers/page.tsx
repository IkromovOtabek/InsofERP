import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { Plus, Search, ShieldAlert, FileSignature, FileSpreadsheet } from "lucide-react";
import { db } from "@/lib/db";
import { customersCredit, contractedIds, defaultCreditLimit } from "@/lib/finance";
import { ContractMark } from "@/components/customer-name";
import { money } from "@/lib/format";
import { Badge, Callout, Empty, Input, LinkButton, PageHeader, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { DeleteButton } from "@/components/delete-button";
import { deleteCustomer } from "./actions";

/** Ro'yxat sukut bo'yicha shuncha qator: 700+ mijozning hammasi sahifani 2–3 MB qilardi. Qidiruv natijasi — to'liq. */
const LIMIT = 200;

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ q?: string; tab?: string; hammasi?: string }> }) {
  const s = await requirePage("/customers");
  const { q, tab = "all", hammasi } = await searchParams;
  // Qatordagi o'chirish — `deleteCustomer` bilan bir xil ruxsat (ishlatilgan mijoz o'chmaydi, nofaol qilinadi)
  const del = canDo(s, "customers", "edit") ? deleteCustomer.bind(null, false) : null;
  // Boshqa nomlari bo'yicha ham (kassada «Dumbirabod 998865055» deb yozilgan mijoz) — massiv ichida qisman moslik
  const aliasIds = q
    ? (await db.$queryRaw<{ id: string }[]>`SELECT id FROM "Customer" WHERE EXISTS (SELECT 1 FROM unnest(aliases) a WHERE a ILIKE ${`%${q}%`})`).map((r) => r.id)
    : [];
  const [customers, credit, contracted, defLimit] = await Promise.all([
    db.customer.findMany({
      // Ichki "Sklad" kartochkasi mijoz emas — ro'yxatda ko'rinmaydi
      where: { isInternal: false, ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { inn: { contains: q } }, { phone: { contains: q } }, { id: { in: aliasIds } }] } : {}) },
      orderBy: { name: "asc" },
    }),
    customersCredit(),
    contractedIds(),
    defaultCreditLimit(),
  ]);
  const rows = customers.map((c) => ({ c, cr: credit.get(c.id)!, contract: contracted.has(c.id) }));
  const black = rows.filter((r) => r.c.isActive && r.cr.blacklisted);
  const withContract = rows.filter((r) => r.contract);
  const shown = tab === "black" ? black : tab === "contract" ? withContract : tab === "inactive" ? rows.filter((r) => !r.c.isActive) : rows;
  const visible = hammasi === "1" || q ? shown : shown.slice(0, LIMIT);
  const allHref = `/customers?${new URLSearchParams({ ...(tab !== "all" ? { tab } : {}), hammasi: "1" }).toString()}`;

  return (
    <div>
      <PageHeader title="Mijozlar" subtitle={defLimit > 0 ? `Yangi mijozga standart limit — ${money(defLimit)}` : "Yangi mijoz qarzga olmaydi (standart limit 0 — naqd/avans)"}
        info="Standart limit — Sozlamalar → Limitlar; qarz berish uchun buxgalteriya/direktor limitni oshiradi. Qarz + ochiq zayavkalar limitni to'ldirsa mijoz avtomatik qora ro'yxatga tushadi." action={<div className="flex gap-2"><ExcelImportOnly module="customers" win="mijozlar"><LinkButton href="/customers/import" variant="secondary"><FileSpreadsheet size={16} /> Excel import</LinkButton></ExcelImportOnly><LinkButton href="/customers/new"><Plus size={16} /> Yangi mijoz</LinkButton></div>} />
      {black.length > 0 && tab !== "black" && (
        <div className="mb-4"><Callout tone="danger" title={`Qora ro'yxatda ${black.length} ta mijoz`}>Limit to'liq ishlatilgan — ularga yangi zayavka ochilmaydi. <Link href="/customers?tab=black" className="underline">Ro'yxatni ko'rish</Link></Callout></div>
      )}
      <Tabs current={tab} items={[
        { key: "all", label: "Hammasi", href: "/customers", count: rows.length },
        { key: "black", label: "Qora ro'yxat", href: "/customers?tab=black", count: black.length, icon: ShieldAlert },
        { key: "contract", label: "Shartnomali", href: "/customers?tab=contract", count: withContract.length, icon: FileSignature },
        { key: "inactive", label: "Nofaol", href: "/customers?tab=inactive" },
      ]} />
      <form className="relative mb-4 max-w-md"><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><Input name="q" aria-label="Qidirish" placeholder="Qidirish: nomi, INN, telefon" defaultValue={q} className="pl-9" /></form>
      <Table>
        <thead><tr><Th>Nomi</Th><Th>INN</Th><Th>Telefon</Th><Th right>Qarz / avans</Th><Th right>Limit</Th><Th right>Ishlatilgan</Th><Th right>Bo'sh limit</Th><Th>Holat</Th>{del && <Th />}</tr></thead>
        <tbody>
          {shown.length === 0 && <Empty text={tab === "black" ? "Qora ro'yxat bo'sh" : tab === "contract" ? "Shartnomali mijoz yo'q" : "Mijozlar yo'q"} />}
          {visible.map(({ c, cr, contract }) => (
            <Tr key={c.id}>
              <Td><span className="inline-flex items-center gap-1.5"><Link href={`/customers/${c.id}`} data-no-translit className="font-medium hover:underline">{c.name}</Link>{contract && <ContractMark />}</span></Td>
              <Td>{c.inn ?? "—"}</Td>
              <Td>{c.phone ?? "—"}</Td>
              <Td right className={cr.debt > 0 ? "font-medium text-red-600" : cr.advance > 0.005 ? "text-emerald-700" : "text-slate-400"}>{cr.advance > 0.005 ? `avans ${money(cr.advance)}` : money(cr.debt)}</Td>
              <Td right>{money(cr.limit)}</Td>
              <Td right className={cr.used > 0 ? "text-amber-700" : "text-slate-400"}>{money(cr.used)}</Td>
              <Td right className={cr.free <= 0 ? "font-semibold text-red-600" : "text-emerald-700"}>{money(cr.free)}</Td>
              <Td>{!c.isActive ? <Badge>Nofaol</Badge> : cr.blacklisted ? <Badge color="red">Qora ro'yxat</Badge> : <Badge color="green">Faol</Badge>}</Td>
              {del && <Td className="py-1.5"><DeleteButton action={del} id={c.id} name={c.name} title="O'chirish (hujjatlarda ishlatilgan bo'lsa — nofaol qilinadi)" /></Td>}
            </Tr>
          ))}
        </tbody>
      </Table>
      {visible.length < shown.length && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 px-1 text-sm text-slate-500">
          <span className="tabular">{visible.length} / {shown.length}</span>
          <span>· kerakli mijozni qidiruvdan toping yoki</span>
          <Link href={allHref} className="font-medium text-slate-700 hover:underline">hammasini ko&apos;rsating</Link>
        </div>
      )}
    </div>
  );
}
