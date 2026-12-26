import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { EmptyState, PageHeader, StatCard } from "@/components/ui";
import { dateRu, money } from "@/lib/format";
import { unlinkedPayments } from "@/lib/unlinked-payments";
import { UnlinkedTable } from "./table";

/** Kassa / bank → «Bog'lanmagan to'lovlar»: mijozi ko'rsatilmagan savdo kirimlari — mijozni tanlab, uning qarziga bog'lanadi. */
export default async function UnlinkedPaymentsPage() {
  const s = await requirePage("/payments");
  const canLink = !!s && canDo(s, "cashflow", "edit");
  const [rows, customers] = await Promise.all([
    unlinkedPayments(),
    canLink ? db.customer.findMany({ where: { isInternal: false, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
  ]);
  const total = rows.reduce((a, r) => a + r.amount, 0);

  return (
    <div>
      <PageHeader
        back={{ href: "/payments", label: "Kassa / bank" }}
        title="Bog'lanmagan to'lovlar"
        info={<>
          <p>«Savdo» kirimi yozilgan, lekin mijozi ko&apos;rsatilmagan: pul kassada bor, mijozning qarzi esa kamaymagan.</p>
          <p>Mijozni tanlab «Bog&apos;lash» bosilsa, summa shu mijoz qarzidan ayiriladi. Sana, summa va kassadagi nom o&apos;zgarmaydi, kim bog&apos;lagani Amallar tarixida qoladi.</p>
          <p>Taklif telefon yoki nom bo&apos;yicha qo&apos;yiladi. «Tekshiring» belgisi bo&apos;lsa, nom faqat o&apos;xshash — saqlashdan oldin aniqlang.</p>
        </>}
      />
      {rows.length === 0 ? <EmptyState title="Bog'lanmagan to'lov yo'q" text="Hamma savdo kirimi mijozga yozilgan" /> : <>
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StatCard label="To'lovlar soni" value={String(rows.length)} />
          <StatCard label="Jami summa" value={money(total)} />
        </div>
        <UnlinkedTable customers={customers} canLink={canLink}
          rows={rows.map((r) => ({ id: r.id, date: dateRu(r.date), account: r.account, who: r.who ?? "", note: r.note ?? "", amount: money(r.amount), hint: r.hint }))} />
      </>}
    </div>
  );
}
