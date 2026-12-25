/**
 * Takror mahsulot kartalarini qo'lda berilgan juftlar bo'yicha birlashtirish (2026-12-25, Otabek tasdiqlagan juftlar):
 * nomi har xil yozilgan («Opora cv 110-3,5» = «Opora Sv 110-3.5»), nom kaliti ularni topa olmaydi.
 *
 *   ENV_FILE=… npx tsx scripts/mahsulot-juft.ts "Qoladigan=Takror" ["Qoladigan=Takror" …]          (sinov, bekor qilinadi)
 *   ENV_FILE=… npx tsx scripts/mahsulot-juft.ts "Qoladigan=Takror" … --yes                         (yozish; oldin pg_dump!)
 *
 * Yadro — `mergeProductInto` (hech narsa o'chmaydi, nusxa arxivga). Unda yo'q uch narsa shu yerda:
 *  · reys mahsuloti (`Trip.productId`);
 *  · TTN / reestr qatoridagi yozma nom — zayavka qoldig'i va reys takrori nom bo'yicha solishtiriladi;
 *  · brigada varag'i: bitta mahsulotga ikki qator ulanib qolmasin (ishlab chiqarishdan son birinchi qatorga tushardi) — takror
 *    qatorda son bo'lmasa olib tashlanadi, bo'lsa nomi va narxi bilan qoladi, faqat mahsulotdan uziladi.
 * Bitta tranzaksiya, sklad qulfi; jami (sotuv, zayavka, sklad, TTN, reys, brigada soni) o'zgarsa hech narsa yozilmaydi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as MergeMod from "@/lib/product-merge";
import type * as NameMod from "@/lib/product-name";
import type * as EnvMod from "./env";
import type { Prisma } from "@/generated/prisma";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "mahsulot-juft";
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const pairs = argv.filter((a) => !a.startsWith("--")).map((a) => a.split("=").map((x) => x.trim()));
class DryRun extends Error {}
type Line = Prisma.JsonObject & { name?: string; productId?: string | null };

async function main() {
  if (!pairs.length || pairs.some((p) => p.length !== 2 || !p[0] || !p[1])) throw new Error('Juft kerak: "Qoladigan=Takror"');
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit, auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { mergeProductInto } = (await import(join(ROOT, "src/lib/product-merge"))) as typeof MergeMod;
  const { productNameKey } = (await import(join(ROOT, "src/lib/product-name"))) as typeof NameMod;
  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi — audit kimga yozilishini bilmaymiz");
  const userId = director.id;
  const log: string[] = [];

  try {
    await db.$transaction(async (tx) => {
      await lockStock(tx);
      const totals = async () => JSON.stringify(await tx.$queryRaw`SELECT
        (SELECT concat_ws(' / ', count(*), sum(qty), sum(qty * price), sum(delivery), sum(vat)) FROM "RealizationEntry" WHERE "cancelledAt" IS NULL) AS reestr,
        (SELECT concat_ws(' / ', count(*), sum("qtyM3"), sum("qtyM3" * price)) FROM "OrderItem") AS zayavka,
        (SELECT concat_ws(' / ', count(*), sum(qty)) FROM "StockMove") AS sklad,
        (SELECT concat_ws(' / ', count(*), sum(qty), sum(qty * price)) FROM "WaybillLine") AS ttn,
        (SELECT concat_ws(' / ', count(*), sum("qtyM3")) FROM "Trip") AS reys,
        (SELECT concat_ws(' / ', count(*), sum(qty)) FROM "BrigadeOutput") AS brigada`);
      const before = await totals();
      const one = async (name: string) => {
        const hit = await tx.product.findMany({ where: { name, isActive: true }, select: { id: true, name: true, unit: true } });
        if (hit.length !== 1) throw new Error(`«${name}»: faol karta ${hit.length} ta — aynan bitta bo'lishi kerak`);
        return hit[0]!;
      };
      for (const [keepName, dropName] of pairs) {
        const keep = await one(keepName!), drop = await one(dropName!);
        const key = productNameKey(drop.name), hit = (n: string | null) => !!n && productNameKey(n) === key;

        // Brigada varag'i — yadrodan oldin: u takror qatorni ham asosiyga ulab qo'yardi
        let removed = 0, unlinked = 0;
        for (const bm of await tx.brigadeMonth.findMany({ select: { id: true, brigadeId: true, month: true, lines: true } })) {
          const lines = Array.isArray(bm.lines) ? (bm.lines as Line[]) : [];
          if (!lines.some((l) => l?.productId === drop.id) || !lines.some((l) => l?.productId === keep.id)) continue;
          const from = new Date(`${bm.month}-01T00:00:00Z`), to = new Date(from);
          to.setUTCMonth(to.getUTCMonth() + 1);
          const next: Line[] = [];
          for (const l of lines) {
            if (l?.productId !== drop.id) { next.push(l); continue; }
            if (await tx.brigadeOutput.count({ where: { brigadeId: bm.brigadeId, line: l.name ?? "", date: { gte: from, lt: to } } })) { next.push({ ...l, productId: null }); unlinked++; }
            else removed++;
          }
          await tx.brigadeMonth.update({ where: { id: bm.id }, data: { lines: next } });
          await audit(tx, userId, "UPDATE", "BrigadeMonth", bm.id, { lines: lines.filter((l) => l?.productId === drop.id) }, { lines: next.filter((l) => !lines.includes(l)), via: VIA });
        }

        const data = { productName: keep.name }, sel = { id: true, productName: true } as const;
        const w = (await tx.waybillLine.findMany({ where: { unit: drop.unit }, select: sel })).filter((x) => hit(x.productName));
        const e = (await tx.realizationEntry.findMany({ where: { OR: [{ productId: drop.id }, { productId: null, unit: drop.unit }] }, select: { ...sel, productId: true } })).filter((x) => hit(x.productName));
        const rl = (await tx.realizationLine.findMany({ where: { productName: { not: null } }, select: { key: true, productName: true } })).filter((x) => hit(x.productName));
        await tx.waybillLine.updateMany({ where: { id: { in: w.map((x) => x.id) } }, data });
        await tx.realizationEntry.updateMany({ where: { id: { in: e.map((x) => x.id) } }, data: { ...data, productId: keep.id } });
        await tx.realizationLine.updateMany({ where: { key: { in: rl.map((x) => x.key) } }, data });
        for (const [entity, rows] of [["WaybillLine", w], ["RealizationEntry", e]] as const)
          if (rows.length) await auditMany(tx, userId, "UPDATE", entity, rows.map((x) => ({ id: x.id, before: { productName: x.productName, ...("productId" in x ? { productId: x.productId } : {}) }, after: { ...data, ...("productId" in x ? { productId: keep.id } : {}), via: VIA } })));
        const trips = (await tx.trip.updateMany({ where: { productId: drop.id }, data: { productId: keep.id } })).count;

        const r = await mergeProductInto(tx, { keepId: keep.id, dropId: drop.id, userId, via: VIA });
        const stock = await tx.stockMove.aggregate({ where: { productId: keep.id }, _sum: { qty: true } });
        log.push(`  «${drop.name}» → «${keep.name}»: reestr ${e.length}, TTN qatori ${w.length}, reys ${trips}, ${Object.entries(r.moved).map(([k, n]) => `${k} ${n}`).join(", ")}; brigada varag'i: bo'sh qator olindi ${removed}, uzildi ${unlinked}; qoldiq endi ${Number(stock._sum.qty ?? 0)}`);
      }
      const after = await totals();
      if (after !== before) throw new Error(`Jami o'zgarib qoldi — hech narsa yozilmadi\n  oldin: ${before}\n  keyin: ${after}`);
      log.push(`  Jami oldin = keyin: ${after}`);
      if (!yes) throw new DryRun();
    }, { timeout: 180_000, maxWait: 30_000 });
  } catch (e) { if (!(e instanceof DryRun)) throw e; }
  console.log(`\nBirlashtirish — ${yes ? "YOZILDI" : "sinov, bekor qilindi"}\n${log.join("\n")}\n`);
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
