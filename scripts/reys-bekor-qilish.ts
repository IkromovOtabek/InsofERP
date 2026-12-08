/**
 * Yetkazilmagan reysni bekor qilish (bir martalik, foydalanuvchi talabi 2026-11-28: Realizatsiyadagi reys qatorlarini olib tashlash).
 *
 *   npx tsx scripts/reys-bekor-qilish.ts --trip <id> --trip <id> …          faqat hisobot (ulanish read-only)
 *   npx tsx scripts/reys-bekor-qilish.ts --trip <id> … --yes                  bekor qilish (oldin pg_dump!)
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/reys-bekor-qilish.ts …
 *
 *  · PLANNED — reys sahifasidagi «Bekor qilish» bilan bir xil: `tripCancelled` → ECO'ga CANCELLED → `purgeCancelledTrip` (bazadan o'chadi).
 *  · LOADED / ON_ROAD (yetkazilmagan) — ilovada bekor qilib bo'lmaydi. Bitta tranzaksiyada, sklad qulfi ostida: yuklash chiqimi
 *    (SHIPMENT, refType "Trip") teskari yoziladi (`reverseMoves`), yuklashdagi avto zames storno (`cancelBatchTx`), shu TTN'li
 *    reestr qatorlari qayta sinxronlanadi, holat shartli `updateMany` bilan CANCELLED. Sklad tarixi qolgani uchun reys bazadan
 *    o'chmaydi (`purgeTripTx` sklad harakatli reysni o'chirmaydi) — CANCELLED bo'lib qoladi, realizatsiya va ro'yxatlarda ko'rinmaydi.
 *  · DELIVERED / CANCELLED — tegilmaydi. Zayavka holati o'zgarmaydi. Hammasi AuditLog'ga yoziladi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as TripsMod from "@/lib/trips";
import type * as PurgeMod from "@/lib/purge-cancelled";
import type * as StornoMod from "@/lib/storno";
import type * as LockMod from "@/lib/stock-lock";
import type * as RsMod from "@/lib/realization-stock";
import type * as LfMod from "@/lib/logistics-finance";
import type * as AuditMod from "@/lib/audit";
import type * as EcoClientMod from "@/lib/eco/client";
import type * as EcoSyncMod from "@/lib/eco/sync";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const ids = argv.flatMap((a, i) => (a === "--trip" ? [argv[i + 1] ?? ""] : a.startsWith("--trip=") ? [a.slice(7)] : [])).filter(Boolean);
const REASON = "Foydalanuvchi talabi: Realizatsiyadan olib tashlash (skript)";
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function fail(msg: string): never { console.error(`\n${msg}\n`); process.exit(1); }

async function main() {
  if (!ids.length) fail("--trip <id> kamida bitta berilsin");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { tripCancelled } = (await import(join(ROOT, "src/lib/trips"))) as typeof TripsMod;
  const { purgeCancelledTrip } = (await import(join(ROOT, "src/lib/purge-cancelled"))) as typeof PurgeMod;
  const { reverseMoves, cancelBatchTx } = (await import(join(ROOT, "src/lib/storno"))) as typeof StornoMod;
  const { lockStock, STOCK_EPS } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { resyncRealizationByTtn } = (await import(join(ROOT, "src/lib/realization-stock"))) as typeof RsMod;
  const { syncOrderDelivery } = (await import(join(ROOT, "src/lib/logistics-finance"))) as typeof LfMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { ecoEnabled } = (await import(join(ROOT, "src/lib/eco/client"))) as typeof EcoClientMod;
  const { pushTripStatus } = (await import(join(ROOT, "src/lib/eco/sync"))) as typeof EcoSyncMod;

  try {
    const trips = await db.trip.findMany({
      where: { id: { in: ids } },
      select: { id: true, deliveryNoteNo: true, ttn: true, status: true, qtyM3: true, loadedAt: true, orderId: true, order: { select: { orderNo: true, customer: { select: { name: true } } } } },
    });
    for (const id of ids) if (!trips.some((t) => t.id === id)) console.log(`${id} — TOPILMADI`);
    console.log(`\nBaza: ${new URL(process.env.DATABASE_URL ?? "x://x").pathname} · ${yes ? "BEKOR QILISH" : "faqat hisobot"}\n`);
    for (const t of trips) {
      const plan = t.status === "PLANNED" ? "bekor + bazadan o'chadi" : t.status === "LOADED" || t.status === "ON_ROAD" ? "beton chiqimi storno + CANCELLED" : "TEGILMAYDI";
      console.log(`${t.deliveryNoteNo} (TTN ${t.ttn ?? "—"}) · ${t.order.orderNo} · ${t.order.customer?.name ?? "—"} · ${t.qtyM3} m³ · ${t.status} → ${plan}`);
    }
    if (!yes) { console.log("\nBekor qilish uchun: --yes"); return; }

    const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!director) fail("Faol DIRECTOR topilmadi (audit uchun)");
    const userId = director.id;

    for (const t of trips) {
      if (t.status === "PLANNED") {
        const r = await tripCancelled(t.id, userId, REASON);
        if (!r.changed) { console.log(`${t.deliveryNoteNo}: XATO ${r.error ?? ""}`); continue; }
        if (ecoEnabled()) await pushTripStatus(t.id, "CANCELLED").catch(() => undefined);
        const purged = await purgeCancelledTrip(t.id, userId);
        console.log(`${t.deliveryNoteNo}: bekor qilindi${purged ? ", bazadan o'chirildi" : " (o'chmadi — CANCELLED qoldi)"}`);
        continue;
      }
      if (t.status !== "LOADED" && t.status !== "ON_ROAD") { console.log(`${t.deliveryNoteNo}: ${t.status} — o'tkazildi`); continue; }

      const label = `Reys bekor qilindi (${t.deliveryNoteNo}): ${REASON}`;
      const done = await db.$transaction(async (tx) => {
        await lockStock(tx);
        const c = await tx.trip.updateMany({ where: { id: t.id, status: t.status }, data: { status: "CANCELLED" } });
        if (c.count !== 1) return null;
        const moves = await tx.stockMove.findMany({ where: { refType: "Trip", refId: t.id }, orderBy: { createdAt: "asc" } });
        const net = new Map<string, (typeof moves)[number] & { left: number }>();
        for (const m of moves) {
          const k = [m.type, m.warehouseId, m.materialId, m.productId, m.ownerBrigadeId, m.brigadeId, m.unitCost?.toString()].join("|");
          const cur = net.get(k);
          if (cur) cur.left += Number(m.qty); else net.set(k, { ...m, left: Number(m.qty) });
        }
        const open = [...net.values()].filter((m) => Math.abs(m.left) >= STOCK_EPS).map((m) => ({ ...m, qty: r3(m.left) }));
        if (open.some((m) => m.type !== "SHIPMENT" || m.qty > 0)) throw new Error(`${t.deliveryNoteNo}: yuklashdan boshqa sklad harakati bor — qo'lda hal qilinsin`);
        await reverseMoves(tx, open, "Trip", t.id, label, userId);
        const batches = await tx.productionBatch.findMany({ where: { orderId: t.orderId, note: `Avtomatik: reys ${t.deliveryNoteNo} yuklandi`, cancelledAt: null }, select: { id: true, batchNo: true } });
        for (const b of batches) await cancelBatchTx(tx, b.id, label, userId);
        if (t.loadedAt) await resyncRealizationByTtn(tx, [t.ttn, t.deliveryNoteNo], t.loadedAt, userId);
        await audit(tx, userId, "STATUS_CHANGE", "Trip", t.id, { status: t.status }, { status: "CANCELLED", note: label, reversedMoves: open.length, batches: batches.map((b) => b.batchNo) });
        return { moves: open.length, batches: batches.map((b) => b.batchNo) };
      }, { timeout: 60_000 });
      if (!done) { console.log(`${t.deliveryNoteNo}: holati shu payt o'zgardi — o'tkazildi`); continue; }
      await syncOrderDelivery(t.orderId, userId);
      if (ecoEnabled()) await pushTripStatus(t.id, "CANCELLED").catch(() => undefined);
      console.log(`${t.deliveryNoteNo}: bekor qilindi, ${done.moves} ta sklad harakati storno${done.batches.length ? `, zames ${done.batches.join(", ")} storno` : ""}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
