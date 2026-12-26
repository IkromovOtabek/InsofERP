/**
 * Dividentni uch egasiga ajratish va dekabr yozuvlarini to'g'ri bo'limga o'tkazish (Otabek, 2026-12-26).
 * Yozuv o'chirilmaydi, sana, hisob, tur va summaga tegilmaydi — faqat manba / sub manba, «kimga» va (bitta yozuvda) izoh.
 *   1. «Divident» sub manbalari: Aziz → «Aziz Divident» (yozuvlari bilan), yangi «Otabek Divident» va «Saida Divident»
 *   2. ro'yxatdagi yozuvlar (FIX) — aniq ID, sana, summa va hozirgi manbasi bo'yicha
 *   3. sub manbasiz qolgan divident yozuvlari → «Aziz Divident»
 *   4. «Boshqa tushum → Azizdan» ro'yxatdan olinadi: qaytgan pul endi «Divident» manbasiga kirim qilinadi
 *
 *   ENV_FILE=… npx tsx scripts/divident-tuzatish.ts                       reja (ulanish read-only)
 *   ... --yes --expect <amallar soni>                                     yozish (oldin pg_dump!)
 *
 * Bitta tranzaksiya: kutilgandan boshqa holat chiqsa hech narsa yozilmaydi. Takror ishga tushirsa — amal 0 ta.
 * Kod (kirimga ruxsat, PNL ayirishi) deploy qilingandan KEYIN ishga tushiriladi.
 */
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as CatMod from "@/lib/fin-report/category-edit";
import type { Prisma } from "@/generated/prisma";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "divident-tuzatish";
const TOP = "Divident", AZIZ = "Aziz Divident", OTABEK = "Otabek Divident", SAIDA = "Saida Divident";
const SALES_COST = "Sotuv Xarajati", SALES_PCT = "Sotuv foizi";

