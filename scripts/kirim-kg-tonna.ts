/**
 * Uch armatura kirimida miqdor tonna o'rniga kg'da yozilgan (birlik `t`, narx 1 t uchun) — joyida ÷1000 (Otabek, 2026-12-28).
 * Bosh sahifadagi «Bizning qarzimiz», PNL «Sklad sarfi» va tannarxni 736,5 mlrd ga buzgan.
 * O'zgaradi: GoodsReceiptItem.qty va vatAmount, shu kirimning StockMove qatorlari (kirim va «Armatura sexi» avto chiqimi).
 * Sana, narx, ta'minotchi, oluvchi o'zgarmaydi. Storno ishlatilmaydi: u teskari yozuvni bugungi sana bilan yozadi va oylarni buzadi.
 *
 *   ENV_FILE=… npx tsx scripts/kirim-kg-tonna.ts                  reja (ulanish read-only)
 *   ... --yes --expect <qatorlar soni>                            yozish (oldin pg_dump!)
 *
 * Bitta tranzaksiya, sklad qulfi ostida: kutilgandan boshqa holat chiqsa hech narsa yozilmaydi. Takror ishga tushirsa — 0 ta qator.
 */
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as BalanceMod from "@/lib/fin-report/balance";
import type * as PrismaMod from "@/generated/prisma";
import type { Prisma } from "@/generated/prisma";

const ROOT = process.env.INSOF_ROOT || process.cwd();
/** Skript serverda /tmp da turishi mumkin — kod joriy relizdan olinadi, shuning uchun Decimal ham dinamik yuklanadi. */
let Decimal: typeof PrismaMod.Prisma.Decimal;
const VIA = "kirim-kg-tonna";
const PRICE = 8_174_000;
/** Hujjat → material → hozir yozilgan (kg) miqdor. */
const FIX: Record<string, Record<string, number>> = {
  "K-2026-00310": { "ARMATURA F12 A3": 5095, "ARMATURA F14 A3": 8924, "ARMATURA F16 A3": 12672 },
  "K-2026-00406": { "ARMATURA F12 A3": 5524, "ARMATURA F14 A3": 11782, "ARMATURA F16 A3": 9398 },
  "K-2026-00460": { "ARMATURA F12 A3": 17648, "ARMATURA F16 A3": 9484 },
};

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? null; };
const som = (n: number) => (n < 0 ? "−" : "") + Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+$)/g, " ");

type Row = {
  doc: string; material: string; materialId: string; itemId: string;
  qty: Prisma.Decimal; vat: Prisma.Decimal; newQty: Prisma.Decimal; newVat: Prisma.Decimal; diff: number;
  moves: { id: string; qty: Prisma.Decimal; newQty: Prisma.Decimal }[];
};

