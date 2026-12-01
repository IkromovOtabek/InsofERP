import { db } from "@/lib/db";
import { realizationOptions } from "@/lib/realization-log";
import { PAY_GROUPS, payGroupOf } from "@/lib/order-day-sheet";
import { driverPositionNames } from "@/lib/positions";
import { withoutNds } from "@/lib/nds";
import { dateRu } from "@/lib/format";
import type { TtnOptions } from "./ttn-form";

/** TTN formasi ro'yxatlari: realizatsiya takliflari + haydovchilar (mashinasi bilan) + ochiq zayavkalar (to'ldirish uchun). */
export async function ttnOptions(): Promise<TtnOptions> {
  const [base, employees, driverNames, orders, catalog] = await Promise.all([
    realizationOptions(),
    db.employee.findMany({ where: { isActive: true }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true, vehicle: { select: { plate: true } }, mainOfVehicles: { select: { plate: true }, take: 1 } } }),
    driverPositionNames(),
    db.order.findMany({
      where: { kind: "SALE", status: { in: ["CONFIRMED", "IN_PRODUCTION"] } }, orderBy: { deliveryDate: "desc" }, take: 300,
      select: {
        id: true, orderNo: true, deliveryDate: true, deliveryAddress: true, onCredit: true, payMethod: true,
        customer: { select: { name: true } }, site: { select: { name: true } },
        items: { orderBy: { id: "asc" }, select: { qtyM3: true, price: true, nds: true, product: { select: { name: true, unit: true } } } },
      },
    }),
    // Katalog narxi (QQS'siz) — mahsulot tanlanganda, mijozning oxirgi narxi bo'lmasa shu tushadi
    db.product.findMany({ where: { isActive: true }, select: { name: true, price: true } }),
  ]);
  const catPrice = new Map(catalog.map((p) => [p.name.toLowerCase(), Number(p.price)]));
  const names = new Set(driverNames.map((n) => n.trim().toLowerCase()));
  const drivers = employees.filter((e) => names.has(e.position.trim().toLowerCase()))
    .map((e) => ({ id: e.id, name: e.fullName, plate: e.mainOfVehicles[0]?.plate ?? e.vehicle?.plate ?? null }));
  return {
    customers: base.customers, products: base.products.map((p) => ({ name: p.name, unit: p.unit, price: catPrice.get(p.name.toLowerCase()) ?? 0 })), sellers: base.sellers,
    vehicles: base.vehicles, loadPlaces: base.loadPlaces, destinations: base.destinations, drivers,
    pays: PAY_GROUPS.map((g) => ({ key: g.key, label: g.label })),
    orders: orders.map((o) => ({
      id: o.id, label: `${o.orderNo} · ${dateRu(o.deliveryDate)} · ${o.customer.name}`, customerName: o.customer.name,
      destination: o.site?.name || o.deliveryAddress || "", payGroup: payGroupOf(o),
      lines: o.items.map((i) => ({ productName: i.product.name, unit: i.product.unit, qty: String(Number(i.qtyM3)), price: String(i.nds ? withoutNds(Number(i.price)) : Number(i.price)), note: "" })),
    })),
  };
}
