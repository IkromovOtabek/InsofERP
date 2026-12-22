/**
 * QA (C) — zames yoki rejadagi reysi bor, hech narsa berilmagan zayavkani bekor qilish (`orders.cancel_started`).
 * TTN → «Qoldiqni bekor qilib yopish» (`closeRest`) yo'li. Server kerak emas, faqat insof_test… bazasi.
 *   npx tsx scripts/qa/c-order-cancel-started.ts
 */
import { check, done, section } from "./c-lib";
import { db } from "@/lib/db";
import { closeRest } from "@/lib/order-rest";
import { cancelOrderWithReason } from "@/lib/order-docs";
import { catalogProblems } from "@/lib/perm-buttons";

const T = Date.now().toString(36);
let seq = 0;

async function main() {
  const mk = (role: "DIRECTOR" | "LOGISTICS" | "SALES", perms?: object) =>
    db.user.create({ data: { login: `oc.${T}.${++seq}`, fullName: `OC ${role}`, role, passwordHash: "x", ...(perms ? { perms } : {}) } });
  const dir = await mk("DIRECTOR"), sales = await mk("SALES"), logi = await mk("LOGISTICS");
  const granted = await mk("LOGISTICS", { orders: ["rest_cancel", "cancel_started"] });
  const customer = await db.customer.create({ data: { name: `OC mijoz ${T}` } });
  const recipe = await db.recipe.findFirstOrThrow({ select: { id: true, productId: true } });
  const vehicle = await db.vehicle.findFirstOrThrow({ select: { id: true } });
  const driver = await db.employee.findFirstOrThrow({ select: { id: true } });
  const wh = await db.warehouse.findFirstOrThrow({ select: { id: true } });

  const order = async (trips: ("PLANNED" | "LOADED")[], zames = true) => {
    const n = ++seq;
    const o = await db.order.create({ data: {
      orderNo: `OC-${T}-${n}`, customerId: customer.id, createdById: sales.id, status: "IN_PRODUCTION", deliveryDate: new Date(Date.now() - 5 * 86_400_000), deliveryAddress: "QA",
      items: { create: [{ productId: recipe.productId, qtyM3: 10, price: 100 }] },
      trips: { create: trips.map((status, i) => ({ deliveryNoteNo: `OCN-${T}-${n}-${i}`, vehicleId: vehicle.id, driverId: driver.id, qtyM3: 5, status })) },
    } });
    if (!zames) return { id: o.id, batchId: null };
    const b = await db.productionBatch.create({ data: { batchNo: `OCB-${T}-${n}`, orderId: o.id, productId: recipe.productId, recipeId: recipe.id, qtyM3: 10, createdById: sales.id } });
    await db.stockMove.create({ data: { type: "PRODUCTION_OUTPUT", warehouseId: wh.id, productId: recipe.productId, qty: 10, refType: "ProductionBatch", refId: b.id, createdById: sales.id } });
    return { id: o.id, batchId: b.id };
  };
  const alive = async (id: string) => !!(await db.order.findUnique({ where: { id }, select: { id: true } }));
  const err = (r: object) => ("error" in r ? String(r.error) : "");

  section("Ruxsat");
  check("ruxsatlar daraxti to'liq", catalogProblems().length === 0, catalogProblems());
  const a = await order(["PLANNED"]);
  let r = await closeRest(a.id, "Mijoz olmadi", logi.id);
  check("logistika ruxsatsiz — rad", !!err(r) && (await alive(a.id)), r);
  const s = await cancelOrderWithReason(a.id, "Mijoz olmadi", sales.id, { started: true });
  check("sotuv: xabar qaysi ruxsat kerakligini aytadi", /ruxsati kerak/.test(err(s)) && (await alive(a.id)), s);
  const bulk = await cancelOrderWithReason(a.id, "Mijoz olmadi", dir.id);
  check("«started» siz (ommaviy yopish, mobil) — eskicha rad", /Zames yoki reys bor/.test(err(bulk)) && (await alive(a.id)), bulk);

  section("Bekor qilish");
  r = await closeRest(a.id, "Mijoz olmadi", granted.id);
  check("ruxsat berilgan logist bekor qildi", "ok" in r && r.gone === true && !(await alive(a.id)), r);
  check("rejadagi reys o'chdi", (await db.trip.count({ where: { orderId: a.id } })) === 0);
  const b = await db.productionBatch.findUnique({ where: { id: a.batchId! } });
  check("zames jurnalda qoldi, zayavkadan uzildi", !!b && b.orderId === null && b.cancelledAt === null, b);
  const out = await db.stockMove.aggregate({ where: { refId: a.batchId! }, _sum: { qty: true } });
  check("beton skladda qoldi", Number(out._sum.qty) === 10);
  const c = await order([]);
  r = await closeRest(c.id, "Ob-havo", dir.id);
  check("direktor: faqat zamesi bor zayavka", "ok" in r && !(await alive(c.id)), r);

  section("Rad etiladigan holatlar");
  const d = await order(["PLANNED", "LOADED"]);
  r = await closeRest(d.id, "Mijoz olmadi", dir.id);
  check("yuklangan reys — rad, rejadagisi ham joyida", /Yuklandi/.test(err(r)) && (await db.trip.count({ where: { orderId: d.id, status: { not: "CANCELLED" } } })) === 2, r);
  const e = await order(["PLANNED"]);
  await db.periodClose.deleteMany({ where: { section: "ishlab", month: "2020-01" } });
  await db.productionBatch.update({ where: { id: e.batchId! }, data: { date: new Date("2020-01-15T12:00:00Z") } });
  const pc = await db.periodClose.create({ data: { section: "ishlab", month: "2020-01", closedById: dir.id } });
  r = await closeRest(e.id, "Mijoz olmadi", dir.id);
  await db.periodClose.delete({ where: { id: pc.id } });
  check("zames yopilgan oyda — tushunarli rad, reys tiklangan", !!err(r) && (await db.trip.count({ where: { orderId: e.id, status: "PLANNED" } })) === 1, r);
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
