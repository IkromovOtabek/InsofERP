import { db } from "@/lib/db";
import { madeWhere } from "@/lib/yard-month";
import { monthDays } from "@/lib/davomat";
import { fmtUnitTotals } from "@/lib/unit";
import { productionStaff } from "@/lib/production-staff";
import { unitVolume, type UnitVolume } from "@/lib/volume";

/**
 * Ishlab chiqarish bosh sahifasi va direktorga kunlik hisobot — bitta kun bo'yicha hamma raqamlar.
 * Hisobot sahifasi ham, bosh sahifa ham shu funksiyadan o'qiydi: ikki joyda ikki xil son chiqmasin.
 *
 * Ishlab chiqarilgan miqdor saqlanmaydi — `madeWhere` (StockMove) yig'indisi:
 * beton zames bilan, dona mahsulot (plita, ustun) brigada qaydi yoki «Tayyor mahsulot qo'shish» bilan shu jurnalga tushadi.
 */

/** Brak sabablari — formada tayyor ro'yxat, boshqasi izohga yoziladi. */
export const DEFECT_REASONS = ["Yoriq / sinish", "O'lcham mos emas", "Mustahkamlik yetmadi", "Armatura chiqib qolgan", "Tashishda shikastlandi", "Boshqa"];

/** Bosh sahifa ishlab chiqarish ko'rinishida ochiladigan rollar (direktor — `?view=production`). */
export const PRODUCTION_HOME_ROLES = ["PRODUCTION", "SUPERVISOR"] as const;

/** Oydagi ish kunlari (yakshanbasiz) — kunlik plan bo'sh bo'lsa oylik plan shunga bo'linadi. */
export const workDays = (ym: string) => monthDays(ym).filter((d) => !d.weekend);

const LOAD_STATUSES = ["CONFIRMED", "IN_PRODUCTION", "DELIVERED", "CLOSED"] as const;

/** "YYYY-MM-DD" (mahalliy kun) → [kun boshi, ertasi kun boshi) mahalliy vaqtda. */
export function localRange(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return { from: new Date(y, m - 1, d), to: new Date(y, m - 1, d + 1), monthFrom: new Date(y, m - 1, 1) };
}

