/**
 * Realizatsiyadagi «Ortilgan joy» nomlarini BRU larga ulash (2026-12-17 so'rovi). Har nom BRU kartasining «Boshqa nomlari»ga
 * (`Brigade.aliases`, `nameKey` ko'rinishida) yoziladi — Tahlil → Ombor → Tayyor mahsulot → «Betonlar» shu bo'yicha sanaydi
 * (`lib/bru-sales.ts`). BRU kartasi yo'q bo'lsa — faol BRU bo'lib ochiladi (Turi: BRU, fond teng). Realizatsiya qatorlari o'zgarmaydi.
 *
 *   ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx scripts/bru-nomlar.ts          (reja, hech narsa o'zgarmaydi)
 *   ... scripts/bru-nomlar.ts --yes                                                       (yozish, AuditLog bilan)
 */
import { loadEnv } from "./env";
loadEnv();

/** BRU nomi → unga tushadigan «Ortilgan joy» nomlari */
const MAP: [string, string[]][] = [
  ["BRU-1", ["HUSAN AKA BRU YANGI ZOVOD", "HUSAN AKA BRU YANGI ZAVOD"]],
  ["BRU-2", ["TOXIR AKA JBI", "TOHIR AKA JBI"]],
  ["BRU-3", ["BEGZOD AKA JBI", "BEKZOD AKA JBI"]],
];

async function main() {
  const { db } = await import("@/lib/db");
  const { audit } = await import("@/lib/audit");
  const { nameKey } = await import("@/lib/hr/name-key");
  const yes = process.argv.includes("--yes");
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Faol direktor topilmadi (AuditLog uchun)");
  const brus = await db.brigade.findMany({ where: { isBru: true }, select: { id: true, name: true, aliases: true, isActive: true } });
  for (const [name, places] of MAP) {
    const keys = places.map(nameKey);
    const b = brus.find((x) => x.isActive && nameKey(x.name) === nameKey(name)) ?? brus.find((x) => nameKey(x.name) === nameKey(name));
    const add = keys.filter((k) => !b?.aliases.includes(k));
    console.log(`${name}: ${b ? (b.isActive ? "bor" : "bor (NOFAOL — yoqiladi)") : "YO'Q — ochiladi"}; qo'shiladigan nomlar: ${add.join(", ") || "—"}`);
    if (!yes) continue;
    await db.$transaction(async (tx) => {
      if (b) {
        const after = await tx.brigade.update({ where: { id: b.id }, data: { aliases: [...b.aliases, ...add], isActive: true } });
        await audit(tx, admin.id, "UPDATE", "Brigade", b.id, { aliases: b.aliases, isActive: b.isActive }, { aliases: after.aliases, isActive: true, sabab: "scripts/bru-nomlar.ts" });
      } else {
        const c = await tx.brigade.create({ data: { name, isBru: true, equalSplit: true, isActive: true, aliases: keys } });
        await audit(tx, admin.id, "CREATE", "Brigade", c.id, undefined, { ...c, sabab: "scripts/bru-nomlar.ts" });
      }
    });
  }
  // Realizatsiyada qaysi «Ortilgan joy» nomi hali hech bir BRU ga ulanmagan (oxirgi 60 kun, m³)
  const fresh = await db.brigade.findMany({ where: { isBru: true }, select: { name: true, aliases: true, isActive: true } });
  const known = new Set(fresh.flatMap((b) => [...b.aliases, nameKey(b.name)]));
  const since = new Date(Date.now() - 60 * 86_400_000);
  const rows = await db.realizationEntry.groupBy({ by: ["loadPlace"], where: { cancelledAt: null, unit: "m3", date: { gte: since } }, _sum: { qty: true } });
  const free = rows.filter((r) => !r.loadPlace || !known.has(nameKey(r.loadPlace)));
  console.log(`\nBRU ga ulanmagan «Ortilgan joy» (60 kun, m³): ${free.map((r) => `${r.loadPlace ?? "(bo'sh)"} — ${Number(r._sum.qty ?? 0)}`).join("; ") || "yo'q"}`);
  console.log(yes ? "\nYozildi." : "\nReja. Yozish uchun: --yes");
  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
