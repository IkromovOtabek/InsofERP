/**
 * Sotuv → Realizatsiya: varaqda «sana soat» bilan ko'rinadigan qatorlarni topib o'chirish (bir martalik, foydalanuvchi talabi).
 * O'chirish — sahifadagi savat tugmasi bilan bir xil (`deleteRealizationEntry`): qator bazadan, Hisob varag'i/debitorka/Tahlil'dan chiqadi,
 * AuditLog'da nusxasi qoladi. Faqat qo'lda/Excel qatorlar o'chadi; reysdan qator topilsa — ko'rsatiladi, tegilmaydi.
 *
 *   npx tsx scripts/realizatsiya-qator-ochirish.ts --at "2026-11-11 16:51" --at "2026-11-12 17:04"
 *       faqat hisobot (ulanish read-only)
 *   npx tsx scripts/realizatsiya-qator-ochirish.ts --at ... --yes --expect <qo'lda qatorlar soni>
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/realizatsiya-qator-ochirish.ts …
 * Soat — Toshkent vaqti, daqiqagacha (varaqdagi `opAt` ko'rinishi).
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as LogMod from "@/lib/realization-log";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const TZ_MS = 5 * 3_600_000;
const DAY = 86_400_000;
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const ats = argv.flatMap((a, i) => (a === "--at" ? [argv[i + 1] ?? ""] : a.startsWith("--at=") ? [a.slice(5)] : []));
const expectIdx = argv.indexOf("--expect");
const expect = expectIdx >= 0 ? Number(argv[expectIdx + 1]) : null;

function fail(msg: string): never { console.error(`\n${msg}\n`); process.exit(1); }
const tash = (d: Date) => new Date(d.getTime() + TZ_MS).toISOString(); // "YYYY-MM-DDTHH:MM…" Toshkent
const tashDay = (d: Date) => tash(d).slice(0, 10);
const tashMin = (d: Date) => tash(d).slice(0, 16).replace("T", " ");

async function main() {
  if (!ats.length) fail('--at "YYYY-MM-DD HH:MM" kamida bitta berilsin');
  for (const a of ats) if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(a)) fail(`--at noto'g'ri: «${a}» (kerak: "2026-11-12 17:04")`);
  if (yes && (expect == null || !Number.isFinite(expect))) fail("--yes bilan --expect <son> ham berilsin (hisobotdagi qo'lda qatorlar soni)");

  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { realizationLog, deleteRealizationEntry } = (await import(join(ROOT, "src/lib/realization-log"))) as typeof LogMod;

  try {
    const want = new Set(ats);
    const days = [...new Set(ats.map((a) => a.slice(0, 10)))].sort();
    const from = new Date(`${days[0]}T00:00:00+05:00`);
    const to = new Date(new Date(`${days[days.length - 1]}T00:00:00+05:00`).getTime() + DAY);
    const rows = (await realizationLog(from, to)).filter((r) => r.at && tashDay(r.at) === tashDay(r.date) && want.has(tashMin(r.at)));

    console.log(`\nBaza: ${new URL(process.env.DATABASE_URL ?? "x://x").pathname} · ${yes ? "O'CHIRISH" : "faqat hisobot"}\n`);
    for (const r of rows) {
      console.log(`${tashMin(r.at!)}  ${r.source === "MANUAL" ? "qo'lda" : "REYSDAN"}  ${r.payLabel} · ${r.customer} · ${r.product} · ${r.qty} ${r.unit} · jami ${r.total}  [${r.ref}]`);
    }
    const found = new Set(rows.map((r) => tashMin(r.at!)));
    for (const a of ats) if (!found.has(a)) console.log(`${a}  — TOPILMADI`);
    const manual = rows.filter((r) => r.source === "MANUAL");
    const auto = rows.filter((r) => r.source === "AUTO");
    console.log(`\nQo'lda: ${manual.length}, reysdan (o'chmaydi): ${auto.length}`);

    if (!yes) { console.log(`\nO'chirish uchun: --yes --expect ${manual.length}`); return; }
    if (manual.length !== expect) fail(`Kutilgan ${expect}, topildi ${manual.length} — baza o'zgargan, to'xtatildi`);
    const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!director) fail("Faol DIRECTOR topilmadi (audit uchun)");
    for (const r of manual) {
      const res = await deleteRealizationEntry(r.ref, "Foydalanuvchi talabi bilan skriptdan o'chirildi", director.id);
      console.log(`${tashMin(r.at!)}  ${"error" in res ? `XATO: ${res.error}` : `o'chirildi${res.dropped.length ? `; ${res.dropped.join(", ")} ham` : ""}`}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
