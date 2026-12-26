/**
 * «Kimga» ro'yxatidagi BRU nomli oluvchilarni (StockRecipient) brigadalardagi BRU'larga o'tkazish (Otabek, 2026-12-26).
 * Sklad → Xomashyo → «Kimda nima bor» da BRU'lar oluvchi emas, brigada bo'lib ko'rinsin, keyingi chiqimlar ham o'shanga yozilsin.
 *
 *   ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx scripts/bru-oluvchi-brigadaga.ts       reja (ulanish read-only)
 *   ... --yes --expect <yozuvlar soni>                                                            yozish (oldin pg_dump!)
 *   ... --umumiy "BRU-1"                                                                          «BRU (umumiy)» ham shu BRU'ga
 *
 * Har chiqim yozuvi: ISSUE + recipientId → BRIGADE_ISSUE + brigadeId, yoniga BrigadeMove (brigada qo'lidagi qoldiq).
 * Miqdor, sana, narx, hujjat raqami o'zgarmaydi — sklad qoldig'i va PNL o'zgarmaydi (ikkala tur ham sarf hisoblanadi).
 * «BRU (umumiy)» qaysi BRU ekani noma'lum — `--umumiy` berilmasa tegilmaydi. Hammasi bitta tranzaksiyada, AuditLog bilan.
 */
import { loadEnv } from "./env";
loadEnv();

/** Oluvchi nomi (nameKey) → BRU brigadasi. BRU-1 — Xusan, BRU-2 — Toxir, BRU-3 — Begzod (`scripts/bru-nomlar.ts`) */
const MAP: Record<string, string> = {
  "bru 1": "BRU-1", "bru 2": "BRU-2", "bru 3": "BRU-3",
  "bru xusan": "BRU-1", "xusan bru": "BRU-1", "bru husan": "BRU-1", "husan bru": "BRU-1",
  "bru toxir": "BRU-2", "toxir bru": "BRU-2", "bru tohir": "BRU-2", "tohir bru": "BRU-2",
  "bru begzod": "BRU-3", "begzod bru": "BRU-3", "bru bekzod": "BRU-3", "bekzod bru": "BRU-3",
};
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? null; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;

