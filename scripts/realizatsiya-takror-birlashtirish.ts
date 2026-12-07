/**
 * Realizatsiya reestri ochgan takror mahsulot kartalarini asl kartaga birlashtirish (2026-12-07, Otabek: «avval takror
 * kartalarni birlashtirib, keyin Hovlini tengla»). Reestr skladdan yechgan sotuv («PK 62-12-8» kartasida) asl
 * «PK 62-12-8 A 400» ga o'tadi — Hovli sverkasi uni brigada chiqimi bilan solishtira oladi, ikki marta ayirilmaydi.
 *
 *  A. «PK xx-xx-8» → «PK xx-xx-8 A 400» (faol, «(takror)» emas) — `mergeProductInto` (hech narsa o'chmaydi, nusxa arxivga,
 *     eski nom asl kartaning boshqa nomi bo'lib qoladi: keyingi import to'g'ri kartaga tushadi);
 *  B. qo'lda juftlar (MAP): Lotok L5 → Lotok 5, Krishka → Krishka 1, Dnishka → Dnishka 1;
 *  C. jufti yo'q «PK xx-xx-8» — nomiga « A 400» qo'shiladi (eski nom boshqa nom bo'lib qoladi).
 * Kolso / Koltso 1 / Opora Sv 95-2.5 — qaysi kartaga ekanligi aniq emas, tegilmaydi.
 *
 *   ENV_FILE=… npx tsx scripts/realizatsiya-takror-birlashtirish.ts                 (faqat o'qish — ro'yxat)
 *   ENV_FILE=… npx tsx scripts/realizatsiya-takror-birlashtirish.ts --yes --expect N (yozish; oldin pg_dump!)
 * Hammasi bitta tranzaksiyada, sklad qulfi ostida; AuditLog — birinchi faol direktor nomidan, via «realizatsiya-takror».
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as MergeMod from "@/lib/product-merge";
import type * as NameMod from "@/lib/product-name";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "realizatsiya-takror";
const MAP: Record<string, string> = { "Lotok L5": "Lotok 5", "Krishka": "Krishka 1", "Dnishka": "Dnishka 1" };
const A400 = /\s*a\s*400\s*$/i;
const PK = /^pk\s*\d+-\d+(?:[.,]\d+)?-\d+$/i;

const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const expectArg = (() => { const i = argv.indexOf("--expect"); return i >= 0 ? Number(argv[i + 1]) : null; })();
function fail(m: string): never { console.error(`\n${m}\n`); process.exit(1); }

async function main() {
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { mergeProductInto, MergeConflict } = (await import(join(ROOT, "src/lib/product-merge"))) as typeof MergeMod;
  const N = (await import(join(ROOT, "src/lib/product-name"))) as typeof NameMod;
  type P = { id: string; code: string; name: string; aliases: string[]; unit: string };

  const plan = async (tx: Pick<typeof db, "product" | "stockMove" | "realizationEntry" | "orderItem">) => {
    const list: P[] = await tx.product.findMany({ where: { isActive: true, unit: { not: "m3" } }, orderBy: { createdAt: "asc" }, select: { id: true, code: true, name: true, aliases: true, unit: true } });
    const key = (n: string) => N.productNameKey(N.normalizeProductName(n));
    const merges: { drop: P; keep: P }[] = [], renames: { p: P; name: string }[] = [];
    for (const p of list) {
      const nm = N.normalizeProductName(p.name);
      if (MAP[nm]) {
        const keep = list.find((q) => key(q.name) === key(MAP[nm]!));
        if (keep && keep.id !== p.id) merges.push({ drop: p, keep });
        else console.log(`  «${nm}» → «${MAP[nm]}»: asl karta topilmadi — o'tkazildi`);
        continue;
      }
      if (A400.test(nm) || !PK.test(nm)) continue;
      const keep = list.find((q) => q.id !== p.id && A400.test(N.normalizeProductName(q.name)) && key(N.normalizeProductName(q.name).replace(A400, "")) === key(nm));
      if (keep) merges.push({ drop: p, keep });
      else renames.push({ p, name: `${nm} A 400` });
    }
    const counts = async (id: string) => {
      const [sm, re, oi] = await Promise.all([tx.stockMove.count({ where: { productId: id } }), tx.realizationEntry.count({ where: { productId: id } }), tx.orderItem.count({ where: { productId: id } })]);
      return `sklad ${sm}, realizatsiya ${re}, zayavka ${oi}`;
    };
    const lines: string[] = [];
    for (const m of merges) lines.push(`  «${m.drop.name}» → «${m.keep.name}»  (${await counts(m.drop.id)})`);
    for (const r of renames) lines.push(`  nom: «${r.p.name}» → «${r.name}»  (${await counts(r.p.id)})`);
    return { merges, renames, lines };
  };

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) fail("Faol direktor topilmadi");
  try {
    if (!yes) {
      const p = await plan(db);
      console.log(`\nBirlashtiriladi: ${p.merges.length}, nomi o'zgaradi: ${p.renames.length}\n${p.lines.join("\n")}`);
      console.log(`\nHech narsa yozilmadi. Yozish (oldin pg_dump!): --yes --expect ${p.merges.length + p.renames.length}\n`);
      return;
    }
    const out = await db.$transaction(async (tx) => {
      await lockStock(tx);
      const p = await plan(tx);
      const n = p.merges.length + p.renames.length;
      if (expectArg == null || expectArg !== n) throw new Error(`--expect ${expectArg}, hozir ${n} — qayta dry-run qiling`);
      const log: string[] = [];
      for (const m of p.merges) {
        try {
          const r = await mergeProductInto(tx, { keepId: m.keep.id, dropId: m.drop.id, userId: director.id, via: VIA });
          log.push(`  «${m.drop.name}» → «${r.name}»: ${Object.entries(r.moved).map(([k, v]) => `${k} ${v}`).join(", ") || "bog'lanish yo'q"}`);
        } catch (e) {
          if (e instanceof MergeConflict) { log.push(`  TEGILMADI «${m.drop.name}»: ${e.message}`); continue; }
          throw e;
        }
      }
      for (const r of p.renames) {
        const after = await tx.product.update({ where: { id: r.p.id }, data: { name: r.name, aliases: N.aliasesAfterRename(r.p.name, r.p.aliases, r.name) } });
        await audit(tx, director.id, "UPDATE", "Product", r.p.id, { name: r.p.name, aliases: r.p.aliases }, { name: after.name, aliases: after.aliases, via: VIA });
        log.push(`  nom: «${r.p.name}» → «${after.name}»`);
      }
      return log;
    }, { timeout: 600_000, maxWait: 30_000 });
    console.log(`\nYozildi:\n${out.join("\n")}\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
