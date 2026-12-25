import { db } from "@/lib/db";
import { activeBrus } from "@/lib/brigades";
import { isConcreteLoad, productNameKey } from "@/lib/product-name";
import { realizationOptions } from "@/lib/realization-log";
import { PAY_GROUPS, payGroupOf } from "@/lib/order-day-sheet";
import { driverPositionNames } from "@/lib/positions";
import { withoutNds } from "@/lib/nds";
import { dateTime, fmtNum, isoDate } from "@/lib/format";
import { ttnOrderRest } from "@/lib/waybill";
import type { TtnOptions } from "./ttn-form";

/** TTN formasi ro'yxatlari: realizatsiya takliflari + haydovchilar (mashinasi bilan) + ochiq zayavkalar (to'ldirish uchun). */
export async function ttnOptions(opts?: { excludeWaybillId?: string | null; keepOrderId?: string | null }): Promise<TtnOptions> {
  const keep = opts?.keepOrderId ?? null;
  const [base, employees, driverNames, orders, catalog, brus] = await Promise.all([
    realizationOptions(),
    db.employee.findMany({ where: { isActive: true }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true, vehicle: { select: { plate: true } }, mainOfVehicles: { select: { plate: true }, take: 1 } } }),
    driverPositionNames(),
    db.order.findMany({
      where: { kind: "SALE", status: { in: ["CONFIRMED", "IN_PRODUCTION"] }, OR: [{ ttnDoneAt: null }, ...(keep ? [{ id: keep }] : [])] }, orderBy: { deliveryDate: "desc" }, take: 300,
      select: {
        id: true, orderNo: true, createdAt: true, deliveryDate: true, deliveryTime: true, deliveryAddress: true, onCredit: true, payMethod: true,
        customer: { select: { name: true } }, site: { select: { name: true } },
        items: { orderBy: { id: "asc" }, select: { qtyM3: true, price: true, nds: true, product: { select: { name: true, unit: true } }, bru: { select: { name: true } }, loadBrigade: { select: { name: true } } } },
      },
    }),
    // Katalog narxi (QQS'siz) — mahsulot tanlanganda, mijozning oxirgi narxi bo'lmasa shu tushadi
    db.product.findMany({ where: { isActive: true }, select: { name: true, price: true } }),
    activeBrus(),
  ]);
  const bruNames = brus.map((b) => b.name);
  const groups = new Map(base.products.map((p) => [productNameKey(p.name), p.group]));
  // Zayavka qatorlaridan shu zayavkaga yozilgan TTN miqdori ayiriladi — ro'yxatda va to'ldirishda faqat qoldiq
  const rest = await ttnOrderRest(orders.map((o) => ({ id: o.id, items: o.items.map((i) => ({ productName: i.product.name, qty: Number(i.qtyM3) })) })), opts?.excludeWaybillId);
  const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);
  const catPrice = new Map(catalog.map((p) => [p.name.toLowerCase(), Number(p.price)]));
  const names = new Set(driverNames.map((n) => n.trim().toLowerCase()));
  // Raqam ko'rsatilmaydi: bir mijozning bir kunga, bir manzilga ikki zayavkasi ochilgan vaqti bilan ajraladi
  const nameOf = (o: (typeof orders)[number]) => [isoDate(o.deliveryDate), o.deliveryTime ?? "", o.customer.name, o.site?.name || o.deliveryAddress || ""].join("|");
  const twins = new Map<string, number>();
  for (const o of orders) twins.set(nameOf(o), (twins.get(nameOf(o)) ?? 0) + 1);
  const drivers = employees.filter((e) => names.has(e.position.trim().toLowerCase()))
    .map((e) => ({ id: e.id, name: e.fullName, plate: e.mainOfVehicles[0]?.plate ?? e.vehicle?.plate ?? null }));
  return {
    customers: base.customers, products: base.products.map((p) => ({ ...p, price: catPrice.get(p.name.toLowerCase()) ?? 0 })), sellers: base.sellers,
    vehicles: base.vehicles, loadPlaces: base.loadPlaces, bruNames, destinations: base.destinations, drivers,
    warehouses: base.warehouses,
    pays: PAY_GROUPS.map((g) => ({ key: g.key, label: g.label })),
    orders: orders.flatMap((o) => {
      const left = rest.get(o.id) ?? [];
      const items = o.items.map((i, n) => ({ i, left: left[n] ?? Number(i.qtyM3) })).filter((x) => x.left > 0.0005);
      // To'liq TTN yozilgan zayavka ro'yxatdan chiqadi (tahrirdagi yuk xatining o'z zayavkasi bundan mustasno)
      if (!items.length && o.id !== keep) return [];
      // Bir yuk xatida bitta ortish joyi bor. Turli BRUlar bo'lsa dispetcher tanlaydi.
      const concrete = items.filter(({ i }) => isConcreteLoad(i.product.name, groups.get(productNameKey(i.product.name))));
      const source = concrete[0]?.i.bru?.name;
      const loadPlace = concrete.length
        ? source && bruNames.includes(source) && concrete.every(({ i }) => i.bru?.name === source) ? source : ""
        : items.map(({ i }) => (i.product.unit === "m3" ? i.bru?.name : i.loadBrigade?.name)).find(Boolean) ?? "";
      const byUnit = new Map<string, { left: number; all: number }>();
      o.items.forEach((i, n) => {
        const u = unitShort(i.product.unit); const c = byUnit.get(u) ?? { left: 0, all: 0 };
        c.left += left[n] ?? Number(i.qtyM3); c.all += Number(i.qtyM3); byUnit.set(u, c);
      });
      const restText = [...byUnit].map(([u, c]) => (c.left < c.all - 0.0005 ? `${fmtNum(c.left, 3)} / ${fmtNum(c.all, 3)} ${u}` : `${fmtNum(c.all, 3)} ${u}`)).join(" · ");
      const restShort = [...byUnit].filter(([, c]) => c.left > 0.0005).map(([u, c]) => `${fmtNum(c.left, 3)} ${u}`).join(" · ");
      return [{
        id: o.id, customerName: o.customer.name, orderNo: o.orderNo, date: isoDate(o.deliveryDate), time: o.deliveryTime ?? "",
        ...(twins.get(nameOf(o))! > 1 ? { opened: dateTime(o.createdAt) } : {}), restText, restShort,
        destination: o.site?.name || o.deliveryAddress || "", payGroup: payGroupOf(o),
        loadPlace,
        lines: items.map(({ i, left: q }) => ({ productName: i.product.name, unit: i.product.unit, qty: String(q), price: String(i.nds ? withoutNds(Number(i.price)) : Number(i.price)), note: "" })),
      }];
    }),
  };
}
