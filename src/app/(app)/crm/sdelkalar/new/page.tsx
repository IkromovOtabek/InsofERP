import Link from "next/link";
import { notFound } from "next/navigation";
import { Search, UserPlus } from "lucide-react";
import { Card, CardHeader, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { requirePage } from "@/lib/page-guard";
import { canSeeClient, crmOwnOnly } from "@/lib/crm/scope";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { crmOptions, crmUsers, listClients } from "@/lib/crm/clients";
import { pipelines } from "@/lib/crm/deals";
import { DealForm } from "../deal-form";

/** Yangi sdelka: avval mijoz tanlanadi (qidiruv yoki mijoz kartasidan `?mijoz=`), keyin voronka, bosqich va tafsilotlar. */
export default async function NewDealPage({ searchParams }: { searchParams: Promise<{ v?: string; mijoz?: string; q?: string }> }) {
  const s = await requirePage("/crm/sdelkalar");
  if (!canDo(s, "crm", "deal")) notFound();
  const sp = await searchParams;
  const back = { href: sp.mijoz ? `/crm/mijozlar/${sp.mijoz}` : `/crm/sdelkalar${sp.v ? `?v=${sp.v}` : ""}`, label: sp.mijoz ? "Mijoz" : "Sdelkalar" };

  if (!sp.mijoz) {
    const q = sp.q?.trim() ?? "";
    const found = q ? await listClients({ q, filter: "all", ownOnly: crmOwnOnly(s) ? s.userId : undefined }) : null;
    return (
      <div className="mx-auto w-full max-w-2xl">
        <PageHeader title="Yangi sdelka" back={back} subtitle="1-qadam: mijozni tanlang" />
        <Card>
          <form action="/crm/sdelkalar/new" className="relative">
            {sp.v && <input type="hidden" name="v" value={sp.v} />}
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input name="q" defaultValue={q} autoFocus placeholder="Mijoz nomi, telefon yoki STIR" aria-label="Mijozni qidirish"
              className="h-11 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm outline-none focus:border-slate-400" />
          </form>
          {found && (found.rows.length === 0 ? <div className="mt-4"><EmptyState title="Mijoz topilmadi" action={<LinkButton href="/crm/mijozlar/new" size="sm"><UserPlus size={14} /> Yangi mijoz</LinkButton>} /></div> : (
            <ul className="mt-3 divide-y divide-slate-100">
              {found.rows.slice(0, 30).map((c) => (
                <li key={c.id}>
                  <Link href={`/crm/sdelkalar/new?mijoz=${c.id}${sp.v ? `&v=${sp.v}` : ""}`} className="flex min-h-12 items-center justify-between gap-3 px-1 py-2 hover:bg-slate-50">
                    <span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-900">{c.name}</span>
                      <span className="text-xs text-slate-500">{[c.phone ? formatPhone(c.phone) : null, c.region, c.owner].filter(Boolean).join(" · ")}</span></span>
                    <span className="text-[13px] font-medium text-blue-700">Tanlash</span>
                  </Link>
                </li>
              ))}
            </ul>
          ))}
          {!found && <p className="mt-3 text-[13px] text-slate-500">Mijoz bazada bo&apos;lmasa — <Link href="/crm/mijozlar/new" className="font-medium text-blue-700 hover:underline">yangi mijoz qo&apos;shing</Link>, keyin uning kartasidan sdelka oching.</p>}
        </Card>
      </div>
    );
  }

  const customer = await db.customer.findFirst({ where: { id: sp.mijoz, isInternal: false }, select: { id: true, name: true, sourceId: true, objectType: true } });
  if (!customer || !(await canSeeClient(s, customer.id))) notFound();
  const manager = canDo(s, "crm", "manage");
  const [pls, opts, users] = await Promise.all([pipelines(), crmOptions(), manager ? crmUsers() : Promise.resolve([])]);
  if (!pls.length) notFound();
  return (
    <div className="mx-auto w-full max-w-2xl">
      <PageHeader title="Yangi sdelka" back={back} subtitle={customer.name} />
      <Card>
        <CardHeader title="Sdelka" description="Summa va mahsulotni keyin ham yozish mumkin" />
        <DealForm customerId={customer.id} pipelines={pls} defaultPipeline={sp.v} manager={manager} myId={s.userId}
          users={users.map((u) => ({ id: u.id, label: u.fullName }))}
          products={opts.PRODUCT} sources={opts.SOURCE}
          values={{ name: "", amount: "", ownerId: s.userId, productId: "", quantity: "", objectType: customer.objectType ?? "", objectPlace: "", sourceId: customer.sourceId ?? "", note: "" }} />
      </Card>
    </div>
  );
}
