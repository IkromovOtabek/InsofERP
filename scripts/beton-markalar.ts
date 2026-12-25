/**
 * Beton markalarini bitta nomga keltirish (2026-12-25, Otabek so'rovi). Katalogda har marka ikki karta: retseptli «B250» va
 * reestr importi ochgan retseptsiz «Beton m 250» — sotuvlar retseptsiz kartada, shuning uchun tannarxsiz.
 *
 *  1-qadam  --nom       «B100»…«B450» → «Beton M100»…«Beton M450» (karta, retsept, narx, kod o'zgarmaydi; «B250» boshqa nom
 *                       bo'lib qoladi — import va qidiruv eski nomni ham taniydi);
 *  2-qadam  --otkazish  retseptsiz «Beton m N» / «Beton N» (kirill «м» ham, arxivdagisi ham) kartasidagi hamma yozuv shu markaning
 *                       retseptli kartasiga o'tadi (`mergeProductInto`: miqdor, narx, sana o'zgarmaydi, nusxa arxivga), keyin
 *                       katalogga bog'lanmagan reestr qatorlari nomi bo'yicha bog'lanadi. Faqat 1-qadamdan keyin ishlaydi.
 *
 *   ENV_FILE=… npx tsx scripts/beton-markalar.ts                       (reja — hech narsa yozilmaydi)
 *   ENV_FILE=… npx tsx scripts/beton-markalar.ts --nom --yes           (yozish; oldin pg_dump!)
 *   ENV_FILE=… npx tsx scripts/beton-markalar.ts --otkazish --yes
 * `--yes` siz qadam to'liq bajarilib, oxirida bekor qilinadi. Har qadam bitta tranzaksiya, sklad qulfi ostida; yopilgan oy
 * bo'lsa trigger rad etadi va hech narsa yozilmaydi. TTN va reestr qatorlaridagi eski yozuv («B400», «Beton 300») ham yangi nomga
 * o'tadi: zayavka qoldig'i va reysning takror qatori nom bo'yicha solishtiriladi. Yozishdan oldin va keyin jami (qator, m³, summa,
 * sklad) solishtiriladi — farq bo'lsa hammasi bekor. AuditLog — birinchi faol direktor nomidan, via «beton-markalar».
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as MergeMod from "@/lib/product-merge";
import type * as NameMod from "@/lib/product-name";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "beton-markalar";
const GRADES = [100, 150, 200, 250, 300, 350, 400, 450];
const target = (g: number) => `Beton M${g}`;

const argv = process.argv.slice(2);
const yes = argv.includes("--yes"), doName = argv.includes("--nom"), doMove = argv.includes("--otkazish");
class DryRun extends Error {}

async function main() {
  if (doName && doMove) throw new Error("Bir martada bitta qadam: --nom yoki --otkazish");
  if (yes && !doName && !doMove) throw new Error("Qaysi qadam? --nom yoki --otkazish");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit, auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { mergeProductInto } = (await import(join(ROOT, "src/lib/product-merge"))) as typeof MergeMod;
  const { productNameKey, aliasesAfterRename } = (await import(join(ROOT, "src/lib/product-name"))) as typeof NameMod;

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi — audit kimga yozilishini bilmaymiz");
  const userId = director.id;

  const load = (tx: Pick<typeof db, "product">) => tx.product.findMany({
    where: { unit: "m3" }, orderBy: { createdAt: "asc" },
    include: { recipes: { where: { isActive: true, items: { some: {} } }, select: { id: true } }, _count: { select: { orderItems: true, realizations: true, trips: true, stockMoves: true } } },
  });
  type P = Awaited<ReturnType<typeof load>>[number];
  const isDup = (p: P) => p.name.endsWith("(takror)");
  /** Markaning retseptli kartasi: «B250» yoki (1-qadamdan keyin) «Beton M250» */
  const cardOf = (list: P[], g: number) => {
    const hit = list.filter((p) => p.recipes.length && [`b${g}`, productNameKey(target(g))].includes(productNameKey(p.name)));
    if (hit.length > 1) throw new Error(`M${g}: retseptli karta ${hit.length} ta — qaysi biri asosiy ekanini aniqlang`);
    return hit[0];
  };
  /** Shu markaning retseptsiz kartalari: «Beton m 250», «Beton м 250», «Beton 300» */
  const plainOf = (list: P[], g: number) =>
    list.filter((p) => !p.recipes.length && !isDup(p) && [productNameKey(target(g)), productNameKey(`Beton ${g}`)].includes(productNameKey(p.name)));

  if (!doName && !doMove) {
    const list = await load(db);
    const closed = await db.periodClose.findMany({ select: { section: true, month: true } });
    console.log("\nReja (hech narsa yozilmaydi)");
    for (const g of GRADES) {
      const c = cardOf(list, g);
      console.log(`\n${target(g)} ← ${c ? `«${c.name}» (retseptli, kod ${c.code})` : "RETSEPTLI KARTA YO'Q"}`);
      for (const p of plainOf(list, g)) console.log(`   + «${p.name}»${p.isActive ? "" : " (arxivda)"}: realizatsiya ${p._count.realizations}, zayavka ${p._count.orderItems}, reys ${p._count.trips}, sklad ${p._count.stockMoves}`);
    }
    console.log(`\nYopilgan oylar: ${closed.map((x) => `${x.section} ${x.month}`).join(", ") || "yo'q"}\n`);
    return;
  }

  const log: string[] = [];
  type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
  /** Butun baza bo'yicha jami — markalar ichida ko'chadi, umumiysi o'zgarmasligi shart */
  const totals = async (tx: Tx) => JSON.stringify(await tx.$queryRaw`SELECT
    (SELECT concat_ws(' / ', count(*), sum(qty), sum(qty * price), sum(delivery), sum(vat)) FROM "RealizationEntry" WHERE "cancelledAt" IS NULL) AS reestr,
    (SELECT concat_ws(' / ', count(*), sum("qtyM3"), sum("qtyM3" * price)) FROM "OrderItem") AS zayavka,
    (SELECT concat_ws(' / ', count(*), sum(qty)) FROM "StockMove") AS sklad,
    (SELECT concat_ws(' / ', count(*), sum(qty), sum(qty * price)) FROM "WaybillLine") AS ttn,
    (SELECT concat_ws(' / ', count(*), sum("qtyM3")) FROM "Trip") AS reys`);
  /** Matn nomi eski kalitda qolgan qatorlar → markaning yangi nomi */
  const fixText = async (tx: Tx, g: number, oldNames: string[]) => {
    const keys = oldNames.map(productNameKey), hit = (n: string | null) => !!n && keys.includes(productNameKey(n));
    const sel = { id: true, productName: true } as const, data = { productName: target(g) };
    const w = (await tx.waybillLine.findMany({ where: { unit: "m3" }, select: sel })).filter((x) => hit(x.productName));
    const e = (await tx.realizationEntry.findMany({ where: { unit: "m3" }, select: sel })).filter((x) => hit(x.productName));
    const l = (await tx.realizationLine.findMany({ where: { productName: { not: null } }, select: { key: true, productName: true } })).filter((x) => hit(x.productName));
    if (w.length) await tx.waybillLine.updateMany({ where: { id: { in: w.map((x) => x.id) } }, data });
    if (e.length) await tx.realizationEntry.updateMany({ where: { id: { in: e.map((x) => x.id) } }, data });
    if (l.length) await tx.realizationLine.updateMany({ where: { key: { in: l.map((x) => x.key) } }, data });
    for (const [entity, rows] of [["WaybillLine", w], ["RealizationEntry", e]] as const)
      await auditMany(tx, userId, "UPDATE", entity, rows.map((x) => ({ id: x.id, before: { productName: x.productName }, after: { ...data, via: VIA } })));
    if (w.length || e.length || l.length) log.push(`  yozuvdagi eski nom → «${target(g)}»: TTN qatori ${w.length}, reestr ${e.length}, reestr tuzatishi ${l.length}`);
  };
  try {
    await db.$transaction(async (tx) => {
      await lockStock(tx);
      const before = await totals(tx);
      const list = await load(tx);
      for (const g of GRADES) {
        const card = cardOf(list, g);
        if (!card) { log.push(`  ${target(g)}: retseptli karta yo'q — tegilmadi`); continue; }
        if (doName) {
          await fixText(tx, g, [`B${g}`]);
          if (card.name === target(g)) { log.push(`  ${target(g)}: allaqachon shunday`); continue; }
          const data = { name: target(g), aliases: aliasesAfterRename(card.name, card.aliases, target(g)) };
          await tx.product.update({ where: { id: card.id }, data });
          await audit(tx, userId, "UPDATE", "Product", card.id, { name: card.name, aliases: card.aliases }, { ...data, via: VIA });
          log.push(`  «${card.name}» → «${target(g)}»`);
          continue;
        }
        if (card.name !== target(g)) throw new Error(`«${card.name}» hali nomlanmagan — avval --nom --yes`);
        await fixText(tx, g, [`B${g}`, `Beton ${g}`]);
        for (const p of plainOf(list, g)) {
          // Reys mahsuloti (Trip.productId) yadroda yo'q — nusxada qolsa reys zayavka qatorini topolmaydi
          const trips = (await tx.trip.updateMany({ where: { productId: p.id }, data: { productId: card.id } })).count;
          const r = await mergeProductInto(tx, { keepId: card.id, dropId: p.id, userId, via: VIA });
          log.push(`  «${p.name}» → «${r.name}»: ${[...Object.entries(r.moved), ...(trips ? [["reys", trips]] : [])].map(([k, n]) => `${k} ${n}`).join(", ") || "bog'lanish yo'q"}`);
        }
      }
      if (doMove) {
        const byKey = new Map<string, P>();
        for (const g of GRADES) { const c = cardOf(list, g); if (c) for (const n of [target(g), `Beton ${g}`]) byKey.set(productNameKey(n), c); }
        const loose = await tx.realizationEntry.findMany({ where: { productId: null, cancelledAt: null, unit: "m3" }, select: { id: true, productName: true } });
        const hits = loose.flatMap((e) => { const c = byKey.get(productNameKey(e.productName)); return c ? [{ id: e.id, c }] : []; });
        for (const c of new Set(hits.map((h) => h.c))) {
          const ids = hits.filter((h) => h.c === c).map((h) => h.id);
          await tx.realizationEntry.updateMany({ where: { id: { in: ids } }, data: { productId: c.id } });
          log.push(`  bog'lanmagan reestr qatorlari → «${c.name}»: ${ids.length}`);
        }
        await auditMany(tx, userId, "UPDATE", "RealizationEntry", hits.map((h) => ({ id: h.id, before: { productId: null }, after: { productId: h.c.id, via: VIA } })));
      }
      const after = await totals(tx);
      if (after !== before) throw new Error(`Jami o'zgarib qoldi — hech narsa yozilmadi\n  oldin: ${before}\n  keyin: ${after}`);
      log.push(`  Jami oldin = keyin: ${after}`);
      if (!yes) throw new DryRun();
    }, { timeout: 180_000, maxWait: 30_000 });
  } catch (e) { if (!(e instanceof DryRun)) throw e; }
  console.log(`\n${doName ? "1-qadam: nomlar" : "2-qadam: o'tkazish"} — ${yes ? "YOZILDI" : "sinov, bekor qilindi"}\n${log.join("\n")}\n`);
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
