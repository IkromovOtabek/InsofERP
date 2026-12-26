import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { bruBalance } from "@/lib/bru-usage";
import { dateRu, dateTime, fmtNum, isoDate } from "@/lib/format";
import { unitLabel } from "@/lib/unit";
import { Badge, Card, Empty, PageHeader, Section, Table, Td, Th, Tr } from "@/components/ui";
import { BruCountForm, CancelCount } from "./form";

export const metadata = { title: "BRU qoldig'i sanog'i" };

/** BRU'dagi haqiqiy uyumlarni sanab kiritish: BRU qoldig'i shu sondan boshlab hisoblanadi (`lib/bru-usage.ts#bruBalance`). */
export default async function Page() {
  await requireRoles(["WAREHOUSE"], { module: "stock", actions: ["adjust"] });
  const [balance, materials, recent] = await Promise.all([
    bruBalance(),
    db.material.findMany({ where: { isActive: true, category: "XOMASHYO" }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
    db.bruStockCount.findMany({ orderBy: { createdAt: "desc" }, take: 40, include: { material: { select: { name: true, unit: true } }, createdBy: { select: { fullName: true } } } }),
  ]);
  // Betonga ketadigani tepada, keyin BRU'ga berilgan boshqalari; BRU'ga aloqasi yo'q xomashyo ko'rsatilmaydi
  const has = new Set(balance.ids);
  const rank = (id: string) => (balance.usage.normed.has(id) ? 0 : 1);
  const rows = materials.filter((m) => has.has(m.id) || balance.usage.normed.has(m.id)).map((m) => {
    const b = balance.of(m.id);
    return { ...m, now: Math.round(b.now * 1000) / 1000, counted: b.count ? `${fmtNum(b.count.qty, 3)} ${unitLabel(m.unit)} · ${dateRu(b.count.asOf)} boshida` : null };
  }).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  return (
    <div>
      <PageHeader back={{ href: "/dashboard/xomashyo?tur=sheben&kim=bru", label: "BRU" }} title="BRU qoldig'i sanog'i"
        info={<>
          <p>Hamma BRU&apos;dagi uyumlarni birga sanab, haqiqiy miqdorini yozing. BRU qoldig&apos;i shu sondan boshlanadi: undan keyin berilgani qo&apos;shiladi, sotilgan betonga ketgani retsept bo&apos;yicha ayiriladi.</p>
          <p>Faqat sanagan qatoringizni to&apos;ldiring. Hech narsa qolmagan bo&apos;lsa 0 yozing.</p>
          <p>Bu faqat BRU hisobi: sklad qoldig&apos;i, tannarx va foyda o&apos;zgarmaydi.</p>
        </>} />
      <Card><BruCountForm rows={rows} today={isoDate(new Date())} /></Card>
      <Section title="Oxirgi sanoqlar">
        {recent.length === 0 ? <Empty text="Hali sanoq yozilmagan" /> : (
          <Table>
            <thead><tr><Th>Qaysi paytga</Th><Th>Xomashyo</Th><Th right>Miqdor</Th><Th>Izoh</Th><Th>Kim yozdi</Th><Th></Th></tr></thead>
            <tbody>
              {recent.map((c) => (
                <Tr key={c.id} className={c.cancelledAt ? "text-slate-500" : undefined}>
                  <Td className="whitespace-nowrap">{dateRu(c.asOf)} boshida</Td>
                  <Td className="font-medium">{c.material.name}</Td>
                  <Td right className="whitespace-nowrap tabular">{fmtNum(Number(c.qty), 3)} {unitLabel(c.material.unit)}</Td>
                  <Td>{c.note}</Td>
                  <Td>{c.createdBy.fullName}<span className="block text-xs text-slate-500">{dateTime(c.createdAt)}</span></Td>
                  <Td right>{c.cancelledAt ? <Badge color="red" dot={false}>Bekor qilingan</Badge> : <CancelCount id={c.id} />}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Section>
    </div>
  );
}