async function main() {
  const yes = process.argv.includes("--yes"), umumiy = arg("umumiy");
  if (!yes) {
    const u = new URL(process.env.DATABASE_URL!);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = await import("@/lib/db");
  const { auditMany } = await import("@/lib/audit");
  const { lockStock } = await import("@/lib/stock-lock");
  const { nameKey } = await import("@/lib/hr/name-key");
  type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

  const collect = async (tx: Tx) => {
    const brigades = await tx.brigade.findMany({ where: { isBru: true, isActive: true }, select: { id: true, name: true, aliases: true } });
    const brigade = (name: string) => {
      const hits = brigades.filter((b) => nameKey(b.name) === nameKey(name));
      if (hits.length !== 1) throw new Error(`«${name}» nomli faol BRU brigadasi ${hits.length} ta — bitta bo'lishi kerak`);
      return hits[0]!;
    };
    const recipients = (await tx.stockRecipient.findMany({ select: { id: true, name: true, isActive: true } })).filter((r) => /(^| )(bru|rbu)( |$)/.test(nameKey(r.name)));
    const plan: { r: (typeof recipients)[number]; b: (typeof brigades)[number]; moves: Awaited<ReturnType<typeof movesOf>>; receipts: { id: string }[] }[] = [];
    const skipped: string[] = [];
    const movesOf = (id: string) => tx.stockMove.findMany({
      where: { recipientId: id }, orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      select: { id: true, type: true, date: true, createdAt: true, materialId: true, brigadeId: true, qty: true, unitCost: true, note: true, createdById: true, material: { select: { name: true, unit: true } } },
    });
    for (const r of recipients) {
      const k = nameKey(r.name), to = MAP[k] ?? (k === "bru umumiy" ? umumiy : null);
      if (!to) { skipped.push(`${r.name} (${await tx.stockMove.count({ where: { recipientId: r.id } })} yozuv)`); continue; }
      const moves = await movesOf(r.id);
      const odd = moves.filter((m) => m.type !== "ISSUE" || !m.materialId || m.brigadeId);
      if (odd.length) throw new Error(`«${r.name}»: ${odd.length} ta yozuv oddiy xomashyo chiqimi emas — qo'lda ko'rish kerak, hech narsa o'zgarmadi`);
      const receipts = await tx.goodsReceipt.findMany({ where: { autoIssueToId: r.id }, select: { id: true } });
      if (r.isActive || moves.length || receipts.length) plan.push({ r, b: brigade(to), moves, receipts });
    }
    return { plan, skipped };
  };
  const total = (d: Awaited<ReturnType<typeof collect>>) => d.plan.reduce((n, p) => n + p.moves.length, 0);
  const report = (d: Awaited<ReturnType<typeof collect>>) => {
    for (const p of d.plan) {
      console.log(`\n${p.r.name}${p.r.isActive ? "" : " (nofaol)"} → ${p.b.name}: ${p.moves.length} yozuv, ${p.receipts.length} kirim`);
      const by = new Map<string, number>();
      for (const m of p.moves) { const k = `${m.material!.name}, ${m.material!.unit}`; by.set(k, r3((by.get(k) ?? 0) - Number(m.qty))); }
      for (const [k, q] of by) console.log(`   ${k}: ${q}`);
    }
    if (d.skipped.length) console.log(`\nTegilmaydi (qaysi BRU ekani noma'lum): ${d.skipped.join("; ")}`);
    console.log(`\nJami: ${total(d)} yozuv.`);
  };

  if (!yes) {
    const d = await db.$transaction(collect, { timeout: 60_000 });
    report(d);
    console.log(d.plan.length ? `Reja, hech narsa o'zgarmadi. Yozish uchun: --yes --expect ${total(d)}${umumiy ? ` --umumiy "${umumiy}"` : ""}` : "O'tkaziladigan oluvchi yo'q.");
    return db.$disconnect();
  }
  const expect = Number(arg("expect") ?? NaN);
  if (!Number.isInteger(expect)) throw new Error("--expect <rejadagi yozuvlar soni> ham bering");
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Faol direktor topilmadi (AuditLog uchun)");
  const via = "scripts/bru-oluvchi-brigadaga.ts";
  const d = await db.$transaction(async (tx) => {
    await lockStock(tx);
    const d = await collect(tx);
    if (total(d) !== expect) throw new Error(`Yozuvlar soni ${total(d)}, --expect ${expect} — baza o'zgargan. Rejani qayta chiqaring`);
    for (const { r, b, moves, receipts } of d.plan) {
      const ids = moves.map((m) => m.id);
      const u = await tx.stockMove.updateMany({ where: { id: { in: ids }, type: "ISSUE", recipientId: r.id }, data: { type: "BRIGADE_ISSUE", brigadeId: b.id, recipientId: null } });
      if (u.count !== ids.length) throw new Error(`«${r.name}»: ${u.count} / ${ids.length} yozuv o'tdi — bekor qilindi`);
      // Bekor qilish yozuvi (musbat qty) ham xuddi shunday: brigadada manfiy ISSUE (`lib/stock-issue.ts` stornosi kabi)
      await tx.brigadeMove.createMany({ data: moves.map((m) => ({
        type: "ISSUE" as const, brigadeId: b.id, materialId: m.materialId!, qty: m.qty.negated(), unitCost: m.unitCost, date: m.date, createdAt: m.createdAt,
        refType: "StockMove", refId: m.id, note: m.note, createdById: m.createdById,
      })) });
      await auditMany(tx, admin.id, "UPDATE", "StockMove", ids.map((id) => ({ id, before: { type: "ISSUE", recipientId: r.id, recipient: r.name }, after: { type: "BRIGADE_ISSUE", brigadeId: b.id, brigade: b.name, via } })));
      if (receipts.length) {
        await tx.goodsReceipt.updateMany({ where: { id: { in: receipts.map((x) => x.id) } }, data: { autoIssueToId: null, autoIssueBrigadeId: b.id } });
        await auditMany(tx, admin.id, "UPDATE", "GoodsReceipt", receipts.map((x) => ({ id: x.id, before: { autoIssueToId: r.id }, after: { autoIssueToId: null, autoIssueBrigadeId: b.id, via } })));
      }
      await tx.stockRecipient.update({ where: { id: r.id }, data: { isActive: false } });
      await auditMany(tx, admin.id, "STATUS_CHANGE", "StockRecipient", [{ id: r.id, before: { isActive: r.isActive }, after: { isActive: false, brigade: b.name, via } }]);
      // Eski nom Excel'da yoki formada yozilsa ham shu BRU'ga tushsin
      const k = nameKey(r.name), cur = await tx.brigade.findUniqueOrThrow({ where: { id: b.id }, select: { aliases: true } });
      if (k !== nameKey(b.name) && !cur.aliases.includes(k)) {
        await tx.brigade.update({ where: { id: b.id }, data: { aliases: [...cur.aliases, k] } });
        await auditMany(tx, admin.id, "UPDATE", "Brigade", [{ id: b.id, before: { aliases: cur.aliases }, after: { aliases: [...cur.aliases, k], via } }]);
      }
    }
    return d;
  }, { timeout: 180_000, maxWait: 30_000 });
  report(d);
  console.log("Yozildi.");
  await db.$disconnect();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
