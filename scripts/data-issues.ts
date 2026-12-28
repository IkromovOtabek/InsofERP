/**
 * Nazorat agenti (`lib/data-issues`) — quruq yugurish: farqlarni sanaydi, bazaga HECH NARSA yozmaydi.
 *
 *   npx tsx scripts/data-issues.ts                                                     (lokal)
 *   ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx scripts/data-issues.ts      (prod, faqat o'qiydi)
 *   ... --royxat[=ttn]   — farqlar ro'yxati (mijoz nomlari bilan — natijani repoga qo'ymang)
 */
import { loadEnv } from "./env";
loadEnv();

async function main() {
  const { db } = await import("@/lib/db");
  const { collect } = await import("@/lib/data-issues/sync");
  const { RULE_LABEL, ISSUE_RULES } = await import("@/lib/data-issues/kinds");
  const { dbLabel } = await import("./demo-guard");
  console.log(`Baza: ${dbLabel()}`);
  const t = Date.now();
  const { found, errors } = await collect(new Date());
  for (const r of ISSUE_RULES) {
    const list = found.filter((f) => f.rule === r);
    const kinds = new Map<string, number>();
    for (const f of list) for (const k of new Set(f.diffs.map((d) => (r === "ttn" && f.kind === "ttn_farq" ? d.field.replace(/^.*: /, "") : f.kind)))) kinds.set(k, (kinds.get(k) ?? 0) + 1);
    console.log(`${RULE_LABEL[r]}: ${errors.includes(r) ? "XATO" : list.length}${kinds.size ? ` (${[...kinds].map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}`);
  }
  console.log(`Jami ${found.length}, ${Date.now() - t} ms`);
  const arg = process.argv.find((a) => a.startsWith("--royxat"));
  if (arg) for (const f of found.filter((x) => !arg.includes("=") || x.rule === arg.split("=")[1])) console.log(`- ${f.title} [${f.kind}] ${f.diffs.map((d) => `${d.field}: ${d.a}${d.b !== undefined ? ` ↔ ${d.b}` : ""}`).join("; ")}`);
  await db.$disconnect();
  process.exit(errors.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
