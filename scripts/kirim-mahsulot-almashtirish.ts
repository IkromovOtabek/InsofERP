/**
 * K-2026-00460 (15.12.2026, Bao Xin Metall, TTN 8079): 17,648 t qatorning mahsuloti ARMATURA F12 A3 emas, ARMATURA F14 A3 (Otabek, 2026-12-28).
 * O'zgaradi: GoodsReceiptItem.materialId va shu qatorning ikki StockMove'i (kirim va «Armatura sexi» avto chiqimi).
 * Miqdor, narx, QQS, sana, ta'minotchi o'zgarmaydi. Storno ishlatilmaydi: u teskari yozuvni bugungi sana bilan yozadi.
 *
 *   ENV_FILE=… npx tsx scripts/kirim-mahsulot-almashtirish.ts          reja (ulanish read-only)
 *   ... --yes                                                          yozish (oldin pg_dump!)
 *
 * Bitta tranzaksiya, sklad qulfi ostida: kutilgandan boshqa holat chiqsa hech narsa yozilmaydi. Takror ishga tushirsa — «bajarilgan».
 */
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type { Prisma } from "@/generated/prisma";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "kirim-mahsulot-almashtirish";
const DOC = "K-2026-00460", FROM = "ARMATURA F12 A3", TO = "ARMATURA F14 A3", QTY = 17.648;

async function collect(c: Prisma.TransactionClient) {
  const mats = await c.material.findMany({ where: { name: { in: [FROM, TO] } }, select: { id: true, name: true, unit: true } });
  const from = mats.filter((m) => m.name === FROM), to = mats.filter((m) => m.name === TO);
  if (from.length !== 1 || to.length !== 1) throw new Error(`Mahsulot kartasi bitta emas: ${FROM} — ${from.length}, ${TO} — ${to.length}`);
  const [a, b] = [from[0]!, to[0]!];
  if (a.unit !== b.unit) throw new Error(`Birligi har xil: ${a.unit} va ${b.unit}`);
  const r = await c.goodsReceipt.findUnique({ where: { docNo: DOC }, include: { items: true, supply: { select: { id: true } }, shipmentItems: { select: { id: true } } } });
  if (!r) throw new Error(`${DOC}: kirim topilmadi`);
  if (r.cancelledAt) throw new Error(`${DOC}: kirim bekor qilingan`);
  if (r.supply || r.shipmentItems.length) throw new Error(`${DOC}: ta'minot zayavkasiga bog'langan — qo'lda ko'rish kerak`);
  const its = r.items.filter((i) => i.qty.equals(QTY));
  const it = its[0];
  if (!it || its.length !== 1) throw new Error(`${DOC}: ${QTY} t qator topilmadi (avval kg → tonna tuzatishi o'tgan bo'lishi kerak)`);
  const moves = (await c.stockMove.findMany({ where: { refType: "GoodsReceipt", refId: r.id } })).filter((m) => m.qty.abs().equals(QTY));
  const ok = moves.length === 2 && moves.some((m) => m.type === "RECEIPT" && m.qty.gt(0)) && moves.some((m) => m.type === "ISSUE" && m.qty.lt(0)) && moves.every((m) => m.materialId === it.materialId);
  if (!ok) throw new Error(`${DOC}: sklad harakatlari kutilgandek emas (${moves.map((m) => `${m.type} ${m.qty}`).join(", ")})`);
  if (it.materialId === b.id) return { done: true as const, a, b, it, moves };
  if (it.materialId !== a.id) throw new Error(`${DOC}: ${QTY} t qator mahsuloti ${FROM} emas`);
  return { done: false as const, a, b, it, moves };
}

async function main() {
  const yes = process.argv.includes("--yes");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes) {
    const u = new URL(process.env.DATABASE_URL!);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;

  /** Ikkala mahsulotning sklad qoldig'i — kirim va avto chiqim birga ko'chadi, o'zgarmasligi shart. */
  const stock = async (c: Prisma.TransactionClient, ids: string[]) =>
    Promise.all(ids.map(async (id) => String((await c.stockMove.aggregate({ where: { materialId: id }, _sum: { qty: true } }))._sum.qty ?? 0)));

  const p = await collect(db);
  console.log(`Baza: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)}`);
  if (p.done) { console.log(`${DOC}: ${QTY} t allaqachon ${TO}. Hech narsa yozilmaydi.`); await db.$disconnect(); return; }
  console.log(`${DOC}: ${p.it.qty} ${p.a.unit} × ${p.it.price}  ${FROM} → ${TO}  (kirim qatori 1 ta, sklad harakati ${p.moves.length} ta)`);
  console.log(`Sklad qoldig'i: ${FROM} / ${TO} = ${(await stock(db, [p.a.id, p.b.id])).join(" / ")}`);
  if (!yes) { console.log("\nBu reja. Yozish: --yes"); await db.$disconnect(); return; }
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Direktor foydalanuvchisi topilmadi");

  await db.$transaction(async (tx) => {
    await lockStock(tx);
    const { done, a, b, it, moves } = await collect(tx);
    if (done) throw new Error("Qator shu payt o'zgardi — hech narsa yozilmadi");
    const was = await stock(tx, [a.id, b.id]);
    const u = await tx.goodsReceiptItem.updateMany({ where: { id: it.id, materialId: a.id }, data: { materialId: b.id } });
    const k = await tx.stockMove.updateMany({ where: { id: { in: moves.map((m) => m.id) }, materialId: a.id }, data: { materialId: b.id } });
    if (u.count !== 1 || k.count !== 2) throw new Error("Qator shu payt o'zgardi — hech narsa yozilmadi");
    await audit(tx, admin.id, "UPDATE", "GoodsReceiptItem", it.id, { docNo: DOC, materialId: a.id, material: FROM }, { materialId: b.id, material: TO, reason: "kirimda mahsulot noto'g'ri tanlangan", via: VIA });
    for (const m of moves) await audit(tx, admin.id, "UPDATE", "StockMove", m.id, { docNo: DOC, materialId: a.id, material: FROM }, { materialId: b.id, material: TO, via: VIA });
    if ((await stock(tx, [a.id, b.id])).join() !== was.join()) throw new Error("Sklad qoldig'i o'zgardi — bekor qilindi");
  }, { timeout: 60_000, maxWait: 15_000 });
  console.log(`\nYozildi: ${DOC} — ${QTY} t endi ${TO}.`);
  await db.$disconnect();
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(/INSOF_PERIOD_CLOSED/.test(m) ? `Yozuv yopilgan oyga tegishli — avval oyni ochish kerak. Hech narsa yozilmadi.\n${m.slice(-200)}` : m);
  process.exit(1);
});
