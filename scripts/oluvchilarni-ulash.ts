/**
 * «Kimga» ro'yxatidagi erkin oluvchilarni (StockRecipient) o'z egasiga ulash (Otabek, 2026-12-26).
 *   · BRU-1 / Xusan → BRU-1, Toxir → BRU-2, Begzod → BRU-3
 *   · «Brigada 1 — Ilxom» … «Brigada 5 — Zoir» → 1-Brigada … 5-Brigada
 *   · «Brigadalar (umumiy)» → 4-Brigada; shundan keyin 4-Brigada qo'lidagi hamma «Beton tagiga suradigan moy» skladga qaytariladi
 *   · «Mashina 468 — Mikser» kabi raqamli nomlar → o'sha raqamli transport (haydovchisi nomida ko'rinadi)
 *   · «BRU (umumiy)» o'rnida qoladi — ekranda «Komanda» deb BRU'lar qatorida turadi
 *
 *   ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx scripts/oluvchilarni-ulash.ts       reja (ulanish read-only)
 *   ... --yes --expect <yozuvlar soni>                                                         yozish (oldin pg_dump!)
 *
 * Miqdor, sana, narx va hujjat raqami o'zgarmaydi: sklad qoldig'i va PNL ko'chirishdan o'zgarmaydi. Faqat moy qaytishi bugungi sana
 * bilan yangi yozuv — sklad qoldig'i oshadi, bugungi oy sarfi kamayadi. Hammasi bitta tranzaksiyada, AuditLog bilan.
 */
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as KeyMod from "@/lib/hr/name-key";
import type * as TargetMod from "@/lib/issue-target";

/** Skript /tmp dan ham ishlaydi (-prod.sh): modullar joriy relizdan olinadi */
const ROOT = process.env.INSOF_ROOT || process.cwd();

