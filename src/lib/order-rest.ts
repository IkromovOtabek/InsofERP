import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { canDoByUserId } from "@/lib/auth";
import { customerCredit } from "@/lib/finance";
import { date, dateTime, deliveryAt, isoDate, money } from "@/lib/format";
import { notifyAfter, notifyEmployees, notifyRoles, notifyUsers } from "@/lib/notify";
import { cancelOrderWithReason } from "@/lib/order-docs";
import { orderTotal } from "@/lib/order-total";
import { dailyOrderLimitError } from "@/lib/orders";
import { OPEN_STATUSES, syncPaymentRequest } from "@/lib/payment-requests";
import { orderLines, tripCoveredQty } from "@/lib/trips";
import { fmtUnitTotals } from "@/lib/unit";
import { ttnOrderRest } from "@/lib/waybill";
import { isWorkDay, workCalendar } from "@/lib/work-calendar";
import type { OrderRestAction, Prisma, Role } from "@/generated/prisma";

/**
 * Qoldiq markazi (2026-12-14). Zayavka qoldig'i — TTN yoki yetkazilgan reys bilan jo'natilmagan qismi
 * (har qator bo'yicha jo'natilgani = TTN'lardagi va yetkazilgan reyslardagi miqdorning kattasi).
 * Qoldiq bilan uch amal, istalgan vaqtda (TTN yozilgandan keyin majburiy savol yo'q):
 *  · SHIFT — zayavka boshqa kunga ko'chadi (hujjat bitta, yangi kunning kunlik limiti tekshiriladi);
 *  · MOVE — qoldiq boshqa ochiq zayavkaga qo'shiladi (manba qatori kamayadi, nishonda qator ko'payadi yoki yangi qator);
 *  · CANCEL — qoldiq bekor: qator miqdori jo'natilganiga tushadi. Bron o'zi bo'shaydi (`lib/ostatka.ts` qtyM3 − jo'natilgan),
 *    brigada ishlab chiqargan dona mahsulot hovlida erkin qoldiq bo'ladi; beton xomashyosi faqat zames paytida sarflanadi.
 * Doimiy mijoz (`Customer.autoCarryRest`) qoldig'i kun oxirida o'zi keyingi ish kuniga ko'chadi (AUTO_SHIFT, `reminders.ts`).
 * Hammasi `OrderRestLog` + `AuditLog` ga yoziladi.
 */

export const REST_STATUSES = ["CONFIRMED", "IN_PRODUCTION"] as const;
/** Qoldiq qabul qila oladigan zayavka holatlari (MOVE nishoni) */
const TARGET_STATUSES = ["DRAFT", "CONFIRMED", "IN_PRODUCTION"] as const;
const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export type RestItem = { id: string; productId: string; productName: string; unit: string; qty: number; shipped: number; rest: number; price: number; nds: boolean };
export type OrderRestRow = { items: RestItem[]; restText: string; hasRest: boolean; shippedAny: boolean };

const ORDER_SELECT = {
  id: true, kind: true, status: true,
  items: { orderBy: { id: "asc" }, select: { id: true, productId: true, qtyM3: true, price: true, nds: true, product: { select: { name: true, unit: true } } } },
  trips: { where: { status: "DELIVERED" }, select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true, productId: true, vehicle: { select: { type: true } } } },
} satisfies Prisma.OrderSelect;
type RestOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

/** Zayavkalar qoldig'i: id → qatorlar (miqdor, jo'natilgan, qoldiq). */
export async function orderRest(ids: string[]): Promise<Map<string, OrderRestRow>> {
  const list = [...new Set(ids)].filter(Boolean);
  if (!list.length) return new Map();
  const orders = await db.order.findMany({ where: { id: { in: list } }, select: ORDER_SELECT });
  return restOf(orders);
}

async function restOf(orders: RestOrder[]): Promise<Map<string, OrderRestRow>> {
  const ttn = await ttnOrderRest(orders.map((o) => ({ id: o.id, items: o.items.map((i) => ({ productName: i.product.name, qty: Number(i.qtyM3) })) })));
  const out = new Map<string, OrderRestRow>();
  for (const o of orders) {
    const byTrip = orderLines({ items: o.items.map((i) => ({ productId: i.productId, qtyM3: i.qtyM3, product: i.product, tasks: [] })), trips: o.trips });
    const ttnLeft = ttn.get(o.id) ?? [];
    const items = o.items.map((i, n): RestItem => {
      const q = Number(i.qtyM3);
      const shipped = Math.min(q, Math.max(byTrip[n]?.shipped ?? 0, q - (ttnLeft[n] ?? q)));
      return { id: i.id, productId: i.productId, productName: i.product.name, unit: i.product.unit, qty: r3(q), shipped: r3(shipped), rest: r3(Math.max(0, q - shipped)), price: Number(i.price), nds: i.nds };
    });
    const restRows = items.filter((i) => i.rest > EPS);
    out.set(o.id, { items, restText: fmtUnitTotals(restRows.map((i) => ({ unit: i.unit, qty: i.rest }))), hasRest: restRows.length > 0, shippedAny: items.some((i) => i.shipped > EPS) });
  }
  return out;
}