async function collect(c: Prisma.TransactionClient): Promise<{ rows: Row[]; bad: string[]; done: number }> {
  const rows: Row[] = [], bad: string[] = [];
  let done = 0;
  for (const [doc, lines] of Object.entries(FIX)) {
    const r = await c.goodsReceipt.findUnique({ where: { docNo: doc }, include: { items: { include: { material: { select: { name: true, unit: true } } } } } });
    if (!r) { bad.push(`${doc}: kirim topilmadi`); continue; }
    if (r.cancelledAt) { bad.push(`${doc}: kirim bekor qilingan`); continue; }
    const moves = await c.stockMove.findMany({ where: { refType: "GoodsReceipt", refId: r.id } });
    if (r.items.length !== Object.keys(lines).length) bad.push(`${doc}: ${r.items.length} qator, kutilgan ${Object.keys(lines).length}`);
    for (const [material, kg] of Object.entries(lines)) {
      const label = `${doc} ${material}`;
      const its = r.items.filter((i) => i.material.name === material);
      const it = its[0];
      if (!it || its.length !== 1) { bad.push(`${label}: qator topilmadi`); continue; }
      const mv = moves.filter((m) => m.materialId === it.materialId);
      const shape = (q: Prisma.Decimal) => mv.length === 2 && mv.some((m) => m.type === "RECEIPT" && m.qty.equals(q)) && mv.some((m) => m.type === "ISSUE" && m.qty.equals(q.neg()));
      const t = new Decimal(kg).div(1000);
      if (it.qty.equals(t) && shape(t)) { done++; continue; }
      if (it.material.unit !== "t" || !it.price.equals(PRICE) || !it.qty.equals(kg)) { bad.push(`${label}: bazada boshqa — ${it.qty} ${it.material.unit} × ${it.price}`); continue; }
      if (!shape(it.qty)) { bad.push(`${label}: sklad harakatlari kutilgandek emas (${mv.map((m) => `${m.type} ${m.qty}`).join(", ")})`); continue; }
      const newVat = it.vatAmount.div(1000).toDecimalPlaces(2);
      rows.push({
        doc, material, materialId: it.materialId, itemId: it.id, qty: it.qty, vat: it.vatAmount, newQty: t, newVat,
        diff: it.qty.minus(t).times(it.price).plus(it.vatAmount.minus(newVat)).toNumber(),
        moves: mv.map((m) => ({ id: m.id, qty: m.qty, newQty: m.qty.div(1000) })),
      });
    }
  }
  return { rows, bad, done };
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
  ({ Prisma: { Decimal } } = (await import(join(ROOT, "src/generated/prisma"))) as typeof PrismaMod);
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { supplierPositions } = (await import(join(ROOT, "src/lib/fin-report/balance"))) as typeof BalanceMod;

  const supplierDebt = async () => [...(await supplierPositions(new Date(Date.now() + 86_400_000))).values()].reduce((s, v) => s + Math.max(0, v), 0);
  /** Sklad qoldig'i — kirim va avto chiqim teng kamayadi, o'zgarmasligi shart. */
  const stock = async (c: Prisma.TransactionClient) => {
    const g = await c.stockMove.groupBy({ by: ["warehouseId", "materialId"], where: { materialId: { not: null } }, _sum: { qty: true }, orderBy: [{ warehouseId: "asc" }, { materialId: "asc" }] });
    return JSON.stringify(g.map((x) => [x.warehouseId, x.materialId, String(x._sum.qty)]));
  };

  const plan = await collect(db);
  console.log(`Baza: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)}`);
  console.log(`Tuzatiladigan qatorlar: ${plan.rows.length} ta (avval tuzatilgan: ${plan.done})`);
  for (const r of plan.rows) console.log(`  ${r.doc}  ${r.material}  ${r.qty} t → ${r.newQty} t   QQS bilan summa −${som(r.diff)}`);
  if (plan.bad.length) { console.log("\nMos kelmadi — hech narsa yozilmaydi:"); plan.bad.forEach((b) => console.log(` ! ${b}`)); process.exitCode = 1; await db.$disconnect(); return; }
  const debt = await supplierDebt();
  console.log(`\nJami kamayadi: ${som(plan.rows.reduce((s, r) => s + r.diff, 0))}\nTa'minotchilarga qarz hozir: ${som(debt)}`);
  if (!yes) { console.log(plan.rows.length ? `\nBu reja. Yozish: --yes --expect ${plan.rows.length}` : "\nHammasi bajarilgan."); await db.$disconnect(); return; }
  if (Number(arg("expect")) !== plan.rows.length) throw new Error(`Kutilgan ${arg("expect")}, hozir ${plan.rows.length} ta qator — rejani qayta ko'ring`);
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Direktor foydalanuvchisi topilmadi");

  await db.$transaction(async (tx) => {
    await lockStock(tx);
    const { rows, bad } = await collect(tx);
    if (bad.length || rows.length !== plan.rows.length) throw new Error("Kirimlar shu payt o'zgardi — hech narsa yozilmadi");
    const was = await stock(tx);
    for (const r of rows) {
      const u = await tx.goodsReceiptItem.updateMany({ where: { id: r.itemId, qty: r.qty }, data: { qty: r.newQty, vatAmount: r.newVat } });
      if (u.count !== 1) throw new Error(`Qator shu payt o'zgardi: ${r.doc} ${r.material}`);
      await audit(tx, admin.id, "UPDATE", "GoodsReceiptItem", r.itemId, { docNo: r.doc, qty: r.qty, vatAmount: r.vat }, { qty: r.newQty, vatAmount: r.newVat, reason: "miqdor kg'da yozilgan edi, tonnaga o'tkazildi", via: VIA });
      for (const m of r.moves) {
        const k = await tx.stockMove.updateMany({ where: { id: m.id, qty: m.qty }, data: { qty: m.newQty } });
        if (k.count !== 1) throw new Error(`Sklad harakati shu payt o'zgardi: ${r.doc} ${r.material}`);
        await audit(tx, admin.id, "UPDATE", "StockMove", m.id, { docNo: r.doc, qty: m.qty }, { qty: m.newQty, via: VIA });
      }
    }
    if ((await stock(tx)) !== was) throw new Error("Sklad qoldig'i o'zgardi — bekor qilindi");
  }, { timeout: 60_000, maxWait: 15_000 });
  console.log(`\nYozildi. Ta'minotchilarga qarz endi: ${som(await supplierDebt())}`);
  await db.$disconnect();
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(/INSOF_PERIOD_CLOSED/.test(m) ? `Yozuv yopilgan oyga tegishli — avval oyni ochish kerak. Hech narsa yozilmadi.\n${m.slice(-200)}` : m);
  process.exit(1);
});
