import Link from "next/link";
import { ArrowRightLeft, CalendarClock, Layers, Undo2 } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { dueRestOrders, REST_ACTION_LABEL } from "@/lib/order-rest";
import { date, dateTime } from "@/lib/format";
import { fmtUnitTotals } from "@/lib/unit";
import { Badge, Table, Td, Th, Tr } from "@/components/ui";
import { biContext, BiPage } from "../../shell";
import { Kpi, Panel } from "../../ui";
import { DayRangeBar, parseDayRange } from "../../month-bar";

export const dynamic = "force-dynamic";

type LogItem = { productName: string; unit: string; qty: number };
const itemsOf = (v: unknown): LogItem[] => (Array.isArray(v) ? (v as LogItem[]).filter((x) => x && typeof x.qty === "number") : []);

/**
 * Zayavka qoldiqlari (Qoldiq markazi, `lib/order-rest.ts`): davrda qancha qoldiq boshqa kunga ko'chdi, boshqa zayavkaga o'tdi,
 * bekor qilindi; mijozlar bo'yicha «ishonchlilik» — ko'p ko'chiradigan va voz kechadigan mijozga limit berishda qarash uchun.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePage("/bi-tahlil/sotuvlar/qoldiq");
  const { sp, range } = await biContext(searchParams, "/bi-tahlil/sotuvlar/qoldiq");
  const period = parseDayRange(sp);
  const [logs, open] = await Promise.all([
    db.orderRestLog.findMany({
      where: { createdAt: { gte: period.from, lt: period.to } }, orderBy: { createdAt: "desc" }, take: 2000,
      select: { id: true, action: true, restText: true, items: true, fromDate: true, toDate: true, reason: true, userId: true, createdAt: true,
        order: { select: { id: true, orderNo: true, customerId: true, customer: { select: { name: true } } } }, targetOrder: { select: { id: true, orderNo: true } } },
    }),
    dueRestOrders(new Date()),
  ]);
  const users = new Map((await db.user.findMany({ where: { id: { in: [...new Set(logs.map((l) => l.userId).filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));

  const of = (a: string[]) => logs.filter((l) => a.includes(l.action));
  const shifts = of(["SHIFT", "AUTO_SHIFT"]), moves = of(["MOVE"]), cancels = of(["CANCEL"]);
  const total = (ls: typeof logs) => fmtUnitTotals(ls.flatMap((l) => itemsOf(l.items)));
  const waiting = open.filter((o) => o.shippedAny);

  // Mijoz bo'yicha: ko'chirish va voz kechish — ishonchlilik (100 dan: ko'chirish −10, bekor −20)
  const byCust = new Map<string, { id: string; name: string; shift: number; auto: number; move: number; cancel: number; cancelItems: LogItem[] }>();
  for (const l of logs) {
    const c = byCust.get(l.order.customerId) ?? { id: l.order.customerId, name: l.order.customer.name, shift: 0, auto: 0, move: 0, cancel: 0, cancelItems: [] };
    if (l.action === "SHIFT") c.shift++;
    else if (l.action === "AUTO_SHIFT") c.auto++;
    else if (l.action === "MOVE") c.move++;
    else { c.cancel++; c.cancelItems.push(...itemsOf(l.items)); }
    byCust.set(l.order.customerId, c);
  }
  const customers = [...byCust.values()].map((c) => ({ ...c, score: Math.max(0, 100 - (c.shift + c.auto) * 10 - c.cancel * 20) })).sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));

  return (
    <BiPage title="Sotuvlar" info="Zayavka qoldiqlari: TTN yozilmagan qism qayerga ketdi — boshqa kunga, boshqa zayavkaga yoki bekor qilindi" tab="sales" range={range} period={false}>
      <div className="space-y-5">
        <DayRangeBar base="/bi-tahlil/sotuvlar/qoldiq" range={period} />
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Kpi label="Hal qilinmagan qoldiq" value={`${waiting.length} ta`} icon={Layers} tone={waiting.length ? "danger" : "success"} hint={waiting.length ? `bugun va oldingi kunlar · ${fmtUnitTotals(waiting.flatMap((o) => o.items.filter((i) => i.rest > 0).map((i) => ({ unit: i.unit, qty: i.rest }))))}` : "hammasi hal qilingan"} href="/logistika/ttn/new" />
          <Kpi label="Boshqa kunga ko'chirildi" value={`${shifts.length} marta`} icon={CalendarClock} tone="info" hint={`${total(shifts)} · avtomatik ${shifts.filter((l) => l.action === "AUTO_SHIFT").length}`} />
          <Kpi label="Boshqa zayavkaga o'tdi" value={`${moves.length} marta`} icon={ArrowRightLeft} tone="brand" hint={total(moves)} />
          <Kpi label="Bekor qilindi" value={`${cancels.length} marta`} icon={Undo2} tone={cancels.length ? "warning" : "default"} hint={total(cancels)} />
        </div>

        {waiting.length > 0 && (
          <Panel title="Hal qilinmagan qoldiqlar" info="Sanasi bugun yoki o'tgan, qisman jo'natilgan zayavkalar. Zayavka kartasidagi «Qoldiq» tugmasi bilan hal qiling.">
            <Table maxHeight="40vh">
              <thead><tr><Th>Sana</Th><Th>Zayavka</Th><Th>Mijoz</Th><Th right>Qoldiq</Th><Th>Belgi</Th></tr></thead>
              <tbody>
                {waiting.map((o) => (
                  <Tr key={o.id}>
                    <Td>{date(o.deliveryDate)}</Td>
                    <Td><Link href={`/orders/${o.id}`} prefetch={false} className="font-medium text-brand-700 hover:underline">{o.orderNo}</Link></Td>
                    <Td>{o.customer}</Td>
                    <Td right className="font-semibold">{o.restText}</Td>
                    <Td>{o.autoCarry && <Badge color="blue">avto ko&apos;chadi</Badge>}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        )}

        <Panel title="Mijozlar ishonchliligi" info="100 dan: har ko'chirish −10, har bekor qilish −20. Past ball — qoldiqni ko'p qoldiradigan mijoz: kredit limiti va bosh to'lovda e'tibor bering.">
          {customers.length ? (
            <Table>
              <thead><tr><Th>Mijoz</Th><Th right>Ko&apos;chirish</Th><Th right>Avto</Th><Th right>Boshqa zayavkaga</Th><Th right>Bekor</Th><Th right>Bekor miqdori</Th><Th right>Ball</Th></tr></thead>
              <tbody>
                {customers.map((c) => (
                  <Tr key={c.id}>
                    <Td><Link href={`/customers/${c.id}`} className="hover:underline">{c.name}</Link></Td>
                    <Td right>{c.shift || ""}</Td>
                    <Td right>{c.auto || ""}</Td>
                    <Td right>{c.move || ""}</Td>
                    <Td right>{c.cancel || ""}</Td>
                    <Td right>{c.cancelItems.length ? fmtUnitTotals(c.cancelItems) : ""}</Td>
                    <Td right><Badge color={c.score >= 80 ? "green" : c.score >= 50 ? "amber" : "red"}>{c.score}</Badge></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : <div className="py-6 text-center text-sm text-slate-500">Bu davrda qoldiq bilan amal yo&apos;q</div>}
        </Panel>

        {logs.length > 0 && (
          <Panel title="Jurnal" info="Har amal: kim, qachon, qancha va qayerga">
            <Table maxHeight="60vh">
              <thead><tr><Th>Vaqt</Th><Th>Amal</Th><Th>Zayavka</Th><Th>Mijoz</Th><Th right>Miqdor</Th><Th>Qayerga</Th><Th>Sabab</Th><Th>Kim</Th></tr></thead>
              <tbody>
                {logs.slice(0, 300).map((l) => (
                  <Tr key={l.id}>
                    <Td className="whitespace-nowrap">{dateTime(l.createdAt)}</Td>
                    <Td><Badge color={l.action === "CANCEL" ? "red" : l.action === "MOVE" ? "blue" : "amber"}>{REST_ACTION_LABEL[l.action]}</Badge></Td>
                    <Td><Link href={`/orders/${l.order.id}`} prefetch={false} className="text-brand-700 hover:underline">{l.order.orderNo}</Link></Td>
                    <Td>{l.order.customer.name}</Td>
                    <Td right>{l.restText}</Td>
                    <Td>{l.toDate ? `${l.fromDate ? date(l.fromDate) : "—"} → ${date(l.toDate)}` : l.targetOrder ? <Link href={`/orders/${l.targetOrder.id}`} prefetch={false} className="hover:underline">{l.targetOrder.orderNo}</Link> : ""}</Td>
                    <Td>{l.reason ?? ""}</Td>
                    <Td>{l.userId ? (users.get(l.userId) ?? "—") : "Avtomatik"}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        )}
      </div>
    </BiPage>
  );
}