// ───────────────────────── Oyna ma'lumoti ─────────────────────────

export type RestTarget = { id: string; label: string; sameCustomer: boolean };
export type RestHistory = { id: string; action: OrderRestAction; restText: string; fromDate: string | null; toDate: string | null; target: string | null; reason: string | null; by: string; at: string };
export type OrderRestInfo = {
  id: string; customerName: string; customerId: string; deliveryDate: string; deliveryTime: string | null; status: string; autoCarry: boolean;
  items: RestItem[]; restText: string; hasRest: boolean; shippedAny: boolean; editable: boolean;
  /** Zames qilingan beton jo'natilganidan ko'p — ortiqcha beton (qaytgan) haqida ogohlantirish */
  zames: { made: number; shipped: number } | null;
  targets: RestTarget[]; history: RestHistory[];
  can: { shift: boolean; move: boolean; cancel: boolean; auto: boolean };
};

/** Zayavka nomi (raqam ko'rsatilmaydi): «Mijoz · 23/12/2026 · 14:00» */
const orderName = (o: { customer: { name: string }; deliveryDate: Date; deliveryTime: string | null }) => `${o.customer.name} · ${deliveryAt(o.deliveryDate, o.deliveryTime)}`;
const NAME_SELECT = { deliveryDate: true, deliveryTime: true, customer: { select: { name: true } } } as const;

