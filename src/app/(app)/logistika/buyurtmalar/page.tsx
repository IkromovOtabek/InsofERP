import Link from "next/link";
import { Pencil, Plus } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { lastEdits } from "@/lib/audit";
import { DELIVERY_EDIT_STATUSES } from "@/lib/orders";
import { EditedMark } from "@/components/edited-mark";
import { ORDER_LOGI, orderLogistics, type OrderLogiStatus } from "@/lib/logistics";
import { deliveryAt, qty } from "@/lib/format";
import { Card, Empty, InfoButton, LinkButton, PageHeader, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { OrderLogiBadge, unitShort } from "../ui";

export const dynamic = "force-dynamic";

type Filter = "open" | "waiting" | "onroad" | "late" | "problem" | "done" | "all";

/**
 * Buyurtmalar moduli (TZ 4): zayavkalar logistika ko'zi bilan — kim, qayerga, qancha, qachon,
 * qanchasi transportga biriktirilgan va yetkazilgan. Holat reyslardan chiqadi (`orderLogistics`).
 */
export default async function LogisticsOrdersPage({ searchParams }: { searchParams: Promise<{ filter?: string; q?: string }> }) {
  const s = await requireRoles(["LOGISTICS"], { module: "logistika" });
  const canEdit = canDo(s, "logistika", "order_edit");
  // Direktor zayavka ochishni bergan logistika xodimi shu yerdan ochadi (Excel ko'rinish — `orders` → `excel`)
  const canCreate = canDo(s, "orders", "create");
  const sp = await searchParams;
  const filter = (["open", "waiting", "onroad", "late", "problem", "done", "all"].includes(sp.filter ?? "") ? sp.filter : "open") as Filter;
  const now = new Date();
  const from = new Date(now); from.setDate(from.getDate() - 14); from.setHours(0, 0, 0, 0);
  const to = new Date(now); to.setDate(to.getDate() + 30);

  const orders = await db.order.findMany({
    where: {
      kind: "SALE", needsDelivery: true,
      ...(sp.q ? { OR: [{ orderNo: { contains: sp.q, mode: "insensitive" } }, { customer: { name: { contains: sp.q, mode: "insensitive" } } }, { deliveryAddress: { contains: sp.q, mode: "insensitive" } }] } : {}),
      // Ochiqlari sanasidan qat'i nazar; yopilganlari — oxirgi 14 kun
      OR: [
        { status: { in: ["DRAFT", "BLOCKED", "CONFIRMED", "IN_PRODUCTION"] } },
        { deliveryDate: { gte: from, lt: to } },
      ],
    },
    include: {
      customer: { select: { name: true } }, site: { select: { id: true, name: true, contactPhone: true } },
      createdBy: { select: { fullName: true } },
      items: { select: { qtyM3: true, product: { select: { name: true, code: true, unit: true } } } },
      trips: { select: { status: true, qtyM3: true, plannedAt: true, deliveredAt: true, closedAt: true, issues: { select: { resolvedAt: true } } } },
    },
    orderBy: [{ deliveryDate: "asc" }, { deliveryTime: "asc" }],
    take: 400,
  });
  const rows = orders.map((o) => ({ o, l: orderLogistics(o, now) }));
  // Kim, qachon tahrirlagan — qatordagi «Tahrirlangan» belgisi (audit jurnalidan, bitta so'rov)
  const edits = await lastEdits("Order", orders.map((o) => o.id));
  const OPEN: OrderLogiStatus[] = ["NEW", "CONFIRMED", "PLANNED", "ASSIGNED", "LOADING", "ON_ROAD"];
  const match: Record<Filter, (r: (typeof rows)[number]) => boolean> = {
    open: (r) => OPEN.includes(r.l.status),
    waiting: (r) => ["CONFIRMED", "PLANNED", "ASSIGNED", "LOADING", "ON_ROAD"].includes(r.l.status) && r.l.remaining > 0.001,
    onroad: (r) => ["LOADING", "ON_ROAD"].includes(r.l.status),
    late: (r) => r.l.late,
    problem: (r) => r.l.problem,
    done: (r) => ["DELIVERED", "CLOSED"].includes(r.l.status),
    all: () => true,
  };
  const shown = rows.filter(match[filter]);
  const tab = (k: Filter, label: string) => ({ key: k, label, href: `/logistika/buyurtmalar?filter=${k}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`, count: rows.filter(match[k]).length });

  return (
    <div>
      <PageHeader title="Buyurtmalar" info="Dastavkali zayavkalar: yetkazish holati, biriktirilgan va yetkazilgan hajm"
        action={<div className="flex flex-wrap gap-2">{canCreate && <LinkButton href="/orders/new" variant="secondary"><Plus size={16} /> Yangi zayavka</LinkButton>}<LinkButton href="/trips/new"><Plus size={16} /> Reys</LinkButton></div>} />
      <form className="mb-3"><input type="hidden" name="filter" value={filter} /><input name="q" aria-label="Qidirish" defaultValue={sp.q} placeholder="Mijoz yoki manzil…" className="h-9 w-72 rounded-lg border border-slate-200 px-3 text-sm" /></form>
      <Tabs current={filter} items={[tab("open", "Ochiq"), tab("waiting", "Transport kutmoqda"), tab("onroad", "Yo'lda"), tab("late", "Kechikmoqda"), tab("problem", "Muammo"), tab("done", "Yetkazilgan"), tab("all", "Hammasi")]} />
      <Card padded={false}>
        <Table>
          <thead><tr><Th>Mijoz / obyekt</Th><Th>Marka</Th><Th right>Hajm</Th><Th right>Biriktirildi</Th><Th right>Yetkazildi</Th><Th>Yetkazish</Th><Th>
            <span className="inline-flex items-center gap-1">
              Holat
              <InfoButton title="Holat">
                <p>Holatlar: {Object.values(ORDER_LOGI).map((x) => x.label).join(" → ")}.</p>
                <p>&quot;Kechikmoqda&quot; — yetkazish vaqti o&apos;tgan, hammasi yetkazilmagan; &quot;Muammo mavjud&quot; — reysda hal qilinmagan muammo bor.</p>
              </InfoButton>
            </span>
          </Th><Th>Mas'ul</Th><Th /></tr></thead>
          <tbody>
            {shown.length === 0 && <Empty text="Bu filtrda zayavka yo'q" />}
            {shown.map(({ o, l }) => {
              const unit = o.items.every((i) => i.product.unit === "m3") ? "m3" : o.items[0]?.product.unit ?? "m3";
              return (
                <Tr key={o.id}>
                  <Td>
                    <Link href={`/orders/${o.id}`} prefetch={false} className="font-medium hover:underline">{o.customer.name}</Link>{o.isUrgent && <span className="ml-1.5 text-xs font-semibold text-red-600">shoshilinch</span>}{edits.has(o.id) && <span className="ml-1.5"><EditedMark edit={edits.get(o.id)} /></span>}
                    {o.site ? <Link href={`/logistika/obyektlar/${o.site.id}`} className="block max-w-[16rem] truncate text-xs text-slate-500 hover:underline">{o.deliveryAddress}</Link> : <div className="max-w-[16rem] truncate text-xs text-slate-500">{o.deliveryAddress}</div>}
                    {o.lat == null && <div className="text-xs text-amber-700">xaritada nuqta yo'q</div>}
                  </Td>
                  <Td className="text-sm">{o.items.map((i) => i.product.name).join(", ")}{o.needsPump && <div className="text-xs text-violet-700">+ nasos</div>}</Td>
                  <Td right className="tabular">{qty(l.total)} {unitShort(unit)}</Td>
                  <Td right className={`tabular ${l.remaining > 0.001 ? "text-amber-700" : ""}`}>{qty(l.assigned)}</Td>
                  <Td right className="tabular">{qty(l.delivered)}</Td>
                  <Td className="text-sm whitespace-nowrap tabular">{o.dateUnknown ? <span className="text-amber-700">Sana aniq emas</span> : deliveryAt(o.deliveryDate, o.deliveryTime)}</Td>
                  <Td><OrderLogiBadge status={l.status} late={l.late} problem={l.problem} /></Td>
                  <Td className="text-xs text-slate-500">{o.createdBy.fullName}</Td>
                  <Td>
                    <div className="flex items-center justify-end gap-2">
                      {l.remaining > 0.001 && ["CONFIRMED", "PLANNED", "ASSIGNED", "LOADING", "ON_ROAD"].includes(l.status) && <Link href={`/trips/new?orderId=${o.id}`} className="whitespace-nowrap text-xs font-medium text-blue-700 hover:underline">+ Reys</Link>}
                      {canEdit && (DELIVERY_EDIT_STATUSES as readonly string[]).includes(o.status) && (
                        <Link href={`/logistika/buyurtmalar/${o.id}`} title="Tahrirlash" aria-label="Tahrirlash" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"><Pencil size={14} /></Link>
                      )}
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
