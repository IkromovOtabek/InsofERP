/**
 * Haydovchilarni «Faqat reys haqi» (TRIP) ish haqi turiga o'tkazish — bir martalik.
 * Otabek, 2026-12-30: haydovchiga oylik hisoblanmaydi, faqat reys haqi (logistika hisobidan beriladi).
 *
 *   npx tsx scripts/haydovchi-reys-haqi.ts            faqat hisobot (ulanish read-only): kim o'tadi, kim yo'q
 *   npx tsx scripts/haydovchi-reys-haqi.ts --yes --expect <soni>
 *       yozish (oldin pg_dump!) — bitta tranzaksiyada, har xodim AuditLog'ga (avvalgi turi bilan)
 *
 * Kim: haydovchi lavozimidagi faol xodim (`driverEmployees`), turi hali TRIP emas. Ko'chadan haydovchi (`external`) va
 * hujjat uchun xodim (`docOnly`) o'tmaydi — hisobotda aytiladi. Tarif stavka o'zgarmaydi (qaytarish oson bo'lsin).
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LogiMod from "@/lib/logistics";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const argv = process.argv.slice(2);
function opt(n: string): string | null {
  const i = argv.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  if (i < 0) return null;
  const a = argv[i]!;
  return a.includes("=") ? a.slice(a.indexOf("=") + 1) : (argv[i + 1] ?? null);
}
function fail(msg: string): never { throw new Error(msg); }

async function main() {
  const yes = argv.includes("--yes");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { driverEmployees } = (await import(join(ROOT, "src/lib/logistics"))) as typeof LogiMod;
  try {
    const all = (await driverEmployees({ activeOnly: true })).filter((e) => !e.firedAt);
    const skip = all.filter((e) => e.external || e.docOnly);
    const already = all.filter((e) => !skip.includes(e) && e.payType === "TRIP");
    const emps = all.filter((e) => !skip.includes(e) && e.payType !== "TRIP");
    const row = (e: (typeof all)[number]) => `  ${e.fullName.padEnd(42)} ${e.payType.padEnd(7)} stavka ${Number(e.tariffRate ?? 0)}${Number(e.cardAmount ?? 0) > 0 ? ` · plastik ${Number(e.cardAmount)}` : ""}`;
    console.log(`\n«Faqat reys haqi» ga o'tadi: ${emps.length} haydovchi (allaqachon shu turda: ${already.length})`);
    for (const e of emps) console.log(row(e));
    if (skip.length) { console.log(`\nO'tmaydi (${skip.length}):`); for (const e of skip) console.log(`${row(e)} — ${e.docOnly ? "hujjat uchun xodim" : "ko'chadan"}`); }
    if (!yes) { console.log(`\nYozish: --yes --expect ${emps.length} (oldin pg_dump)\n`); return; }
    if (Number(opt("expect")) !== emps.length) fail(`--expect ${emps.length} bo'lishi kerak (hozir ${opt("expect") ?? "berilmagan"})`);
    if (!emps.length) return;
    const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!director) fail("Faol direktor topilmadi — AuditLog uchun kerak");
    await db.$transaction(async (tx) => {
      const r = await tx.employee.updateMany({ where: { id: { in: emps.map((e) => e.id) }, payType: { not: "TRIP" } }, data: { payType: "TRIP" } });
      if (r.count !== emps.length) throw new Error(`Kutilgan ${emps.length}, o'zgardi ${r.count} — bekor qilindi`);
      await auditMany(tx, director.id, "UPDATE", "Employee", emps.map((e) => ({ id: e.id, before: { payType: e.payType }, after: { payType: "TRIP", note: "haydovchi-reys-haqi.ts" } })));
    });
    console.log(`\nYozildi: ${emps.length} haydovchi «Faqat reys haqi» ga o'tdi\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(`\n${e instanceof Error ? e.message : e}\n`); process.exit(1); });