/** Oluvchi nomi (nameKey) → brigada. Brigada nomi aynan shunday bo'lmasa raqami bo'yicha topiladi («BRU 3 Begzod» → BRU-3). */
const MAP: Record<string, string> = {
  "bru 1": "BRU-1", "bru 2": "BRU-2", "bru 3": "BRU-3",
  "bru xusan": "BRU-1", "xusan bru": "BRU-1", "bru husan": "BRU-1", "husan bru": "BRU-1",
  "bru toxir": "BRU-2", "toxir bru": "BRU-2", "bru tohir": "BRU-2", "tohir bru": "BRU-2",
  "bru begzod": "BRU-3", "begzod bru": "BRU-3", "bru bekzod": "BRU-3", "bekzod bru": "BRU-3",
  "brigadalar umumiy": "4-Brigada", "brigada umumiy": "4-Brigada",
};
/** Raqamsiz BRU kartasi («BEGZOD AKA JBI») — egasining ismi bo'yicha */
const OWNER: Record<string, RegExp> = { "BRU-1": /\b[xh]usan\b/, "BRU-2": /\bto[xh]ir\b/, "BRU-3": /\bbe[gk]zod\b/ };
const COMMON = new Set(["brigadalar umumiy", "brigada umumiy"]);
const OIL = "beton tagiga suradigan moy";
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? null; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;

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
  const { auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { lockStock } = (await import(join(ROOT, "src/lib/stock-lock"))) as typeof LockMod;
  const { nameKey } = (await import(join(ROOT, "src/lib/hr/name-key"))) as typeof KeyMod;
  const { plateNums, vehicleByNumber } = (await import(join(ROOT, "src/lib/issue-target"))) as typeof TargetMod;
  type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
  type To = { kind: "b" | "v"; id: string; name: string };

  const collect = async (tx: Tx) => {
    const everyBrigade = await tx.brigade.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true, isBru: true } });
    const brigades = everyBrigade.filter((b) => b.isActive);
    /** «BRU-3», «BRU 3 Begzod», «3-BRU» → "bru 3"; «4-Brigada», «Brigada 4 Ismoil» → "brigada 4" */
    const numOf = (b: { name: string; isBru: boolean }) => {
      const n = nameKey(b.name).match(/\d+/g) ?? [];
      return n.length === 1 ? `${b.isBru ? "bru" : "brigada"} ${n[0]}` : null;
    };
    const vehicles = await tx.vehicle.findMany({ where: { external: false }, select: { id: true, plate: true, drivers: { where: { isActive: true }, select: { fullName: true } } } });
    const brigade = (name: string): To => {
      const exact = brigades.filter((b) => nameKey(b.name) === nameKey(name));
      const want = numOf({ name, isBru: name.startsWith("BRU") });
      const byNum = brigades.filter((b) => numOf(b) === want);
      const hits = exact.length ? exact : byNum.length ? byNum : brigades.filter((b) => b.isBru && OWNER[name]?.test(nameKey(b.name)));
      if (hits.length !== 1) throw new Error(`«${name}» uchun faol brigada ${hits.length} ta topildi — bitta bo'lishi kerak. Hech narsa o'zgarmadi.\nBrigadalar: ${everyBrigade.map((b) => `«${b.name}»${b.isBru ? " [BRU]" : ""}${b.isActive ? "" : " (nofaol)"}`).join(", ")}`);
      return { kind: "b", id: hits[0]!.id, name: hits[0]!.name };
    };
    const target = (name: string): To | null => {
      const k = nameKey(name), n = /^brigada (\d+)( |$)/.exec(k)?.[1];
      if (MAP[k]) return brigade(MAP[k]);
      if (n) return brigade(`${n}-Brigada`);
      const v = vehicleByNumber(vehicles, name);
      return v ? { kind: "v", id: v.id, name: [v.plate, ...v.drivers.map((d) => d.fullName)].join(" · ") } : null;
    };
    const movesOf = (id: string) => tx.stockMove.findMany({
      where: { recipientId: id }, orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      select: { id: true, type: true, date: true, createdAt: true, warehouseId: true, materialId: true, brigadeId: true, vehicleId: true, employeeId: true, qty: true, unitCost: true, note: true, createdById: true, material: { select: { name: true, unit: true } } },
    });
    const plan: { r: { id: string; name: string; isActive: boolean }; to: To; moves: Awaited<ReturnType<typeof movesOf>>; receipts: { id: string }[] }[] = [];
    const unmatched: string[] = [], stay: string[] = [];
    for (const r of await tx.stockRecipient.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true } })) {
      const to = target(r.name);
      if (!to) {
        if (r.isActive) (plateNums(r.name).length ? unmatched : stay).push(r.name);
        continue;
      }
      const moves = await movesOf(r.id);
      const odd = moves.filter((m) => m.type !== "ISSUE" || !m.materialId || m.brigadeId || m.vehicleId || m.employeeId);
      if (odd.length) throw new Error(`«${r.name}»: ${odd.length} ta yozuv oddiy xomashyo chiqimi emas — qo'lda ko'rish kerak, hech narsa o'zgarmadi`);
      const receipts = to.kind === "b" ? await tx.goodsReceipt.findMany({ where: { autoIssueToId: r.id }, select: { id: true } }) : [];
      if (r.isActive || moves.length || receipts.length) plan.push({ r, to, moves, receipts });
    }
    return { plan, unmatched, stay, closed: await tx.periodClose.findMany({ select: { section: true, month: true } }) };
  };
  type Data = Awaited<ReturnType<typeof collect>>;

  /** Moy: 4-Brigada qo'lida (o'tkazilgandan keyin) qolgani, brigadaga berilgan o'rtacha narxda. `incoming` — rejada hali o'tmagan yozuvlar. */
  const oilOf = async (tx: Tx, d: Data, incoming: boolean) => {
    const common = d.plan.filter((p) => COMMON.has(nameKey(p.r.name)));
    if (!common.length) return null;
    const mats = (await tx.material.findMany({ select: { id: true, name: true, unit: true } })).filter((m) => nameKey(m.name) === nameKey(OIL));
    if (mats.length !== 1) throw new Error(`«${OIL}» nomli xomashyo ${mats.length} ta — bitta bo'lishi kerak`);
    const mat = mats[0]!, to = common[0]!.to;
    const own = await tx.brigadeMove.findMany({ where: { brigadeId: to.id, materialId: mat.id }, select: { type: true, qty: true, unitCost: true } });
    const add = incoming ? d.plan.filter((p) => p.to.id === to.id).flatMap((p) => p.moves).filter((m) => m.materialId === mat.id).map((m) => ({ type: "ISSUE" as const, qty: m.qty.negated(), unitCost: m.unitCost })) : [];
    const all = [...own, ...add], qty = r3(all.reduce((n, m) => n + Number(m.qty), 0));
    const given = all.filter((m) => m.type === "ISSUE" && m.unitCost != null), gq = given.reduce((n, m) => n + Number(m.qty), 0);
    const cost = gq > 0 ? Math.round((given.reduce((n, m) => n + Number(m.qty) * Number(m.unitCost), 0) / gq) * 100) / 100 : null;
    const from = common.flatMap((p) => p.moves).filter((m) => m.materialId === mat.id).at(-1)?.warehouseId;
    return qty > 0 && from ? { mat, to, qty, cost, before: r3(own.reduce((n, m) => n + Number(m.qty), 0)), warehouseId: from } : null;
  };
  type Oil = Awaited<ReturnType<typeof oilOf>>;
  const total = (d: Data) => d.plan.reduce((n, p) => n + p.moves.length, 0);
  const report = (d: Data, oil: Oil) => {
    for (const p of d.plan) {
      console.log(`\n${p.r.name}${p.r.isActive ? "" : " (nofaol)"} → ${p.to.name}: ${p.moves.length} yozuv${p.receipts.length ? `, ${p.receipts.length} kirim` : ""}`);
      if (p.to.kind === "v") continue;
      const by = new Map<string, number>();
      for (const m of p.moves) { const k = `${m.material!.name}, ${m.material!.unit}`; by.set(k, r3((by.get(k) ?? 0) - Number(m.qty))); }
      for (const [k, q] of by) console.log(`   ${k}: ${q}`);
    }
    if (oil) console.log(`\nSkladga qaytadi: ${oil.mat.name} ${oil.qty} ${oil.mat.unit} (shundan 4-Brigadaning o'zida oldin ${oil.before}), narxi ${oil.cost ?? "yo'q"}, jami ${Math.round(oil.qty * (oil.cost ?? 0))} so'm`);
    if (d.unmatched.length) console.log(`\nRaqami bor, lekin mashinasi topilmadi (tegilmaydi): ${d.unmatched.join("; ")}`);
    console.log(`\nO'rnida qoladi: ${d.stay.join("; ")}`);
    if (d.closed.length) console.log(`\nYopilgan oylar: ${d.closed.map((c) => `${c.month} (${c.section})`).join(", ")} — shu oylarda yozuv bo'lsa yozish rad etiladi`);
    console.log(`\nJami: ${d.plan.length} oluvchi, ${total(d)} yozuv.`);
  };

  if (!yes) {
    const [d, oil] = await db.$transaction(async (tx) => { const d = await collect(tx); return [d, await oilOf(tx, d, true)] as const; }, { timeout: 60_000 });
    report(d, oil);
    console.log(d.plan.length ? `Reja, hech narsa o'zgarmadi. Yozish uchun: --yes --expect ${total(d)}` : "O'tkaziladigan oluvchi yo'q.");
    return db.$disconnect();
  }
  const expect = Number(arg("expect") ?? NaN);
  if (!Number.isInteger(expect)) throw new Error("--expect <rejadagi yozuvlar soni> ham bering");
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Faol direktor topilmadi (AuditLog uchun)");
  const via = "scripts/oluvchilarni-ulash.ts";
  const [d, oil] = await db.$transaction(async (tx) => {
    await lockStock(tx);
    const d = await collect(tx);
    if (total(d) !== expect) throw new Error(`Yozuvlar soni ${total(d)}, --expect ${expect} — baza o'zgargan. Rejani qayta chiqaring`);
    for (const { r, to, moves, receipts } of d.plan) {
      const ids = moves.map((m) => m.id);
      const data = to.kind === "b" ? { type: "BRIGADE_ISSUE" as const, brigadeId: to.id, recipientId: null } : { vehicleId: to.id, recipientId: null };
      const u = await tx.stockMove.updateMany({ where: { id: { in: ids }, type: "ISSUE", recipientId: r.id }, data });
      if (u.count !== ids.length) throw new Error(`«${r.name}»: ${u.count} / ${ids.length} yozuv o'tdi — bekor qilindi`);
      // Bekor qilish yozuvi (musbat qty) ham xuddi shunday: brigadada manfiy ISSUE (`lib/stock-issue.ts` stornosi kabi)
      if (to.kind === "b") await tx.brigadeMove.createMany({ data: moves.map((m) => ({
        type: "ISSUE" as const, brigadeId: to.id, materialId: m.materialId!, qty: m.qty.negated(), unitCost: m.unitCost, date: m.date, createdAt: m.createdAt,
        refType: "StockMove", refId: m.id, note: m.note, createdById: m.createdById,
      })) });
      await auditMany(tx, admin.id, "UPDATE", "StockMove", ids.map((id) => ({ id, before: { type: "ISSUE", recipientId: r.id, recipient: r.name }, after: { ...data, to: to.name, via } })));
      if (receipts.length) {
        await tx.goodsReceipt.updateMany({ where: { id: { in: receipts.map((x) => x.id) } }, data: { autoIssueToId: null, autoIssueBrigadeId: to.id } });
        await auditMany(tx, admin.id, "UPDATE", "GoodsReceipt", receipts.map((x) => ({ id: x.id, before: { autoIssueToId: r.id }, after: { autoIssueToId: null, autoIssueBrigadeId: to.id, via } })));
      }
      await tx.stockRecipient.update({ where: { id: r.id }, data: { isActive: false } });
      await auditMany(tx, admin.id, "STATUS_CHANGE", "StockRecipient", [{ id: r.id, before: { isActive: r.isActive }, after: { isActive: false, to: to.name, via } }]);
      if (to.kind !== "b") continue;
      // Eski nom Excel'da yozilsa ham shu brigadaga tushsin
      const k = nameKey(r.name), cur = await tx.brigade.findUniqueOrThrow({ where: { id: to.id }, select: { aliases: true } });
      if (k !== nameKey(to.name) && !cur.aliases.includes(k)) {
        await tx.brigade.update({ where: { id: to.id }, data: { aliases: [...cur.aliases, k] } });
        await auditMany(tx, admin.id, "UPDATE", "Brigade", [{ id: to.id, before: { aliases: cur.aliases }, after: { aliases: [...cur.aliases, k], via } }]);
      }
    }
    const oil = await oilOf(tx, d, false);
    if (oil) {
      const move = await tx.stockMove.create({ data: {
        type: "BRIGADE_RETURN", warehouseId: oil.warehouseId, materialId: oil.mat.id, brigadeId: oil.to.id, qty: oil.qty, unitCost: oil.cost,
        refType: "Brigade", refId: oil.to.id, note: `${oil.to.name} brigadasidan qaytdi`, createdById: admin.id,
      } });
      await tx.brigadeMove.create({ data: { type: "RETURN", brigadeId: oil.to.id, materialId: oil.mat.id, qty: -oil.qty, unitCost: oil.cost, refType: "StockMove", refId: move.id, createdById: admin.id } });
      await auditMany(tx, admin.id, "CREATE", "BrigadeMove", [{ id: oil.to.id, after: { brigade: oil.to.name, returned: [{ materialId: oil.mat.id, qty: oil.qty }], stockMoveId: move.id, via } }]);
    }
    return [d, oil] as const;
  }, { timeout: 180_000, maxWait: 30_000 });
  report(d, oil);
  console.log("Yozildi.");
  await db.$disconnect();
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(/INSOF_PERIOD_CLOSED/.test(m) ? `Yozuvlar yopilgan oyga tegishli — hech narsa o'zgarmadi. Avval oyni ochish kerak.\n${m.slice(-200)}` : m);
  process.exit(1);
});
