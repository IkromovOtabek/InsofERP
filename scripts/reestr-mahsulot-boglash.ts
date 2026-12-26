/**
 * Reestrning mahsulot kartasiga bog'lanmagan qatorlarini (`RealizationEntry.productId` bo'sh) katalogga bog'lash (2026-12-26).
 *
 *   ENV_FILE=… npx tsx scripts/reestr-mahsulot-boglash.ts                      (sinov: READ ONLY tranzaksiya)
 *   ENV_FILE=… npx tsx scripts/reestr-mahsulot-boglash.ts --yes --expect <son>  (yozish; oldin pg_dump!)
 *
 * Moslik — importdagidek nom kaliti, boshqa nomlari va «+ A 400»; faqat FAOL, o'lchovi bir xil va yagona karta.
 * Faqat `productId` yoziladi: nom, miqdor, summa, sana va SKLAD tegilmaydi.
 * O'tkazib yuboriladi va ro'yxati chiqadi:
 *  · bekor qilingan qatorlar;
 *  · sklad hisobi boshlangan sanadan (`realizationStockFrom`) keyingilari — ularga sklad chiqimi ham kerakmi, odam hal qiladi
 *    (bog'langan qator keyin tahrirlansa `syncRealizationSale` skladdan chiqim yozadi);
 *  · nomi topilmagan yoki bir nechta kartaga mos kelganlar.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as NameMod from "@/lib/product-name";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "reestr-mahsulot-boglash";
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const expect = argv.includes("--expect") ? Number(argv[argv.indexOf("--expect") + 1]) : null;

async function main() {
  if (yes && !Number.isInteger(expect)) throw new Error("--yes bilan sinovdagi son kerak: --expect <son>");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { productNameKey } = (await import(join(ROOT, "src/lib/product-name"))) as typeof NameMod;

  await db.$transaction(async (tx) => {
    if (!yes) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [rows, products, settings] = await Promise.all([
      tx.realizationEntry.findMany({ where: { productId: null }, orderBy: [{ productName: "asc" }, { date: "asc" }], select: { id: true, date: true, productName: true, unit: true, qty: true, price: true, customerName: true, ttn: true, cancelledAt: true } }),
      tx.product.findMany({ where: { isActive: true }, select: { id: true, name: true, unit: true, aliases: true } }),
      tx.companySettings.findUnique({ where: { id: "main" }, select: { realizationStockFrom: true, realizationAutoConsume: true } }),
    ]);
    const from = settings?.realizationStockFrom ?? null;
    const byKey = new Map<string, Set<string>>();
    for (const p of products) for (const n of [p.name, ...p.aliases]) {
      const k = productNameKey(n);
      if (k) byKey.set(k, (byKey.get(k) ?? new Set()).add(p.id));
    }
    const prod = new Map(products.map((p) => [p.id, p]));
    const find = (name: string, unit: string) => {
      const ids = byKey.get(productNameKey(name)) ?? byKey.get(productNameKey(`${name} A 400`));
      const hit = [...(ids ?? [])].map((id) => prod.get(id)!).filter((p) => p.unit === unit);
      return hit.length === 1 ? hit[0]! : null;
    };

    type Row = (typeof rows)[number];
    const link: { r: Row; p: (typeof products)[number] }[] = [], stock: typeof link = [], none: Row[] = [];
    const cancelled = rows.filter((r) => r.cancelledAt);
    for (const r of rows) {
      if (r.cancelledAt) continue;
      const p = find(r.productName, r.unit);
      if (!p) none.push(r);
      else (from && r.date >= from ? stock : link).push({ r, p });
    }

    const day = (d: Date) => d.toISOString().slice(0, 10);
    const line = (r: Row) => `${day(r.date)} · ${r.productName} · ${Number(r.qty)} ${r.unit} × ${Number(r.price)} · ${r.customerName} · TTN ${r.ttn ?? "—"}`;
    const grouped = (xs: typeof link) => {
      const g = new Map<string, { n: number; qty: number }>();
      for (const { r, p } of xs) {
        const k = `«${r.productName}» → «${p.name}»`, x = g.get(k) ?? { n: 0, qty: 0 };
        g.set(k, { n: x.n + 1, qty: x.qty + Number(r.qty) });
      }
      return [...g].map(([k, x]) => `  ${k}: ${x.n} qator, ${Math.round(x.qty * 1000) / 1000}`);
    };
    const out = [
      `Bog'lanmagan: ${rows.length}; bekor qilingan (tegilmaydi): ${cancelled.length}; sklad sanasi: ${from ? day(from) : "yo'q"}, beton avto sarf: ${settings?.realizationAutoConsume ? "yoqilgan" : "o'chiq"}`,
      `BOG'LANADI: ${link.length}`, ...grouped(link),
      `SKLAD SANASIDAN KEYIN (tegilmaydi): ${stock.length}`, ...stock.map(({ r, p }) => `  ${line(r)} → «${p.name}»`),
      `KARTASI TOPILMADI: ${none.length}`, ...none.map((r) => `  ${line(r)}`),
    ];
    if (yes) {
      if (link.length !== expect) throw new Error(`Sinovda ${expect} ta edi, hozir ${link.length} ta — hech narsa yozilmadi`);
      for (const { r, p } of link) {
        const { count } = await tx.realizationEntry.updateMany({ where: { id: r.id, productId: null, cancelledAt: null }, data: { productId: p.id } });
        if (count !== 1) throw new Error(`Qator shu orada o'zgardi: ${line(r)} — hech narsa yozilmadi`);
      }
      const director = await tx.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
      if (!director) throw new Error("Faol direktor topilmadi — audit kimga yozilishini bilmaymiz");
      await auditMany(tx, director.id, "UPDATE", "RealizationEntry", link.map(({ r, p }) => ({ id: r.id, before: { productId: null }, after: { productId: p.id, via: VIA } })));
    }
    console.log(`\nReestr → katalog — ${yes ? "YOZILDI" : "sinov (faqat o'qish)"}\n${out.join("\n")}\n`);
  }, { timeout: 60_000, maxWait: 30_000 });
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
