/**
 * Topshiriq qaydi bekor qilinganda teskari harakatlar avval bekor qilingan KUNGA (bugunga) yozilardi — hovli Excel
 * ko'rinishida qayd kunida son qolib, bugunga «chiqim» bo'lib tushardi. Endi (`lib/tasks.ts`) teskari yozuv qayd sanasiga
 * tushadi; bu skript avval bekor qilinganlarini tuzatadi: teskari harakat sanasi = shu topshiriqdagi asl yozuv sanasi.
 *
 *   npx tsx scripts/qayd-bekor-sana.ts            faqat hisobot (bazaga yozmaydi)
 *   npx tsx scripts/qayd-bekor-sana.ts --yes      sanalarni o'zgartiradi (AuditLog'ga yoziladi)
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/qayd-bekor-sana.ts
 *
 * Tegadi: StockMove (PRODUCTION_OUTPUT, BRIGADE_ISSUE) va BrigadeMove (CONSUME, refType BrigadeTask; ISSUE, refType StockMove)
 * — izohi «Qayd bekor qilindi:» bilan boshlanadigan, sanasi asl yozuv kunidan boshqa bo'lganlar. Miqdor o'zgarmaydi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const PREFIX = "Qayd bekor qilindi:";
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });

async function main() {
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const yes = process.argv.includes("--yes");
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  try {
    const rev = await db.stockMove.findMany({ where: { refType: "BrigadeTask", note: { startsWith: PREFIX } }, select: { id: true, refId: true, type: true, qty: true, date: true, createdById: true } });
    const taskIds = [...new Set(rev.map((m) => m.refId!).filter(Boolean))];
    const revConsume = await db.brigadeMove.findMany({ where: { refType: "BrigadeTask", refId: { in: taskIds }, note: { startsWith: PREFIX } }, select: { id: true, refId: true, date: true, createdById: true } });
    const revIssueLinks = await db.brigadeMove.findMany({ where: { refType: "StockMove", refId: { in: rev.map((m) => m.id) }, note: { startsWith: PREFIX } }, select: { id: true, refId: true, date: true, createdById: true } });
    // Asl sana — shu topshiriqdagi eng birinchi musbat tayyor mahsulot yozuvi
    const orig = new Map<string, Date>();
    for (const o of await db.stockMove.findMany({ where: { refType: "BrigadeTask", refId: { in: taskIds }, type: "PRODUCTION_OUTPUT", qty: { gt: 0 } }, orderBy: { date: "asc" }, select: { refId: true, date: true } })) {
      if (!orig.has(o.refId!)) orig.set(o.refId!, o.date);
    }
    const revTask = new Map(rev.map((m) => [m.id, m.refId!]));
    type Fix = { kind: "StockMove" | "BrigadeMove"; id: string; task: string; from: Date; to: Date; by: string | null };
    const fixes: Fix[] = [];
    for (const m of rev) { const to = orig.get(m.refId!); if (to && day(to) !== day(m.date)) fixes.push({ kind: "StockMove", id: m.id, task: m.refId!, from: m.date, to, by: m.createdById }); }
    for (const m of revConsume) { const to = orig.get(m.refId!); if (to && day(to) !== day(m.date)) fixes.push({ kind: "BrigadeMove", id: m.id, task: m.refId!, from: m.date, to, by: m.createdById }); }
    for (const m of revIssueLinks) { const t = revTask.get(m.refId!); const to = t ? orig.get(t) : undefined; if (t && to && day(to) !== day(m.date)) fixes.push({ kind: "BrigadeMove", id: m.id, task: t, from: m.date, to, by: m.createdById }); }

    const tasks = await db.brigadeTask.findMany({ where: { id: { in: [...new Set(fixes.map((f) => f.task))] } }, select: { id: true, taskNo: true, brigade: { select: { name: true } }, orderItem: { select: { product: { select: { name: true } } } } } });
    const tBy = new Map(tasks.map((t) => [t.id, t]));
    console.log(`Tuzatiladigan teskari yozuvlar: ${fixes.length}`);
    for (const f of fixes) {
      const t = tBy.get(f.task);
      console.log(`  ${f.kind} ${f.id} · ${t?.brigade.name ?? "?"} · ${t?.orderItem.product.name ?? "?"} · ${day(f.from)} → ${day(f.to)}`);
    }
    if (!yes) { console.log("\nFaqat hisobot. O'zgartirish uchun: --yes"); return; }
    await db.$transaction(async (tx) => {
      for (const f of fixes) {
        if (f.kind === "StockMove") await tx.stockMove.update({ where: { id: f.id }, data: { date: f.to } });
        else await tx.brigadeMove.update({ where: { id: f.id }, data: { date: f.to } });
        if (f.by) await audit(tx, f.by, "UPDATE", f.kind, f.id, { date: f.from }, { date: f.to, via: "qayd-bekor-sana" });
      }
    });
    console.log(`\nO'zgartirildi: ${fixes.length}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