type Sum = Map<string, number>;
const add = (m: Sum, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/**
 * 5. Kunlik yuklash — shu kunga yetkazish sanasi qo'yilgan qabul qilingan zayavkalar va mahsulot bo'yicha jami.
 * Veb bosh sahifa (`productionDay`) va mobil ilova bosh ekrani shu bitta funksiyadan o'qiydi.
 */
export async function dayLoad(from: Date, to: Date) {
  const loadOrders = await db.order.findMany({
    where: { kind: "SALE", deliveryDate: { gte: from, lt: to }, status: { in: [...LOAD_STATUSES] } },
    orderBy: [{ deliveryTime: "asc" }, { orderNo: "asc" }],
    select: {
      id: true, orderNo: true, deliveryTime: true, status: true, needsDelivery: true, customerId: true,
      customer: { select: { name: true } },
      items: { select: { qtyM3: true, product: { select: { id: true, code: true, name: true, unit: true } } } },
      trips: { where: { status: { not: "CANCELLED" } }, select: { qtyM3: true } },
    },
  });
  const loadByProduct = new Map<string, { id: string; code: string; name: string; unit: string; need: number; orders: number }>();
  const loadOrderRows = loadOrders.map((o) => {
    const need = o.items.reduce((s, i) => s + Number(i.qtyM3), 0);
    const shipped = o.trips.reduce((s, t) => s + Number(t.qtyM3), 0);
    for (const i of o.items) {
      const cur = loadByProduct.get(i.product.id) ?? { ...i.product, need: 0, orders: 0 };
      cur.need += Number(i.qtyM3); cur.orders += 1;
      loadByProduct.set(i.product.id, cur);
    }
    return {
      id: o.id, orderNo: o.orderNo, time: o.deliveryTime, status: o.status, pickup: !o.needsDelivery, customerId: o.customerId, customer: o.customer.name,
      items: o.items.map((i) => ({ code: i.product.code, name: i.product.name, unit: i.product.unit, qty: Number(i.qtyM3) })),
      need, shipped, left: Math.max(0, need - shipped),
    };
  });

  return { products: [...loadByProduct.values()].sort((a, b) => b.need - a.need), orders: loadOrderRows };
}

/** Bitta kunning yuklashi ("YYYY-MM-DD", mahalliy kun) — mobil bosh ekran uchun. */
export const todayLoad = (iso: string) => { const { from, to } = localRange(iso); return dayLoad(from, to); };

export async function productionDay(iso: string) {
  const { from, to, monthFrom } = localRange(iso);
  const ym = iso.slice(0, 7);
  const [year, month] = ym.split("-").map(Number);

  const [staff, brigades, progressToday, progressMonth, openTasks, load, outputs, plans, defects, productRows] = await Promise.all([
    productionStaff(iso),
    db.brigade.findMany({ where: { isActive: true, isBru: false }, orderBy: { name: "asc" }, select: { id: true, name: true, leader: { select: { fullName: true } } } }),
    db.taskProgress.findMany({
      where: { date: { gte: from, lt: to } },
      orderBy: { date: "asc" },
      select: { qty: true, date: true, note: true, createdBy: { select: { fullName: true } }, task: { select: { taskNo: true, brigadeId: true, order: { select: { orderNo: true } }, orderItem: { select: { product: { select: { name: true, unit: true } } } } } } },
    }),
    db.taskProgress.findMany({ where: { date: { gte: monthFrom, lt: to } }, select: { qty: true, task: { select: { brigadeId: true, orderItem: { select: { product: { select: { unit: true } } } } } } } }),
    db.brigadeTask.findMany({ where: { status: { in: ["NEW", "IN_PROGRESS"] } }, select: { brigadeId: true, dueDate: true } }),
    dayLoad(from, to),
    db.stockMove.findMany({ where: { AND: [madeWhere()], productId: { not: null }, date: { gte: monthFrom, lt: to } }, select: { productId: true, qty: true, date: true } }),
    db.productionPlan.findMany({ where: { year, month }, include: { product: { select: { id: true, code: true, name: true, unit: true } }, setBy: { select: { fullName: true } } } }),
    db.productDefect.findMany({
      where: { date: { gte: monthFrom, lt: to } },
      orderBy: { date: "desc" },
      include: { product: { select: { id: true, code: true, name: true, unit: true } }, brigade: { select: { name: true } }, createdBy: { select: { fullName: true } } },
    }),
    db.product.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, unit: true, volumeM3: true, weightKg: true }, orderBy: { code: "asc" } }),
  ]);
  // 1 birlik hajmi faqat shu yerda hisoblanadi — Decimal maydonlar mijoz formalariga (`products`) ketmasin
  const volOf = new Map<string, UnitVolume | null>(productRows.map((p) => [p.id, unitVolume(p)]));
  const products = productRows.map((p) => ({ id: p.id, code: p.code, name: p.name, unit: p.unit }));
  const productById = new Map(products.map((p) => [p.id, p]));

  // ── 1–2. Sex xodimlari va davomat (faqat ishlab chiqarish tarkibi — `production-staff.ts`) ──
  const byPosition = new Map<string, number>();
  for (const e of staff.members) add(byPosition, e.position || "—", 1);
  const present = staff.members
    .filter((e) => e.status === "PRESENT")
    .sort((a, b) => (a.checkIn ?? "99").localeCompare(b.checkIn ?? "99"));
  const away = staff.members.filter((e) => e.status && e.status !== "PRESENT").map((e) => ({ ...e, status: e.status! }));
  const notMarked = staff.members.filter((e) => !e.status);

  // ── 4. Brigadalar ishi ──
  const brigadeRows = brigades.map((b) => {
    const today = progressToday.filter((p) => p.task.brigadeId === b.id);
    const monthRows = progressMonth.filter((p) => p.task.brigadeId === b.id);
    const open = openTasks.filter((t) => t.brigadeId === b.id);
    return {
      id: b.id, name: b.name, leader: b.leader?.fullName ?? null,
      today: today.map((p) => ({ qty: Number(p.qty), unit: p.task.orderItem.product.unit, product: p.task.orderItem.product.name, taskNo: p.task.taskNo, orderNo: p.task.order.orderNo, by: p.createdBy.fullName, at: p.date, note: p.note })),
      todayText: fmtUnitTotals(today.map((p) => ({ unit: p.task.orderItem.product.unit, qty: p.qty }))),
      monthText: fmtUnitTotals(monthRows.map((p) => ({ unit: p.task.orderItem.product.unit, qty: p.qty }))),
      openCount: open.length,
      overdue: open.filter((t) => t.dueDate < from).length,
    };
  });

  // ── 6–7. Ishlab chiqarilgan, plan, brak ──
  const outMonth: Sum = new Map(), outDay: Sum = new Map();
  for (const m of outputs) {
    add(outMonth, m.productId!, Number(m.qty));
    if (m.date >= from) add(outDay, m.productId!, Number(m.qty));
  }
  const defMonth: Sum = new Map(), defDay: Sum = new Map();
  for (const d of defects) {
    add(defMonth, d.productId, Number(d.qty));
    if (d.date >= from) add(defDay, d.productId, Number(d.qty));
  }
  const wd = workDays(ym);
  const elapsed = wd.filter((d) => d.iso <= iso).length; // shu kungacha o'tgan ish kunlari
  const planRows = plans
    .map((p) => {
      const monthQty = Number(p.monthQty);
      const dayQty = p.dayQty !== null ? Number(p.dayQty) : wd.length ? monthQty / wd.length : 0;
      const factMonth = outMonth.get(p.productId) ?? 0;
      const factDay = outDay.get(p.productId) ?? 0;
      const expected = Math.min(monthQty, dayQty * elapsed); // shu kungacha bajarilishi kerak edi
      return {
        id: p.id, product: p.product, monthQty, dayQty, dayQtyManual: p.dayQty !== null, note: p.note, setBy: p.setBy.fullName, updatedAt: p.updatedAt,
        factDay, factMonth, defectDay: defDay.get(p.productId) ?? 0, defectMonth: defMonth.get(p.productId) ?? 0,
        dayPct: dayQty > 0 ? (factDay / dayQty) * 100 : 0,
        monthPct: monthQty > 0 ? (factMonth / monthQty) * 100 : 0,
        behind: Math.max(0, expected - factMonth),
      };
    })
    .sort((a, b) => a.product.code.localeCompare(b.product.code));

  // Ishlab chiqarish samaradorligi m³ da: miqdor × 1 birlik hajmi (plitadan necha kub); hajmi noma'lum mahsulot kirmaydi
  const toM3 = (sums: Sum) => {
    let m3 = 0, approx = false;
    for (const [id, q] of sums) { const v = volOf.get(id); if (v) { m3 += q * v.m3; approx ||= v.approx; } }
    return { m3: Math.round(m3 * 1000) / 1000, approx };
  };
  const producedM3 = { day: toM3(outDay), month: toM3(outMonth) };

  // Plansiz ishlab chiqarilganlar ham hisobotda ko'rinsin
  const producedIds = new Set([...outMonth.keys(), ...defMonth.keys()]);
  const produced = [...producedIds]
    .map((id) => ({ product: productById.get(id)!, day: outDay.get(id) ?? 0, month: outMonth.get(id) ?? 0, defectDay: defDay.get(id) ?? 0, defectMonth: defMonth.get(id) ?? 0 }))
    .filter((r) => r.product)
    .sort((a, b) => b.day - a.day || b.month - a.month);

  const defectRows = defects.map((d) => ({
    id: d.id, taskId: d.taskId, date: d.date, product: d.product, qty: Number(d.qty), amount: Number(d.amount), reason: d.reason, note: d.note,
    brigade: d.brigade?.name ?? null, by: d.createdBy.fullName, createdById: d.createdById,
  }));
  const byReason = new Map<string, number>();
  for (const d of defects) add(byReason, d.reason, 1);

  return {
    iso, ym, from,
    staff: { total: staff.total, byPosition: [...byPosition].sort((a, b) => b[1] - a[1]), groups: staff.groups, unassigned: staff.unassigned, members: staff.members },
    attendance: { present, away, notMarked, absent: staff.absent, leave: staff.leave, sick: staff.sick, dayoff: staff.dayoff },
    brigades: brigadeRows,
    load,
    plan: { rows: planRows, workDays: wd.length, elapsed },
    produced, producedM3,
    defects: { today: defectRows.filter((d) => d.date >= from), month: defectRows, byReason: [...byReason].sort((a, b) => b[1] - a[1]) },
    products,
  };
}

export type ProductionDay = Awaited<ReturnType<typeof productionDay>>;
