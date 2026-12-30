import { requirePage } from "@/lib/page-guard";
import { biContext, BiPage, type SP } from "../../shell";
import { CalendarView } from "@/app/(app)/moliya/kalendar/view";
import { PaymentGridView } from "@/app/(app)/moliya/kalendar/grid-view";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  await requirePage("/bi-tahlil/moliya/kalendar");
  const { sp, range } = await biContext(searchParams, "/bi-tahlil/moliya/kalendar");
  const excel = sp.korinish === "excel";
  return (
    <BiPage title="Moliya" subtitle={`To'lov kalendari — ${excel ? "Excel ko'rinish" : "kelgusi 30 kun"}`} info="To'lov kalendari: kimga, qachon, qancha" tab="finance" range={range} period={false}>
      {excel ? <PaymentGridView base="/bi-tahlil/moliya/kalendar" /> : <CalendarView base="/bi-tahlil/moliya/kalendar" qoldiq={sp.qoldiq} />}
    </BiPage>
  );
}
