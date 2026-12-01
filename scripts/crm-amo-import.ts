/**
 * amoCRM → Sotuv CRM to'liq importi (buyruq qatoridan): mijozlar, aloqalar, voronkalar, sdelkalar, vazifalar, izohlar,
 * qo'ng'iroqlar, teglar. Veb-sahifadagi «CRM importi» bilan bir xil mantiq (`lib/crm/import`), faqat uzoq ishlasa ham
 * so'rov uzilmaydi. Moslama avtomatik: bosqich → natija (nomidan taxmin), amoCRM xodimi → ERP xodimi (ism bo'yicha).
 *
 *   AMO_DOMAIN=insofuz.amocrm.ru AMO_TOKEN=... npx tsx scripts/crm-amo-import.ts --save /tmp/amo.json   (olish + hisobot)
 *   npx tsx scripts/crm-amo-import.ts --dump /tmp/amo.json                                             (fayldan, hisobot)
 *   npx tsx scripts/crm-amo-import.ts --dump /tmp/amo.json --yes                                       (yozish)
 *   ... --manba <kod>   standart manba kodi (CrmOption SOURCE), standart: inbound
 *   ... --import-user <login>   mas'ul topilmasa yoziladigan foydalanuvchi, standart: birinchi faol direktor
 *
 * Prodda: ENV_FILE=/var/www/insof-erp/tenants/<slug>.env oldiga qo'shiladi. Oldin pg_dump zaxira oling.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "./env";
loadEnv();

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const { db } = await import("@/lib/db");
  const { fetchDump, planFromAmo, guessStage } = await import("@/lib/crm/import/amo");
  const { applyAmoDeals } = await import("@/lib/crm/import/amo-deals");
  const { applyPlan } = await import("@/lib/crm/import/apply");
  const { dbLabel } = await import("./demo-guard");
  type Dump = Awaited<ReturnType<typeof fetchDump>>;
  const yes = process.argv.includes("--yes");

  let dump: Dump;
  const file = arg("--dump");
  if (file) dump = JSON.parse(readFileSync(file, "utf8")) as Dump;
  else {
    const domain = process.env.AMO_DOMAIN, token = process.env.AMO_TOKEN;
    if (!domain || !token) throw new Error("--dump fayl yoki AMO_DOMAIN va AMO_TOKEN kerak");
    console.log("amoCRM'dan olinmoqda…");
    dump = await fetchDump(domain, token, true);
    const save = arg("--save");
    if (save) { writeFileSync(save, JSON.stringify(dump)); console.log(`Saqlandi: ${save}`); }
  }
  console.log(`Baza: ${dbLabel()} · ${dump.domain}: ${dump.leads.length} sdelka, ${dump.contacts.length} kontakt, ${dump.companies.length} kompaniya, ${dump.tasks.length} vazifa, ${dump.notes.leads.length + dump.notes.contacts.length + dump.notes.companies.length} izoh/qo'ng'iroq`);

  // Moslama
  const results = await db.crmResult.findMany({ select: { id: true, code: true } });
  const stages: Record<string, string> = {};
  for (const p of dump.pipelines) for (const s of p._embedded.statuses) stages[String(s.id)] = guessStage(s.name, s.id, results);
  const erpUsers = await db.user.findMany({ where: { isActive: true, role: { notIn: ["DRIVER", "BRIGADIER"] } }, select: { id: true, fullName: true, login: true, role: true } });
  const users: Record<string, string> = {};
  for (const u of dump.users) {
    const w = u.name.toLowerCase().split(/\s+/).filter((x) => x.length >= 3);
    const hit = erpUsers.find((e) => w.some((x) => e.fullName.toLowerCase().includes(x)));
    if (hit) users[String(u.id)] = hit.id;
    console.log(`  xodim: ${u.name} → ${hit ? hit.fullName : "(import qiluvchi)"}`);
  }
  const src = await db.crmOption.findFirst({ where: { kind: "SOURCE", code: arg("--manba") ?? "inbound" }, select: { id: true, label: true } })
    ?? await db.crmOption.findFirst({ where: { kind: "SOURCE", isActive: true }, orderBy: { sort: "asc" }, select: { id: true, label: true } });
  if (!src) throw new Error("CRM manbalari ro'yxati bo'sh");
  const login = arg("--import-user");
  const me = login ? erpUsers.find((u) => u.login === login) : erpUsers.find((u) => u.role === "DIRECTOR") ?? erpUsers[0];
  if (!me) throw new Error("Import qiluvchi foydalanuvchi topilmadi");
  console.log(`  standart manba: ${src.label}; import qiluvchi: ${me.fullName}`);

  const map = { stages, users, sourceId: src.id, deals: true };
  const plan = await planFromAmo(dump, map);
  if (plan.errors.length) { console.log("XATO:", plan.errors.join("; ")); process.exit(1); }
  const report = await applyPlan(plan, me.id, !yes, `amoCRM: ${dump.domain}`);
  const lines = await applyAmoDeals(dump, map, me.id, !yes);
  console.log(`\n${yes ? "YOZILDI" : "QURUQ ISHGA TUSHIRISH (yozilmadi)"}`);
  console.log(`Mijozlar: yangi ${report.clientsNew}, mavjudga bog'landi ${report.clientsMatched}; aloqalar: yangi ${report.contactsNew}, bor ${report.contactsExisting}`);
  if (report.newOptions.length) console.log(`Yangi ro'yxat qiymatlari: ${report.newOptions.join(", ")}`);
  for (const l of [...report.info, ...report.warnings, ...lines]) console.log(`- ${l}`);
  if (!yes) console.log("\nYozish uchun --yes qo'shing.");
  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
