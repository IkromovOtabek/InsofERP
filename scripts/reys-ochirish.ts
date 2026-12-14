/**
 * Xato ochilgan reyslarni bazadan butunlay o'chirish (bir martalik, foydalanuvchi talabi) — yetkazilgan bo'lsa ham.
 * Interfeysdagi «O'chirish» faqat rejadagi reysni o'chiradi; bu skript yuklangan/yetkazilganini ham olib tashlaydi:
 *  · skladdagi chiqim (StockMove refType "Trip") o'chadi — qoldiq reysdan oldingi holatiga qaytadi;
 *  · dastavka va naqd reys haqi kassa yozuvlari (LogisticsTx) bekor qilinadi (pul yozuvi o'chirilmaydi);
 *  · Realizatsiya reestridagi reys qatorlari tahrirlari (RealizationLine/RealizationNote) o'chadi;
 *  · reys `purgeTripTx` bilan o'chadi (yoqilg'i/xarajat bog'lanishi uziladi, AuditLog'da DELETE nusxasi qoladi);
 *  · zayavka endi to'liq yetkazilmagan bo'lsa — «Yetkazildi»dan qayta ochiladi (ishlab chiqarishda / tasdiqlangan).
 *
 *   npx tsx scripts/reys-ochirish.ts --trip N-2026-00055 --trip N-2026-00056      faqat hisobot
 *   npx tsx scripts/reys-ochirish.ts --trip ... --yes --expect 2                     o'chirish
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/reys-ochirish.ts …
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as PurgeMod from "@/lib/purge-cancelled";
import type * as TripsMod from "@/lib/trips";
import type * as LogiMod from "@/lib/logistics-finance";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const nos = argv.flatMap((a, i) => (a === "--trip" ? [argv[i + 1] ?? ""] : a.startsWith("--trip=") ? [a.slice(7)] : []));
const ei = argv.indexOf("--expect");
const expect = ei >= 0 ? Number(argv[ei + 1]) : null;

function fail(msg: string): never { console.error(`\n${msg}\n`); process.exit(1); }

async function main() {
  if (!nos.length) fail("--trip <nakladnoy raqami, masalan N-2026-00055> kamida bitta berilsin");
  if (yes && expect !== nos.length) fail(`--yes bilan --expect ${nos.length} berilsin (o'chiriladigan reyslar soni)`);

  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { purgeTripTx } = (await import(join(ROOT, "src/lib/purge-cancelled"))) as typeof PurgeMod;
  const { tripCoveredQty } = (await import(join(ROOT, "src/lib/trips"))) as typeof TripsMod;
  const { DELIVERY_REF, syncOrderDeliveryTx } = (await import(join(ROOT, "src/lib/logistics-finance"))) as typeof LogiMod;

  const trips = await db.trip.findMany({
    where: { deliveryNoteNo: { in: nos } },
    select: {
      id: true, deliveryNoteNo: true, ttn: true, status: true, qtyM3: true, createdAt: true, orderId: true, payLogiTxId: true, ecoDeliveryId: true,
      vehicle: { select: { plate: true } }, order: { select: { orderNo: true, status: true, customer: { select: { name: true } } } },
    },
  });
  const missing = nos.filter((n) => !trips.some((t) => t.deliveryNoteNo === n));
  if (missing.length) fail(`Topilmadi: ${missing.join(", ")}`);

  console.log(`\nBaza: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)} — ${trips.length} reys${yes ? " (O'CHIRISH)" : " (faqat hisobot)"}\n`);
  for (const t of trips) {
    const moves = await db.stockMove.findMany({ where: { refType: "Trip", refId: t.id }, select: { type: true, qty: true } });
    const logi = await db.logisticsTx.findMany({ where: { OR: [{ refType: DELIVERY_REF, refId: t.id }, ...(t.payLogiTxId ? [{ id: t.payLogiTxId }] : [])], cancelledAt: null }, select: { amount: true, category: true } });
    const lines = await db.realizationLine.count({ where: { key: { startsWith: `${t.id}-` } } });
    const note = await db.realizationNote.count({ where: { key: t.id } });
    console.log(`${t.deliveryNoteNo}  ${t.status}  ${t.qtyM3} · ${t.vehicle.plate} · ${t.order.orderNo} ${t.order.customer.name} (${t.order.status})`
      + `\n   sklad: ${moves.map((m) => `${m.type} ${m.qty}`).join(", ") || "—"}; kassa: ${logi.map((l) => `${l.category} ${l.amount}`).join(", ") || "—"}; reestr tahrirlari: ${lines + note}${t.ecoDeliveryId ? "; ECO'da bor!" : ""}`);
  }
  if (!yes) { console.log(`\nO'chirish uchun: --yes --expect ${trips.length}\n`); return; }

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) fail("Faol direktor topilmadi (audit uchun)");
  const userId = director.id;
  const now = new Date();

  await db.$transaction(async (tx) => {
    await lockStock(tx);
    for (const t of trips) {
      await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${t.orderId} FOR UPDATE`;
      const moves = await tx.stockMove.findMany({ where: { refType: "Trip", refId: t.id } });
      if (moves.length) {
        await tx.stockMove.deleteMany({ where: { id: { in: moves.map((m) => m.id) } } });
        await audit(tx, userId, "DELETE", "StockMove", t.id, { trip: t.deliveryNoteNo, moves }, undefined);
      }
      await tx.logisticsTx.updateMany({
        where: { OR: [{ refType: DELIVERY_REF, refId: t.id }, ...(t.payLogiTxId ? [{ id: t.payLogiTxId }] : [])], cancelledAt: null },
        data: { cancelledAt: now, cancelledById: userId, cancelReason: `Reys ${t.deliveryNoteNo} xato ochilgan — o'chirildi` },
      });
      await tx.trip.update({ where: { id: t.id }, data: { payLogiTxId: null } });
      await tx.realizationLine.deleteMany({ where: { key: { startsWith: `${t.id}-` } } });
      await tx.realizationNote.deleteMany({ where: { key: t.id } });
      await tx.trip.update({ where: { id: t.id }, data: { status: "CANCELLED" } });
      if (!(await purgeTripTx(tx, t.id, userId))) throw new Error(`${t.deliveryNoteNo} o'chmadi`);

      // Zayavka: endi to'liq yetkazilmagan bo'lsa — qayta ochiladi (trips.ts `tripClosed` dagi kabi)
      const o = await tx.order.findUniqueOrThrow({ where: { id: t.orderId }, select: { status: true, items: { select: { qtyM3: true } }, trips: { select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true } } } });
      const total = o.items.reduce((s, i) => s + Number(i.qtyM3), 0);
      const covered = o.trips.reduce((s, x) => s + tripCoveredQty(x), 0);
      if (covered < total - 0.001 && (o.status === "DELIVERED" || o.status === "CLOSED")) {
        const tasks = await tx.brigadeTask.count({ where: { orderItem: { orderId: t.orderId }, status: { not: "CANCELLED" } } });
        const back = tasks > 0 ? "IN_PRODUCTION" : "CONFIRMED";
        await tx.order.update({ where: { id: t.orderId }, data: { status: back } });
        await audit(tx, userId, "STATUS_CHANGE", "Order", t.orderId, { status: o.status }, { status: back, reason: `Reys ${t.deliveryNoteNo} o'chirildi` });
      }
      await syncOrderDeliveryTx(tx, t.orderId, userId);
      console.log(`✓ ${t.deliveryNoteNo} o'chirildi`);
    }
  }, { timeout: 60_000 });
  console.log("\nTayyor.\n");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
