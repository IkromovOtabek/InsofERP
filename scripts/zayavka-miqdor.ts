/**
 * Reys ochilgan zayavka qatorining miqdorini o'zgartirish (bir martalik, foydalanuvchi talabi 2026-12-01:
 * Yangiyol 974099959, 01/12/2026, Beton 300 — 130 → 131 m³). Veb tahrir (`orderEdit`) reys/zames bo'lsa yopiq.
 *
 *   npx tsx scripts/zayavka-miqdor.ts --order <id> --qty 131            faqat hisobot (ulanish read-only)
 *   npx tsx scripts/zayavka-miqdor.ts --order <id> --qty 131 --yes      yozish
 *   (zayavkada bir nechta qator bo'lsa: --item <OrderItem id>)
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/zayavka-miqdor.ts …
 *
 *  · Faqat OrderItem.qtyM3 o'zgaradi (zayavka summasi qatorlardan hisoblanadi — `lib/order-total.ts`). Narx, reyslar, bosh to'lov tegilmaydi.
 *  · Yangi miqdor jo'natilgan (bekor bo'lmagan reyslar) hajmidan kam bo'lmaydi. Shartli `updateMany` (eski qiymat bilan), AuditLog'ga yoziladi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const yes = argv.includes("--yes");
const orderId = arg("--order");
const itemId = arg("--item");
const newQty = Number(arg("--qty"));

function fail(msg: string): never { console.error(`\n${msg}\n`); process.exit(1); }

async function main() {
  if (!orderId) fail("--order <id> berilsin");
  if (!(newQty > 0) || newQty > 100_000) fail("--qty musbat son bo'lsin");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;

  try {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: {
        id: true, orderNo: true, status: true, deliveryDate: true, prepayAmount: true, deliveryFee: true,
        customer: { select: { name: true } },
        items: { select: { id: true, qtyM3: true, price: true, product: { select: { name: true } } } },
        trips: { where: { status: { not: "CANCELLED" } }, select: { qtyM3: true } },
      },
    });
    if (!o) fail("Zayavka topilmadi");
    const it = itemId ? o.items.find((i) => i.id === itemId) : o.items.length === 1 ? o.items[0] : undefined;
    if (!it) fail(`Qator aniqlanmadi — --item bering: ${o.items.map((i) => `${i.id} (${i.product.name} ${i.qtyM3})`).join(", ")}`);
    const shipped = o.trips.reduce((a, t) => a + Number(t.qtyM3), 0);
    const oldQty = Number(it.qtyM3);
    const price = Number(it.price);

    console.log(`\nBaza: ${new URL(process.env.DATABASE_URL ?? "x://x").pathname} · ${yes ? "YOZISH" : "faqat hisobot"}`);
    console.log(`${o.orderNo} · ${o.customer?.name ?? "—"} · ${o.deliveryDate.toISOString().slice(0, 10)} · ${o.status}`);
    console.log(`${it.product.name}: ${oldQty} → ${newQty} m³ · narx ${price} · qator summasi ${oldQty * price} → ${newQty * price}`);
    console.log(`Reyslar (bekor emas): ${shipped} m³ · dastavka ${Number(o.deliveryFee)} · bosh to'lov ${o.prepayAmount == null ? "—" : Number(o.prepayAmount)} (o'zgarmaydi)`);
    if (newQty < shipped) fail(`Yangi miqdor reyslardagi ${shipped} m³ dan kam bo'lmasin`);
    if (oldQty === newQty) { console.log("\nO'zgarish yo'q."); return; }
    if (!yes) { console.log("\nYozish uchun: --yes"); return; }

    const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!director) fail("Faol DIRECTOR topilmadi (audit uchun)");

    await db.$transaction(async (tx) => {
      const r = await tx.orderItem.updateMany({ where: { id: it.id, qtyM3: it.qtyM3 }, data: { qtyM3: newQty } });
      if (r.count !== 1) throw new Error("Qator shu orada o'zgargan — qayta ishga tushiring");
      await audit(tx, director.id, "UPDATE", "OrderItem", it.id, { qtyM3: oldQty }, { qtyM3: newQty, orderId: o.id, via: "script:zayavka-miqdor" });
    });
    console.log("\nYozildi.");
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
