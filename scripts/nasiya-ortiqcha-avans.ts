/**
 * Noyabr 2026 oyligi avans ushlanmagan hisob bo'yicha berilgan (ortiqcha pul) — har xodimga kassasiz nasiya ochadi,
 * u boshlanish oyidan oy yakuni vedomostida avtomatik ushlanadi (`EmployeeDebt.scheduled`, Ushlanmalar → «oylarga bo'lish»
 * bilan bir xil yozuv). Bir martalik, foydalanuvchi talabi (2026-12-15).
 *
 * Kirish — Excel (sukut: «Ortiqcha avans» varag'i): «Xodim» ustuni (ERP'dagi to'liq F.I.Sh) va «Ortiqcha berilgan» ustuni.
 * Summa 0 yoki bo'sh qatorlar o'tkaziladi. Qayta ishga tushirilsa — shu belgili faol nasiyasi bor xodim o'tkaziladi.
 *
 *   npx tsx scripts/nasiya-ortiqcha-avans.ts --file ro'yxat.xlsx                              faqat hisobot
 *   npx tsx scripts/nasiya-ortiqcha-avans.ts --file ro'yxat.xlsx --oylar 1 --boshlanish 2026-12 --yes --expect-jami 97327456
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/nasiya-ortiqcha-avans.ts …
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/hr/tabel-lock";
import type * as EnvMod from "./env";
import type * as XlsxMod from "xlsx";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const yes = argv.includes("--yes");
const file = arg("--file");
const sheetName = arg("--varaq") ?? "Ortiqcha avans";
const nameCol = arg("--xodim-ustun") ?? "Xodim";
const sumCol = arg("--summa-ustun") ?? "Ortiqcha berilgan";
const months = Number(arg("--oylar") ?? 1);
const startMonth = arg("--boshlanish") ?? "2026-12";
const expectTotal = arg("--expect-jami") != null ? Number(arg("--expect-jami")) : null;
const MARK = "Noyabr 2026: avans ushlanmagan oylik (ortiqcha berilgan)";

function fail(msg: string): never { console.error(`\n${msg}\n`); process.exit(1); }
const norm = (s: string) => s.normalize("NFC").replace(/[ʻʼ‘’`´]/g, "'").replace(/\s+/g, " ").trim().toUpperCase();
const money = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

async function main() {
  if (!file) fail("--file <Excel> berilsin");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) fail("--boshlanish YYYY-MM ko'rinishida");
  if (!Number.isInteger(months) || months < 1 || months > 12) fail("--oylar 1 dan 12 gacha");

  const XLSX = (await import(join(ROOT, "node_modules/xlsx/xlsx.mjs"))) as typeof XlsxMod;
  const wb = XLSX.read(readFileSync(file), { type: "buffer" });
  const ws = wb.Sheets[sheetName];
  if (!ws) fail(`«${sheetName}» varag'i yo'q. Bor: ${wb.SheetNames.join(", ")}`);
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: null });
  const items = raw
    .map((r) => ({ name: String(r[nameCol] ?? "").trim(), amount: Math.round(Number(r[sumCol] ?? 0)) }))
    .filter((r) => r.name && norm(r.name) !== "JAMI" && Number.isFinite(r.amount) && r.amount > 0);
  if (!items.length) fail(`«${nameCol}» / «${sumCol}» ustunlarida summa topilmadi`);
  const total = items.reduce((s, r) => s + r.amount, 0);
  if (yes && expectTotal !== total) fail(`--yes bilan --expect-jami ${total} berilsin (fayldagi jami summa)`);

  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { tabelLock } = (await import(join(ROOT, "src/lib/hr/tabel-lock"))) as typeof LockMod;

  const emps = await db.employee.findMany({ select: { id: true, fullName: true, firedAt: true } });
  const byName = new Map<string, typeof emps>();
  for (const e of emps) byName.set(norm(e.fullName), [...(byName.get(norm(e.fullName)) ?? []), e]);
  const plan: { id: string; name: string; amount: number; fired: boolean }[] = [];
  const problems: string[] = [];
  for (const it of items) {
    const found = byName.get(norm(it.name)) ?? [];
    if (found.length !== 1) { problems.push(`${it.name}: ${found.length ? "bir xil nomli bir nechta xodim" : "topilmadi"}`); continue; }
    plan.push({ id: found[0]!.id, name: found[0]!.fullName, amount: it.amount, fired: !!found[0]!.firedAt });
  }
  const dup = plan.filter((p, i) => plan.findIndex((q) => q.id === p.id) !== i);
  if (dup.length) problems.push(...dup.map((d) => `${d.name}: faylda ikki marta`));
  const existing = new Set((await db.employeeDebt.findMany({ where: { employeeId: { in: plan.map((p) => p.id) }, cancelledAt: null, note: MARK }, select: { employeeId: true } })).map((d) => d.employeeId));
  const todo = plan.filter((p) => !existing.has(p.id));

  console.log(`\nBaza: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)}${yes ? " (YOZISH)" : " (faqat hisobot)"}`);
  console.log(`Fayl: ${items.length} qator, jami ${money(total)} · nasiya: ${months} oyga, ${startMonth} dan · oyiga ~${money(total / months)}\n`);
  for (const p of plan) console.log(`  ${existing.has(p.id) ? "BOR " : "    "}${p.name.padEnd(45)} ${money(p.amount).padStart(12)}${p.fired ? "  (bo'shagan — ushlanmasligi mumkin)" : ""}`);
  if (existing.size) console.log(`\nAvval ochilgan (o'tkaziladi): ${existing.size}`);
  if (problems.length) { console.log(`\nMUAMMO (${problems.length}):`); for (const p of problems) console.log(`  ${p}`); }
  console.log(`\nOchiladi: ${todo.length} nasiya, ${money(todo.reduce((s, p) => s + p.amount, 0))}`);
  if (problems.length) fail("Muammolarni Excelda tuzating (nomni ERP'dagidek yozing), keyin qayta ishga tushiring");
  if (!yes) { console.log("\nYozish uchun: --yes --expect-jami " + total + "\n"); process.exit(0); }
  if (!todo.length) { console.log("\nYozadigan narsa yo'q\n"); process.exit(0); }

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) fail("Faol DIRECTOR foydalanuvchi topilmadi (createdById uchun)");
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"ushlanma:" + startMonth}))`;
    const locked = await tabelLock(startMonth, tx);
    if (locked) throw new Error(`${startMonth}: ${locked} — nasiya ochilmadi`);
    for (const p of todo) {
      const d = await tx.employeeDebt.create({ data: { employeeId: p.id, amount: p.amount, months, startMonth, scheduled: true, note: MARK, createdById: director.id } });
      await audit(tx, director.id, "CREATE", "EmployeeDebt", d.id, undefined, { xodim: p.name, summa: p.amount, oylar: months, boshlanish: startMonth, manba: "scripts/nasiya-ortiqcha-avans.ts" });
    }
  }, { timeout: 60_000 });
  console.log(`\nTayyor: ${todo.length} nasiya ochildi. Ish haqi → Ushlanmalar (${startMonth}) va Xodim qarzlarida ko'rinadi.\n`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