/** `who` — «kimga / kimdan» faqat bo'sh bo'lsa to'ldiriladi. */
type Fix = { id: string; day: string; amount: number; type: "INCOME" | "EXPENSE"; from: string; category: string; sub: string; who: string; note?: string };
const FIX: Fix[] = [
  { id: "cmy3whhbo019r6q0fl6glj67y", day: "2026-12-25", amount: 30_000_000, type: "EXPENSE", from: TOP, category: TOP, sub: SAIDA, who: "Saida" },
  { id: "cmy14ibnq04he6qvwj7qg7ret", day: "2026-12-23", amount: 19_915_000, type: "EXPENSE", from: TOP, category: SALES_COST, sub: SALES_PCT, who: "Aziz", note: "Sotuv foizi" },
  { id: "cmxucvhd601k76qqd97keqy9b", day: "2026-12-22", amount: 4_000_000, type: "INCOME", from: "Boshqa tushum", category: TOP, sub: AZIZ, who: "Soxil qorovul" },
  { id: "cmy3w8o1i012s6q0f5mmf145h", day: "2026-12-25", amount: 31_260_000, type: "INCOME", from: "Boshqa tushum", category: TOP, sub: AZIZ, who: "Aziz" },
  { id: "cmy40daj602dw6q0f86idsi3n", day: "2026-12-26", amount: 10_000_000, type: "INCOME", from: "Boshqa tushum", category: TOP, sub: AZIZ, who: "Aziz" },
];

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? null; };
const som = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+$)/g, " ");
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function main() {
  const yes = process.argv.includes("--yes");
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes) {
    const u = new URL(process.env.DATABASE_URL!);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { moveCategoryRefs } = (await import(join(ROOT, "src/lib/fin-report/category-edit"))) as typeof CatMod;

  const bad: string[] = [];
  const ops: { text: string; run: (tx: Prisma.TransactionClient) => Promise<void> }[] = [];
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Direktor foydalanuvchisi topilmadi");
  const cats = await db.cashCategory.findMany();
  const top = cats.find((c) => c.name === TOP && !c.parentId), cost = cats.find((c) => c.name === SALES_COST && !c.parentId);
  if (!top || top.pnlLine !== "DIVIDEND") throw new Error(`«${TOP}» manbasi topilmadi`);
  if (!cost) throw new Error(`«${SALES_COST}» manbasi topilmadi`);

  // ── 1. Sub manbalar ──
  const need = (name: string, parent: typeof top) => {
    const c = cats.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (c) { if (c.parentId !== parent.id || !c.isActive) bad.push(`«${name}» bor, lekin «${parent.name}» ostida emas yoki nofaol`); return; }
    ops.push({ text: `Yangi sub manba: ${parent.name} → ${name}`, run: async (tx) => {
      const n = await tx.cashCategory.create({ data: { name, type: parent.type, parentId: parent.id, flow: parent.flow, pnlLine: parent.pnlLine } });
      await audit(tx, admin.id, "CREATE", "CashCategory", n.id, undefined, { ...n, via: VIA });
    } });
  };
  const old = cats.find((c) => c.name === "Aziz" && c.parentId === top.id);
  if (old && cats.some((c) => c.name === AZIZ)) bad.push(`«Aziz» va «${AZIZ}» ikkalasi bor`);
  else if (old) {
    const n = await db.cashTransaction.count({ where: { subCategory: old.name } });
    ops.push({ text: `Sub manba nomi: Aziz → ${AZIZ} (${n} yozuv)`, run: async (tx) => {
      const aliases = [...new Set([...old.aliases, "aziz"])];
      await tx.cashCategory.update({ where: { id: old.id }, data: { name: AZIZ, aliases } });
      const moved = await moveCategoryRefs(tx, old, AZIZ);
      await audit(tx, admin.id, "UPDATE", "CashCategory", old.id, { name: old.name, aliases: old.aliases }, { name: AZIZ, aliases, moved, via: VIA });
    } });
  } else need(AZIZ, top);
  need(OTABEK, top); need(SAIDA, top); need(SALES_PCT, cost);

  // ── 2. Aniq yozuvlar; 3. sub manbasiz dividentlar ──
  const setTx = (t: { id: string; category: string; subCategory: string | null; counterparty: string | null; note: string | null }, data: { category: string; subCategory: string; counterparty: string | null; note: string | null }, text: string) =>
    ops.push({ text, run: async (tx) => {
      const u = await tx.cashTransaction.updateMany({ where: { id: t.id, cancelledAt: null, category: t.category }, data });
      if (u.count !== 1) throw new Error(`Yozuv shu payt o'zgardi: ${t.id}`);
      await audit(tx, admin.id, "UPDATE", "CashTransaction", t.id, { category: t.category, subCategory: t.subCategory, counterparty: t.counterparty, note: t.note }, { ...data, via: VIA });
    } });
  for (const f of FIX) {
    const t = await db.cashTransaction.findUnique({ where: { id: f.id } });
    const label = `${f.day} ${f.type === "INCOME" ? "kirim" : "chiqim"} ${som(f.amount)}`;
    if (!t || t.cancelledAt) { bad.push(`${label}: yozuv topilmadi yoki bekor qilingan`); continue; }
    if (iso(t.date) !== f.day || Number(t.amount) !== f.amount || t.type !== f.type) { bad.push(`${label}: bazada boshqa — ${iso(t.date)} ${t.type} ${som(Number(t.amount))}`); continue; }
    if (t.category === f.category && t.subCategory === f.sub) continue;
    if (t.category !== f.from) { bad.push(`${label}: manbasi «${t.category}», kutilgan «${f.from}»`); continue; }
    const data = { category: f.category, subCategory: f.sub, counterparty: t.counterparty?.trim() || f.who, note: f.note ?? t.note };
    setTx(t, data, `${label}: ${t.category} / ${t.subCategory ?? "—"} → ${f.category} / ${f.sub}, kimga «${data.counterparty}», izoh «${data.note ?? ""}»`);
  }
  const fixed = new Set(FIX.map((f) => f.id));
  for (const t of await db.cashTransaction.findMany({ where: { cancelledAt: null, category: TOP, subCategory: null }, orderBy: { date: "asc" } })) {
    if (fixed.has(t.id)) continue;
    setTx(t, { category: TOP, subCategory: AZIZ, counterparty: t.counterparty, note: t.note }, `${iso(t.date)} ${som(Number(t.amount))} «${t.note ?? ""}»: sub manbasiz → ${AZIZ}`);
  }

  // ── 4. Eski kirim sub manbasi ──
  const from = cats.find((c) => c.name === "Azizdan" && c.type === "INCOME" && c.parentId && c.isActive);
  if (from) {
    const rest = await db.cashTransaction.count({ where: { cancelledAt: null, subCategory: from.name, id: { notIn: [...fixed] } } });
    if (rest) bad.push(`«Azizdan» sub manbasida ro'yxatda yo'q ${rest} ta yozuv bor — avval ularni ko'rib chiqing`);
    else ops.push({ text: "«Boshqa tushum → Azizdan» ro'yxatdan olinadi (nofaol)", run: async (tx) => {
      await tx.cashCategory.update({ where: { id: from.id }, data: { isActive: false } });
      await audit(tx, admin.id, "UPDATE", "CashCategory", from.id, { isActive: true }, { isActive: false, via: VIA });
    } });
  }

  /** Oyma-oy: sub manba bo'yicha berilgan / qaytgan; `cash` — hamma yozuv yig'indisi (o'zgarmasligi kerak). */
  const totals = async (c: Prisma.TransactionClient) => {
    const rows = await c.cashTransaction.findMany({ where: { cancelledAt: null, category: TOP }, select: { date: true, type: true, amount: true, subCategory: true } });
    const m = new Map<string, { out: number; back: number }>();
    for (const r of rows) {
      const k = `${iso(r.date).slice(0, 7)}  ${r.subCategory ?? "—"}`, v = m.get(k) ?? { out: 0, back: 0 };
      v[r.type === "INCOME" ? "back" : "out"] += Number(r.amount); m.set(k, v);
    }
    const cash = await c.cashTransaction.groupBy({ by: ["cashAccountId", "type"], where: { cancelledAt: null }, _sum: { amount: true }, _count: { _all: true }, orderBy: [{ cashAccountId: "asc" }, { type: "asc" }] });
    return { cash: JSON.stringify(cash.map((x) => [x.cashAccountId, x.type, String(x._sum.amount), x._count._all])), lines: [...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `   ${k.padEnd(26)} berilgan ${som(v.out).padStart(12)}  qaytgan ${som(v.back).padStart(11)}  sof ${som(v.out - v.back).padStart(12)}`) };
  };

  console.log(`Amallar (${ops.length} ta):`);
  ops.forEach((o, i) => console.log(`${String(i + 1).padStart(3)}. ${o.text}`));
  if (bad.length) { console.log("\nMos kelmadi — hech narsa yozilmaydi:"); bad.forEach((b) => console.log(` ! ${b}`)); process.exitCode = 1; await db.$disconnect(); return; }
  console.log("\nHozir:"); (await totals(db)).lines.forEach((l) => console.log(l));
  if (!yes) { console.log(ops.length ? `\nBu reja. Yozish: --yes --expect ${ops.length}` : "\nHammasi bajarilgan."); await db.$disconnect(); return; }
  if (Number(arg("expect")) !== ops.length) throw new Error(`Kutilgan ${arg("expect")}, hozir ${ops.length} ta amal — rejani qayta ko'ring`);

  await db.$transaction(async (tx) => {
    const was = (await totals(tx)).cash;
    for (const o of ops) await o.run(tx);
    if ((await totals(tx)).cash !== was) throw new Error("Hisoblar yig'indisi o'zgardi — bekor qilindi");
  }, { timeout: 60_000, maxWait: 15_000 });
  console.log("\nYozildi. Endi:"); (await totals(db)).lines.forEach((l) => console.log(l));
  await db.$disconnect();
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(/INSOF_PERIOD_CLOSED/.test(m) ? `Yozuv yopilgan oyga tegishli — avval oyni ochish kerak. Hech narsa yozilmadi.\n${m.slice(-200)}` : m);
  process.exit(1);
});
