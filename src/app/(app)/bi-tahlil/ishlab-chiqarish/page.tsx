import { biContext, BiPage } from "../shell";
import { ProductionTab } from "../tabs/production";
import { requirePage } from "@/lib/page-guard";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePage("/bi-tahlil/ishlab-chiqarish");
  const { sp, range } = await biContext(searchParams);
  return (
    <BiPage title="Ishlab chiqarish" info="Dona mahsulot va reja bajarilishi, brigadalar samaradorligi, brak, xomashyo va kechikkan topshiriqlar. Reys, mikser va haydovchilar — Logistika tahlilida." tab="operations" range={range}>
      <ProductionTab range={range} sp={sp} />
    </BiPage>
  );
}
