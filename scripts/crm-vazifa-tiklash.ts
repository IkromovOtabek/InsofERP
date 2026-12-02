/**
 * Keyingi aloqa sanasi bor (bugundan keyin yoki bugun), lekin ochiq «Qayta qo'ng'iroq» vazifasi yo'q mijozlarga vazifa — bir martalik.
 * Yangi kodda vazifa aloqa saqlanganda o'zi yaratiladi (`lib/crm/contacts.ts` syncNextTask).
 *
 *   npx tsx scripts/crm-vazifa-tiklash.ts          — faqat hisobot
 *   npx tsx scripts/crm-vazifa-tiklash.ts --yes    — yaratish
 * Prodda: ENV_FILE=/var/www/insof-erp/tenants/<slug>.env
 */
import { loadEnv } from "./env";
loadEnv();

(async () => {
  const { db } = await import("../src/lib/db");
  const { NEXT_TASK_TEXT } = await import("../src/lib/crm/contacts");
  const { todayIso, isoToDb, dbToIso } = await import("../src/lib/crm/dates");
  const yes = process.argv.includes("--yes");
  const rows = await db.crmContact.findMany({
    where: { cancelledAt: null, nextContactDate: { gte: isoToDb(todayIso()) }, customer: { isActive: true, isInternal: false } },
    orderBy: { createdAt: "desc" },
    select: { customerId: true, userId: true, nextContactDate: true, result: { select: { label: true } }, customer: { select: { name: true } } },
  });
  // Har mijozning faqat oxirgi aloqasi
  const last = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!last.has(r.customerId)) last.set(r.customerId, r);
  const todo = [];
  for (const r of last.values()) {
    const has = await db.crmTask.count({ where: { customerId: r.customerId, doneAt: null, cancelledAt: null, kind: "CALL", text: { startsWith: NEXT_TASK_TEXT } } });
    if (!has) todo.push(r);
  }
  console.log(`Vazifasiz keyingi aloqalar: ${todo.length}`);
  for (const r of todo.slice(0, 30)) console.log(`  ${r.customer.name} — ${dbToIso(r.nextContactDate!)}`);
  if (!yes) { console.log("Hisobot. Yaratish uchun: --yes"); process.exit(0); }
  let n = 0;
  for (const r of todo) {
    await db.crmTask.create({
      data: { customerId: r.customerId, kind: "CALL", text: `${NEXT_TASK_TEXT} — ${r.result?.label ?? ""}`.trim(), dueAt: new Date(`${dbToIso(r.nextContactDate!)}T09:00:00+05:00`), assigneeId: r.userId, createdById: r.userId },
    });
    n++;
  }
  console.log(`Yaratildi: ${n} ta vazifa`);
  process.exit(0);
})();