export async function orderRestInfo(id: string, userId: string): Promise<OrderRestInfo | null> {
  const o = await db.order.findUnique({
    where: { id },
    select: { ...ORDER_SELECT, deliveryDate: true, deliveryTime: true, customerId: true, customer: { select: { name: true, autoCarryRest: true } },
      batches: { where: { cancelledAt: null }, select: { qtyM3: true } } },
  });
  if (!o || o.kind !== "SALE") return null;
  const [rest, targets, logs, canShift, canMove, canCancel, canAuto] = await Promise.all([
    restOf([o]),
    db.order.findMany({
      where: { kind: "SALE", status: { in: [...TARGET_STATUSES] }, id: { not: id }, ttnDoneAt: null }, orderBy: { deliveryDate: "desc" }, take: 200,
      select: { id: true, createdAt: true, customerId: true, ...NAME_SELECT, site: { select: { name: true } }, deliveryAddress: true },
    }),
    db.orderRestLog.findMany({ where: { OR: [{ orderId: id }, { targetOrderId: id }] }, orderBy: { createdAt: "desc" }, take: 30,
      select: { id: true, action: true, restText: true, fromDate: true, toDate: true, reason: true, userId: true, createdAt: true, orderId: true, order: { select: NAME_SELECT }, targetOrder: { select: NAME_SELECT } } }),
    canDoByUserId(userId, "orders", "rest_shift"), canDoByUserId(userId, "orders", "rest_move"), canDoByUserId(userId, "orders", "rest_cancel"), canDoByUserId(userId, "orders", "rest_auto"),
  ]);
  const users = new Map((await db.user.findMany({ where: { id: { in: [...new Set(logs.map((l) => l.userId).filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const r = rest.get(id)!;
  const concreteShipped = r.items.filter((i) => i.unit === "m3").reduce((s, i) => s + i.shipped, 0);
  const made = o.batches.reduce((s, b) => s + Number(b.qtyM3), 0);
  // Bir mijozning bir kunga, bir manzilga ikki zayavkasi — ochilgan vaqti bilan ajraladi (qoldiq boshqasiga tushib ketmasin)
  const targetName = (t: (typeof targets)[number]) => `${deliveryAt(t.deliveryDate, t.deliveryTime)} · ${t.customer.name}${t.site?.name || t.deliveryAddress ? ` · ${t.site?.name || t.deliveryAddress}` : ""}`;
  const twins = new Map<string, number>();
  for (const t of targets) twins.set(targetName(t), (twins.get(targetName(t)) ?? 0) + 1);
  return {
    id, customerName: o.customer.name, customerId: o.customerId, deliveryDate: isoDate(o.deliveryDate), deliveryTime: o.deliveryTime, status: o.status, autoCarry: o.customer.autoCarryRest,
    ...r, editable: (REST_STATUSES as readonly string[]).includes(o.status),
    zames: made > concreteShipped + 0.05 ? { made: r3(made), shipped: r3(concreteShipped) } : null,
    targets: targets
      .map((t) => ({ id: t.id, sameCustomer: t.customerId === o.customerId, label: `${targetName(t)}${twins.get(targetName(t))! > 1 ? ` · ochilgan ${dateTime(t.createdAt)}` : ""}` }))
      .sort((a, b) => Number(b.sameCustomer) - Number(a.sameCustomer)),
    history: logs.map((l) => ({
      id: l.id, action: l.action, restText: l.restText, reason: l.reason, at: l.createdAt.toISOString(),
      fromDate: l.fromDate ? isoDate(l.fromDate) : null, toDate: l.toDate ? isoDate(l.toDate) : null,
      // Shu zayavkaga boshqasidan kelgan qoldiq — «Mijoz · sana zayavkasidan keldi»
      target: l.orderId === id ? (l.targetOrder ? orderName(l.targetOrder) : null) : `${orderName(l.order)} zayavkasidan keldi`,
      by: l.userId ? (users.get(l.userId) ?? "—") : "Avtomatik",
    })),
    can: { shift: canShift, move: canMove, cancel: canCancel, auto: canAuto },
  };
}

// ───────────────────────── Amallar ─────────────────────────

class RestError extends Error {}
export type RestResult = { ok: true; note: string; gone?: boolean } | { error: string };

const logItems = (rows: { productName: string; unit: string; qty: number }[]) => rows.map((x) => ({ productName: x.productName, unit: x.unit, qty: r3(x.qty) }));
const crewRoles = (units: string[]): Role[] => (units.length && units.every((u) => u === "m3") ? ["LOGISTICS"] : ["PRODUCTION", "LOGISTICS"]);

function dayStart(d: Date) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

/**
 * Qoldiqni boshqa kunga ko'chirish. `auto` — doimiy mijozda kun oxiridagi avtomatik ko'chirish (ruxsat tekshirilmaydi, userId bo'sh).
 * Zayavka sanasi yangi kunga o'tadi, TTN ro'yxatiga qaytadi (`ttnDoneAt` bo'shaydi), ochiq topshiriq va bosh to'lov muddati ham.
 */
export async function shiftRest(id: string, toDate: Date, userId: string | null, opts?: { reason?: string; auto?: boolean }): Promise<RestResult> {
  if (!opts?.auto && (!userId || !(await canDoByUserId(userId, "orders", "rest_shift")))) return { error: "Qoldiqni ko'chirishga ruxsatingiz yo'q" };
  const to = dayStart(toDate);
  if (!Number.isFinite(to.getTime())) return { error: "Sana noto'g'ri" };
  if (to < dayStart(new Date())) return { error: "O'tgan sanaga ko'chirib bo'lmaydi" };
  if (to.getTime() > Date.now() + 366 * 86_400_000) return { error: "Sana bir yildan uzoq bo'lmasin" };
  const why = (opts?.reason ?? "").trim().slice(0, 300) || null;
  const rest = (await orderRest([id])).get(id);
  if (!rest?.hasRest) return { error: "Bu zayavkada qoldiq yo'q — hammasiga TTN yozilgan" };
  const restRows = rest.items.filter((i) => i.rest > EPS);

  let info: { orderNo: string; customer: string; createdById: string; from: Date; units: string[] };
  try {
    info = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${id} FOR UPDATE`;
      const o = await tx.order.findUnique({ where: { id }, select: { orderNo: true, kind: true, status: true, deliveryDate: true, createdById: true, customer: { select: { name: true } } } });
      if (!o || o.kind !== "SALE") throw new RestError("Zayavka topilmadi");
      if (!(REST_STATUSES as readonly string[]).includes(o.status)) throw new RestError("Faqat qabul qilingan (jarayondagi) zayavka qoldig'i ko'chiriladi");
      if (dayStart(o.deliveryDate).getTime() === to.getTime()) throw new RestError(`Zayavka allaqachon ${date(to)} kunida`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"orderday:" + to.toISOString()}))`;
      const limitErr = await dailyOrderLimitError(tx, id, to, restRows.map((i) => ({ qtyM3: i.rest, product: { unit: i.unit } })), "Boshqa kunni tanlang yoki direktor limitni Sozlamalar → Limitlar'da oshirsin");
      if (limitErr) throw new RestError(limitErr);
      const u = await tx.order.updateMany({ where: { id, status: { in: [...REST_STATUSES] } }, data: { deliveryDate: to, dateUnknown: false, ttnDoneAt: null } });
      if (u.count !== 1) throw new RestError("Zayavka shu payt o'zgardi — sahifani yangilang");
      await tx.brigadeTask.updateMany({ where: { orderId: id, status: { in: ["NEW", "IN_PROGRESS"] } }, data: { dueDate: to } });
      await tx.paymentRequest.updateMany({ where: { orderId: id, status: { in: ["PENDING", "PARTIAL"] } }, data: { dueDate: to } });
      await tx.orderRestLog.create({ data: { orderId: id, action: opts?.auto ? "AUTO_SHIFT" : "SHIFT", restText: rest.restText, items: logItems(restRows.map((i) => ({ ...i, qty: i.rest }))), fromDate: o.deliveryDate, toDate: to, reason: why, userId } });
      await audit(tx, userId ?? o.createdById, "UPDATE", "Order", id, { deliveryDate: o.deliveryDate }, { deliveryDate: to, rest: rest.restText, via: opts?.auto ? "rest-auto-shift" : "rest-shift", reason: why });
      return { orderNo: o.orderNo, customer: o.customer.name, createdById: o.createdById, from: o.deliveryDate, units: restRows.map((i) => i.unit) };
    });
  } catch (e) {
    if (e instanceof RestError) return { error: e.message };
    throw e;
  }
  notifyAfter(async () => {
    const n = { type: "ORDER_RESCHEDULED", title: `Qoldiq ko'chirildi — ${info.customer}`, body: `${rest.restText} · ${date(info.from)} → ${date(to)}${opts?.auto ? " (avtomatik, doimiy mijoz)" : ""}${why ? ` · ${why}` : ""}`, link: { key: "orders", id } };
    await notifyRoles(crewRoles(info.units), n, { except: userId });
    if (info.createdById !== userId) await notifyUsers([info.createdById], n);
  });
  return { ok: true, note: `${rest.restText} ${date(to)} kuniga ko'chirildi` };
}

type CutOrder = {
  id: string; status: string; deliveryFee: unknown; prepayAmount: unknown;
  items: { id: string; productId: string; qtyM3: unknown; price: unknown; tasks: { id: string; qty: unknown; doneQty: unknown; status: string; brigade: { leaderId: string | null } }[] }[];
  invoices: { invoiceNo: string; amount: unknown }[];
};
const CUT_INCLUDE = {
  items: { orderBy: { id: "asc" }, include: { product: { select: { name: true, unit: true } }, tasks: { select: { id: true, qty: true, doneQty: true, status: true, brigade: { select: { leaderId: true } } } } } },
  invoices: { where: { status: { not: "CANCELLED" } }, select: { invoiceNo: true, amount: true } },
  customer: { select: { name: true } },
} satisfies Prisma.OrderInclude;

/**
 * Qator miqdorlarini kamaytirish (MOVE va CANCEL uchun umumiy). Tranzaksiya ichida, zayavka qulflangan holda.
 * Qator 0 bo'lib topshirig'i yo'q bo'lsa — o'chadi (`orderCloseAtDelivered` dagi qoida). Ochiq brigada topshiriqlari
 * yangi miqdordan oshmasin: ortig'i kamayadi (bajarilganidan pastga emas) — bajarilgani bor bo'lsa DONE, yo'q bo'lsa CANCELLED.
 * Schyot yangi summadan katta bo'lsa — rad etiladi; bosh to'lov va uning so'rovi yangi summadan oshmaydi.
 */
async function cutItems(tx: Prisma.TransactionClient, o: CutOrder, cut: Map<string, number>, userId: string, why: string, via: string) {
  const after = o.items.map((i) => ({ qtyM3: Math.max(0, r3(Number(i.qtyM3) - (cut.get(i.id) ?? 0))), price: Number(i.price) }));
  const fee = Number(o.deliveryFee ?? 0);
  const oldTotal = orderTotal({ items: o.items.map((i) => ({ qtyM3: Number(i.qtyM3), price: Number(i.price) })), deliveryFee: fee });
  const newTotal = orderTotal({ items: after, deliveryFee: fee });
  const invoiced = o.invoices.reduce((s, i) => s + Number(i.amount), 0);
  if (invoiced > newTotal + 0.005) throw new RestError(`Schyot (${o.invoices.map((i) => i.invoiceNo).join(", ")}) ${money(invoiced)} — yangi summa ${money(newTotal)} dan katta. Avval schyotni tuzating yoki bekor qiling`);
  const leaders = new Set<string>();
  for (const [n, i] of o.items.entries()) {
    const q = cut.get(i.id) ?? 0;
    if (q <= EPS) continue;
    const next = after[n]!.qtyM3;
    if (next <= EPS && i.tasks.length === 0) {
      const d = await tx.orderItem.deleteMany({ where: { id: i.id, orderId: o.id, tasks: { none: {} } } });
      if (d.count !== 1) throw new RestError("Qatorga shu payt brigada tayinlandi — sahifani yangilab qayta urining");
      continue;
    }
    await tx.orderItem.update({ where: { id: i.id }, data: { qtyM3: next } });
    // Topshiriqlar jami yangi miqdordan oshmasin (bekor qilinganlari hisobga kirmaydi)
    let excess = i.tasks.filter((t) => t.status !== "CANCELLED").reduce((s, t) => s + Number(t.qty), 0) - next;
    for (const t of [...i.tasks].reverse()) {
      if (excess <= EPS) break;
      if (t.status !== "NEW" && t.status !== "IN_PROGRESS") continue;
      const done = Number(t.doneQty), qty = Number(t.qty);
      const d = Math.min(excess, qty - done);
      if (d <= EPS) continue;
      const nq = r3(qty - d);
      const data = nq <= done + EPS ? (done > EPS ? { qty: done, status: "DONE" as const } : { status: "CANCELLED" as const }) : { qty: nq };
      const u = await tx.brigadeTask.updateMany({ where: { id: t.id, status: t.status, doneQty: t.doneQty as Prisma.Decimal }, data });
      if (u.count !== 1) throw new RestError("Brigada topshirig'i shu payt yangilandi — sahifani yangilab qayta urining");
      await audit(tx, userId, "UPDATE", "BrigadeTask", t.id, { qty, doneQty: done, status: t.status }, { ...data, reason: why, via });
      if (t.brigade.leaderId) leaders.add(t.brigade.leaderId);
      excess -= d;
    }
  }
  if (o.prepayAmount != null && Number(o.prepayAmount) > newTotal + 0.005) await tx.order.update({ where: { id: o.id }, data: { prepayAmount: r2(newTotal) } });
  const req = await tx.paymentRequest.findUnique({ where: { orderId: o.id } });
  if (req && OPEN_STATUSES.includes(req.status) && Number(req.amount) > newTotal + 0.005) {
    await tx.paymentRequest.update({ where: { id: req.id }, data: { amount: r2(newTotal) } });
    await audit(tx, userId, "UPDATE", "PaymentRequest", req.id, { amount: Number(req.amount) }, { amount: r2(newTotal), via });
    await syncPaymentRequest(tx, o.id, userId);
  }
  return { oldTotal, newTotal, leaders: [...leaders] };
}

/** Foydalanuvchi kiritgan miqdorlar → qator bo'yicha kesim (qoldiqdan oshmasin). Bo'sh — butun qoldiq. */
function pickCut(rest: OrderRestRow, qtys: Record<string, number> | null): Map<string, number> {
  const cut = new Map<string, number>();
  for (const i of rest.items) {
    if (i.rest <= EPS) continue;
    const want = qtys ? Number(qtys[i.id] ?? 0) : i.rest;
    if (!Number.isFinite(want) || want < 0) throw new RestError(`${i.productName}: miqdor noto'g'ri`);
    if (want > i.rest + EPS) throw new RestError(`${i.productName}: qoldiq ${i.rest} — undan ko'p kiritib bo'lmaydi`);
    if (want > EPS) cut.set(i.id, r3(want));
  }
  if (!cut.size) throw new RestError("Miqdorni kiriting");
  return cut;
}

const cutRows = (rest: OrderRestRow, cut: Map<string, number>) => rest.items.filter((i) => cut.has(i.id)).map((i) => ({ productName: i.productName, unit: i.unit, qty: cut.get(i.id)! }));

/** Qoldiq (yoki uning bir qismi) boshqa ochiq zayavkaga: manba qatori kamayadi, nishonda o'sha mahsulot va narxdagi qator ko'payadi yoki yangi qator. */
export async function moveRest(id: string, targetId: string, qtys: Record<string, number> | null, reason: string, userId: string): Promise<RestResult> {
  if (!(await canDoByUserId(userId, "orders", "rest_move"))) return { error: "Qoldiqni boshqa zayavkaga o'tkazishga ruxsatingiz yo'q" };
  if (!targetId || targetId === id) return { error: "Qaysi zayavkaga o'tkazilishini tanlang" };
  const why = String(reason ?? "").trim().slice(0, 300);
  let res: { note: string; customer: string; target: string; createdIds: string[]; units: string[]; leaders: string[]; restText: string };
  try {
    const rest = (await orderRest([id])).get(id);
    if (!rest?.hasRest) throw new RestError("Bu zayavkada qoldiq yo'q");
    const cut = pickCut(rest, qtys);
    const rows = cutRows(rest, cut);
    const restText = fmtUnitTotals(rows.map((r) => ({ unit: r.unit, qty: r.qty })));
    const pre = await db.order.findUnique({ where: { id: targetId }, select: { kind: true, onCredit: true, customerId: true } });
    if (!pre || pre.kind !== "SALE") throw new RestError("Nishon zayavka topilmadi");
    const src = rest.items.filter((i) => cut.has(i.id));
    const added = src.reduce((s, i) => s + cut.get(i.id)! * i.price, 0);
    // Qarzga zayavkaga qo'shilsa — kredit limiti (bir mijoz bo'lsa manbadan ayrilgani qaytadi)
    if (pre.onCredit) {
      const c = await customerCredit(pre.customerId);
      const srcCustomer = (await db.order.findUnique({ where: { id }, select: { customerId: true } }))?.customerId;
      const need = added - (srcCustomer === pre.customerId ? added : 0);
      if (need > 0.005 && c.used + need > c.limit + 0.005) throw new RestError(`Nishon zayavka «Qarzga»: mijoz limiti yetmaydi (limit ${money(c.limit)}, ishlatilgan ${money(c.used)}, qo'shiladi ${money(need)})`);
    }
    res = await db.$transaction(async (tx) => {
      // Ikki zayavka — doim bir xil tartibda qulflanadi (deadlock bo'lmasin)
      for (const x of [id, targetId].sort()) await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${x} FOR UPDATE`;
      const o = await tx.order.findUnique({ where: { id }, include: CUT_INCLUDE });
      const t = await tx.order.findUnique({ where: { id: targetId }, include: { items: { select: { id: true, productId: true, qtyM3: true, price: true, nds: true, product: { select: { unit: true } } } }, customer: { select: { name: true } } } });
      if (!o || o.kind !== "SALE" || !(REST_STATUSES as readonly string[]).includes(o.status)) throw new RestError("Faqat qabul qilingan (jarayondagi) zayavka qoldig'i o'tkaziladi");
      if (!t || t.kind !== "SALE" || !(TARGET_STATUSES as readonly string[]).includes(t.status)) throw new RestError("Nishon zayavka yopilgan yoki bekor qilingan");
      const { oldTotal, newTotal, leaders } = await cutItems(tx, o, cut, userId, why || "boshqa zayavkaga", "rest-move");
      const createdIds: string[] = [];
      for (const s of o.items.filter((i) => cut.has(i.id))) {
        const q = cut.get(s.id)!;
        const same = t.items.find((x) => x.productId === s.productId && Number(x.price) === Number(s.price) && x.nds === s.nds);
        if (same) await tx.orderItem.update({ where: { id: same.id }, data: { qtyM3: r3(Number(same.qtyM3) + q) } });
        else createdIds.push((await tx.orderItem.create({ data: { orderId: targetId, productId: s.productId, qtyM3: q, price: s.price, nds: s.nds, bruId: s.bruId, loadBrigadeId: s.loadBrigadeId }, select: { id: true } })).id);
      }
      await tx.order.update({ where: { id: targetId }, data: { ttnDoneAt: null } });
      if (t.status !== "DRAFT") {
        const tItems = await tx.orderItem.findMany({ where: { orderId: targetId }, select: { qtyM3: true, product: { select: { unit: true } } } });
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"orderday:" + dayStart(t.deliveryDate).toISOString()}))`;
        const limitErr = await dailyOrderLimitError(tx, targetId, t.deliveryDate, tItems, "Boshqa zayavkani tanlang yoki direktor limitni oshirsin");
        if (limitErr) throw new RestError(limitErr);
      }
      if (!(await stillRest(tx, id))) await tx.order.update({ where: { id }, data: { ttnDoneAt: new Date() } });
      await tx.orderRestLog.create({ data: { orderId: id, action: "MOVE", restText, items: logItems(rows), targetOrderId: targetId, reason: why || null, userId } });
      await audit(tx, userId, "UPDATE", "Order", id, { total: oldTotal }, { total: newTotal, moved: restText, to: t.orderNo, reason: why || null, via: "rest-move" });
      await audit(tx, userId, "UPDATE", "Order", targetId, null, { added: restText, from: o.orderNo, createdItems: createdIds, via: "rest-move" });
      return { note: `${restText} — ${orderName(t)} zayavkasiga o'tkazildi · bu zayavka summasi ${money(oldTotal)} → ${money(newTotal)}`, customer: o.customer.name, target: orderName(t), createdIds, units: rows.map((r) => r.unit), leaders, restText };
    });
  } catch (e) {
    if (e instanceof RestError) return { error: e.message };
    throw e;
  }
  notifyAfter(async () => {
    const n = { type: "ORDER_CHANGED", title: `Qoldiq boshqa zayavkaga — ${res.customer}`, body: `${res.restText} → ${res.target}${why ? ` · ${why}` : ""}`, link: { key: "orders", id: targetId } };
    await notifyRoles(crewRoles(res.units), n, { except: userId });
    if (res.leaders.length) await notifyEmployees(res.leaders, { type: "TASK_CANCELLED", title: `Topshiriq kamaydi — ${res.customer}`, body: `Qoldiq «${res.target}» zayavkasiga o'tdi` });
  });
  return { ok: true, note: res.note };
}

/**
 * Qoldiqni bekor qilish / qaytarish: qator jo'natilganiga tushadi, bron bo'shaydi. Sabab majburiy.
 * Hali hech narsa jo'natilmagan zayavkada butun qoldiq tanlansa — zayavkaning o'zi bekor qilinadi (`orders.cancel` ruxsati, `cancelOrderWithReason`);
 * zames yoki rejadagi reysi bo'lsa — `orders.cancel_started` ruxsati bilan.
 */
export async function cancelRest(id: string, qtys: Record<string, number> | null, reason: string, userId: string): Promise<RestResult> {
  if (!(await canDoByUserId(userId, "orders", "rest_cancel"))) return { error: "Qoldiqni bekor qilishga ruxsatingiz yo'q" };
  const why = String(reason ?? "").trim().slice(0, 300);
  if (why.length < 3) return { error: "Sababini yozing" };
  let res: { note: string; customer: string; createdById: string; units: string[]; leaders: string[]; restText: string };
  try {
    const rest = (await orderRest([id])).get(id);
    if (!rest?.hasRest) throw new RestError("Bu zayavkada qoldiq yo'q");
    const cut = pickCut(rest, qtys);
    const full = rest.items.every((i) => i.rest <= EPS || Math.abs((cut.get(i.id) ?? 0) - i.rest) <= EPS);
    if (!rest.shippedAny && full) {
      if (!(await canDoByUserId(userId, "orders", "cancel")) && !(await canDoByUserId(userId, "orders", "cancel_started"))) return { error: "Hali hech narsa jo'natilmagan — butun zayavkani bekor qilishga ruxsatingiz yo'q" };
      const r = await cancelOrderWithReason(id, why, userId, { started: true });
      return r.ok ? { ok: true, note: "Hali hech narsa jo'natilmagan edi — zayavka butunlay bekor qilindi", gone: true } : { error: r.error };
    }
    const rows = cutRows(rest, cut);
    const restText = fmtUnitTotals(rows.map((r) => ({ unit: r.unit, qty: r.qty })));
    const pieces = rows.filter((r) => r.unit !== "m3");
    res = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${id} FOR UPDATE`;
      const o = await tx.order.findUnique({ where: { id }, include: CUT_INCLUDE });
      if (!o || o.kind !== "SALE" || !(REST_STATUSES as readonly string[]).includes(o.status)) throw new RestError("Faqat qabul qilingan (jarayondagi) zayavka qoldig'i bekor qilinadi");
      const { oldTotal, newTotal, leaders } = await cutItems(tx, o, cut, userId, why, "rest-cancel");
      if (!(await stillRest(tx, id))) await tx.order.update({ where: { id }, data: { ttnDoneAt: new Date() } });
      await tx.orderRestLog.create({ data: { orderId: id, action: "CANCEL", restText, items: logItems(rows), reason: why, userId } });
      await audit(tx, userId, "UPDATE", "Order", id, { total: oldTotal }, { total: newTotal, cancelled: restText, reason: why, via: "rest-cancel" });
      return {
        note: `${restText} bekor qilindi · summa ${money(oldTotal)} → ${money(newTotal)}${pieces.length ? " · tayyor dona mahsulot hovlida erkin qoldiq bo'ldi" : ""}`,
        customer: o.customer.name, createdById: o.createdById, units: rows.map((r) => r.unit), leaders, restText,
      };
    });
  } catch (e) {
    if (e instanceof RestError) return { error: e.message };
    throw e;
  }
  notifyAfter(async () => {
    const n = { type: "ORDER_CHANGED", title: `Qoldiq bekor qilindi — ${res.customer}`, body: `${res.restText} · sabab: ${why}`, link: { key: "orders", id } };
    await notifyRoles(crewRoles(res.units), n, { except: userId });
    if (res.createdById !== userId) await notifyUsers([res.createdById], n);
    if (res.leaders.length) await notifyEmployees(res.leaders, { type: "TASK_CANCELLED", title: `Topshiriq kamaydi — ${res.customer}`, body: "Mijoz qolganini olmaydi — ortiqcha ishni to'xtating" });
  });
  return { ok: true, note: res.note };
}

/**
 * «Qoldiqni bekor qilib yopish»: zayavkaning bir qismi berilgan, qolgani berilmaydi — berilmagani qoldiq hisoblanib
 * bekor qilinadi (`cancelRest`, butun qoldiq) va zayavka yopiladi. Yo'ldagi / yuklangan reys bo'lmasa va yetkazilgan
 * reyslar yangi miqdorni qoplasa — holat darhol DELIVERED (schyotlar to'langan bo'lsa CLOSED, `tripDelivered` dagi kabi).
 * Aks holda (TTN yozilgan, reys hali yo'lda) — miqdor TTN'ga tushadi, oxirgi reys yetkazilgach zayavka o'zi yopiladi.
 * Hali hech narsa berilmagan bo'lsa — zayavkaning o'zi bekor qilinadi (TTN ro'yxatidagi ommaviy tugma uchun).
 */
export async function closeRest(id: string, reason: string, userId: string): Promise<RestResult> {
  const rest = (await orderRest([id])).get(id);
  // Hech narsa berilmagan — yopiladigan narsa yo'q: butun zayavka bekor qilinadi (`cancelRest` → `orders.cancel` ruxsati)
  if (rest?.hasRest && !rest.shippedAny) return cancelRest(id, null, reason, userId);
  let note = "";
  if (rest?.hasRest) {
    const r = await cancelRest(id, null, reason, userId);
    if ("error" in r) return r;
    note = r.note;
  } else if (!(await canDoByUserId(userId, "orders", "rest_cancel"))) return { error: "Zayavkani yopishga ruxsatingiz yo'q" };
  const closed = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${id} FOR UPDATE`;
    const o = await tx.order.findUnique({
      where: { id },
      select: {
        status: true, kind: true,
        items: { orderBy: { id: "asc" }, select: { productId: true, qtyM3: true, product: { select: { name: true, unit: true } } } },
        trips: { where: { status: { not: "CANCELLED" } }, select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true, productId: true, vehicle: { select: { type: true } } } },
        invoices: { where: { status: { not: "CANCELLED" } }, select: { amount: true, status: true } },
      },
    });
    if (!o || o.kind !== "SALE" || !(REST_STATUSES as readonly string[]).includes(o.status)) return null;
    if (o.trips.some((t) => ["PLANNED", "LOADED", "ON_ROAD"].includes(t.status))) return null;
    const lines = orderLines({ items: o.items.map((i) => ({ ...i, tasks: [] })), trips: o.trips.filter((t) => t.status === "DELIVERED") });
    if (!o.items.length || o.items.some((i, n) => (lines[n]?.shipped ?? 0) < Number(i.qtyM3) - EPS)) return null;
    const total = await tx.order.findUniqueOrThrow({ where: { id }, select: { deliveryFee: true, items: { select: { qtyM3: true, price: true } } } });
    const sum = orderTotal({ items: total.items.map((i) => ({ qtyM3: Number(i.qtyM3), price: Number(i.price) })), deliveryFee: Number(total.deliveryFee) });
    const invoiced = o.invoices.reduce((s, i) => s + Number(i.amount), 0);
    const status = o.invoices.length > 0 && o.invoices.every((i) => i.status === "PAID") && invoiced >= sum - 0.005 ? "CLOSED" as const : "DELIVERED" as const;
    const u = await tx.order.updateMany({ where: { id, status: o.status }, data: { status, ttnDoneAt: new Date() } });
    if (u.count !== 1) return null;
    await audit(tx, userId, "STATUS_CHANGE", "Order", id, { status: o.status }, { status, reason: String(reason ?? "").trim().slice(0, 300), via: "rest-close" });
    return status;
  });
  const tail = closed ? `zayavka yopildi (${closed === "CLOSED" ? "to'langan" : "yetkazilgan"})` : "zayavka berilgan miqdorga tushdi — TTN bo'yicha reyslar yetkazilgach o'zi yopiladi";
  return { ok: true, note: note ? `${note} · ${tail}` : tail };
}

/** Tranzaksiya ichida: amaldan keyin zayavkada qoldiq qoldimi (TTN ro'yxatidan chiqarish uchun). */
async function stillRest(tx: Prisma.TransactionClient, id: string): Promise<boolean> {
  const items = await tx.orderItem.findMany({ where: { orderId: id }, select: { qtyM3: true, product: { select: { name: true } } } });
  const used = await tx.waybillLine.findMany({ where: { waybill: { orderId: id, status: { not: "CANCELLED" } } }, select: { qty: true } });
  const delivered = await tx.trip.findMany({ where: { orderId: id, status: "DELIVERED" }, select: { qtyM3: true, acceptedQty: true, returnedQty: true, status: true } });
  const total = items.reduce((s, i) => s + Number(i.qtyM3), 0);
  const shipped = Math.max(used.reduce((s, l) => s + Number(l.qty), 0), delivered.reduce((s, t) => s + tripCoveredQty(t), 0));
  return total - shipped > EPS;
}

// ───────────────────────── Kun oxiri: avto ko'chirish ─────────────────────────

/** Bugundan keyingi birinchi ish kuni (ish kalendari bo'yicha, 14 kun ichida). */
export async function nextWorkDay(from = new Date()): Promise<Date> {
  const cal = await workCalendar();
  const d = dayStart(from);
  for (let i = 0; i < 14; i++) {
    d.setDate(d.getDate() + 1);
    if (isWorkDay(cal, d)) return new Date(d);
  }
  const x = dayStart(from); x.setDate(x.getDate() + 1);
  return x;
}

/** Sanasi bugun yoki o'tgan, qoldig'i bor qabul qilingan zayavkalar (eng ko'pi 300). */
export async function dueRestOrders(now = new Date(), where?: Prisma.OrderWhereInput) {
  const end = dayStart(now); end.setDate(end.getDate() + 1);
  const orders = await db.order.findMany({
    where: { kind: "SALE", status: { in: [...REST_STATUSES] }, dateUnknown: false, deliveryDate: { lt: end }, ttnDoneAt: null, ...where },
    orderBy: { deliveryDate: "asc" }, take: 300,
    select: { ...ORDER_SELECT, orderNo: true, deliveryDate: true, customer: { select: { name: true, autoCarryRest: true } } },
  });
  const rest = await restOf(orders);
  return orders.flatMap((o) => { const r = rest.get(o.id)!; return r.hasRest ? [{ id: o.id, orderNo: o.orderNo, deliveryDate: o.deliveryDate, customer: o.customer.name, autoCarry: o.customer.autoCarryRest, ...r }] : []; });
}

/**
 * Doimiy mijozlar qoldig'ini keyingi ish kuniga ko'chirish — kun oxirida (`REST_CARRY_HOUR` dan keyin) eslatmalar aylanishida.
 * Ko'chirilgan zayavka sanasi ertaga bo'ladi — shu kuni qayta tanlanmaydi. Limit yetmasa — logistikaga xabar.
 */
export const REST_CARRY_HOUR = 19;
export async function runAutoCarry(now = new Date()): Promise<number> {
  if (now.getHours() < REST_CARRY_HOUR) return 0;
  const due = await dueRestOrders(now, { customer: { autoCarryRest: true } });
  if (!due.length) return 0;
  const to = await nextWorkDay(now);
  let n = 0;
  for (const o of due) {
    const r = await shiftRest(o.id, to, null, { auto: true, reason: "Doimiy mijoz — avtomatik" });
    if ("ok" in r) { n++; continue; }
    await notifyRoles(["LOGISTICS"], { type: "ORDER_REST", title: `Qoldiq avtomatik ko'chmadi — ${o.customer}`, body: `${date(o.deliveryDate)}: ${o.restText} · ${r.error}`, link: { key: "orders", id: o.id } });
  }
  return n;
}

export const REST_ACTION_LABEL: Record<OrderRestAction, string> = {
  SHIFT: "Boshqa kunga", AUTO_SHIFT: "Avto ko'chirish", MOVE: "Boshqa zayavkaga", CANCEL: "Bekor qilindi",
};
