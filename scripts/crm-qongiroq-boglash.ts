/**
 * Mijozga bog'lanmay qolgan qo'ng'iroqlarni (raqam keyin mijoz sifatida saqlangan) mijozga ulash — bir martalik.
 * Yangi kodda bu saqlashda o'zi bo'ladi (`lib/crm/calls-link.ts`); skript eski yozuvlar uchun.
 *
 *   npx tsx scripts/crm-qongiroq-boglash.ts          — faqat hisobot (hech narsa yozilmaydi)
 *   npx tsx scripts/crm-qongiroq-boglash.ts --yes    — ulash
 * Prodda: ENV_FILE=/var/www/insof-erp/tenants/<slug>.env
 */
import { loadEnv } from "./env";
loadEnv();

(async () => {
  const { db } = await import("../src/lib/db");
  const { attachOrphanCalls } = await import("../src/lib/crm/calls-link");
  const yes = process.argv.includes("--yes");
  // Bog'lanmagan qo'ng'iroq raqami mos keladigan mijozlar (bir raqam bir nechta mijozda bo'lsa — o'tkazib yuboriladi)
  const rows = await db.$queryRaw<{ customerId: string; name: string; calls: bigint }[]>`
    WITH k AS (
      SELECT right(regexp_replace(phone, '\\D', '', 'g'), 9) AS d, count(*) AS n FROM "CrmCall"
      WHERE "customerId" IS NULL AND phone IS NOT NULL AND direction <> 'INTERNAL' AND length(regexp_replace(phone, '\\D', '', 'g')) >= 9
      GROUP BY 1),
    c AS (
      SELECT id, name, right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) AS d FROM "Customer" WHERE "isInternal" = false AND "isActive" = true
      UNION SELECT id, name, right(regexp_replace(coalesce("foremanPhone", ''), '\\D', '', 'g'), 9) FROM "Customer" WHERE "isInternal" = false AND "isActive" = true),
    one AS (SELECT d FROM c WHERE length(d) = 9 GROUP BY d HAVING count(DISTINCT id) = 1)
    SELECT c.id AS "customerId", c.name, k.n AS calls FROM k JOIN one USING (d) JOIN c USING (d) ORDER BY k.n DESC`;
  console.log(`Bog'lanmagan qo'ng'iroqli mijozlar: ${rows.length}, qo'ng'iroqlar: ${rows.reduce((s, r) => s + Number(r.calls), 0)}`);
  for (const r of rows.slice(0, 30)) console.log(`  ${r.name} — ${r.calls} ta`);
  if (!yes) { console.log("Hisobot. Ulash uchun: --yes"); process.exit(0); }
  let n = 0;
  for (const r of rows) n += await attachOrphanCalls(db, r.customerId);
  console.log(`Ulandi: ${n} ta qo'ng'iroq`);
  process.exit(0);
})();
