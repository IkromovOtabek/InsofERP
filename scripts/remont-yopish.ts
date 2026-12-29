/**
 * Remont nazorati: hisoboti kelmagan o'tgan kun vazifalarini «Bajarildi» qilib yopish va guruhdagi xabarini yangilash.
 * Bir martalik — foydalanuvchi qarori (2026-12-29: 25–28.12 vazifalari, bot dumaloq videoni qabul qilmagan davr).
 *
 *   npx tsx scripts/remont-yopish.ts --from 2026-12-25 --to 2026-12-28
 *       faqat ro'yxat, bazaga va Telegram'ga hech narsa yozilmaydi
 *   npx tsx scripts/remont-yopish.ts --from 2026-12-25 --to 2026-12-28 --yes --expect <ro'yxatdagi soni>
 *       yopish; son o'zgargan bo'lsa to'xtaydi
 *
 * Serverda: cd /var/www/insof-erp/current && ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx /tmp/remont-yopish.ts …
 * Hisobotga «video yuborilmagan» deb yoziladi: ERP'da ko'rinadi, kerak bo'lsa qayta ishlashga yuborish mumkin.
 */
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as PostMod from "@/lib/remont/post";
import type * as TgMod from "@/lib/remont/tg";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const NOTE = "Rahbar topshirig'i bilan yopildi, video yuborilmagan";
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const from = arg("from"), to = arg("to"), yes = process.argv.includes("--yes"), expect = Number(arg("expect"));
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!from || !to || !iso.test(from) || !iso.test(to) || from > to) throw new Error("--from va --to kerak (YYYY-MM-DD)");
  const env = (await import(join(ROOT, "scripts/env.ts"))) as typeof EnvMod;
  env.loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db.ts"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit.ts"))) as typeof AuditMod;
  const { refreshPost } = (await import(join(ROOT, "src/lib/remont/post.ts"))) as typeof PostMod;
  const { botEnabled } = (await import(join(ROOT, "src/lib/remont/tg.ts"))) as typeof TgMod;

  const rows = await db.repairTask.findMany({
    where: { date: { gte: new Date(from), lte: new Date(to) }, extra: false, status: { in: ["PLANNED", "IN_PROGRESS"] } },
    select: { id: true, no: true, date: true, status: true, equipment: true, tgMessageId: true, assignee: { select: { fullName: true } } }, orderBy: { no: "asc" },
  });
  for (const r of rows) console.log(`№${r.no} · ${r.date.toISOString().slice(0, 10)} · ${r.status} · ${r.assignee.fullName} · ${r.equipment}${r.tgMessageId ? "" : " · guruhda xabari yo'q"}`);
  console.log(`Jami: ${rows.length} ta. Bot: ${botEnabled() ? "ulangan" : "ulanmagan"}`);
  if (!yes) { console.log("Sinov rejimi: hech narsa yozilmadi."); return; }
  if (rows.length !== expect) throw new Error(`--expect ${arg("expect")} emas, hozir ${rows.length} ta. To'xtatildi`);

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi (audit uchun)");
  const now = new Date();
  await db.$transaction(async (tx) => {
    for (const r of rows) {
      const c = await tx.repairTask.updateMany({ where: { id: r.id, status: r.status }, data: { status: "DONE", outcome: "DONE", returnNote: null, decidedAt: now, decidedById: null } });
      if (!c.count) throw new Error(`№${r.no} holati shu orada o'zgardi. Hech narsa yozilmadi, qayta ishga tushiring`);
      await tx.repairReport.create({ data: { taskId: r.id, outcome: "DONE", note: NOTE, photos: [], approved: true, decidedAt: now } });
      await audit(tx, director.id, "STATUS_CHANGE", "RepairTask", r.id, { status: r.status }, { status: "DONE", izoh: NOTE });
    }
  }, { timeout: 60_000 });
  console.log(`Bazada yopildi: ${rows.length} ta. Guruh xabarlari yangilanmoqda…`);
  for (const r of rows) {
    await refreshPost(r.id);
    await new Promise((ok) => setTimeout(ok, botEnabled() ? 2000 : 0));
  }
  console.log("Tugadi.");
}

main().then(() => process.exit(0), (e) => { console.error("XATO:", e instanceof Error ? e.message : e); process.exit(1); });
