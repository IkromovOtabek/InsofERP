/**
 * Kassadagi «Oylik hisobidan avans/qarz» yozuvlarini xodimga bog'lash — bir martalik tozalash (2026-12-07 sverkasi).
 * Kassa jurnali Excel importida xodim tanlanmagan (ism faqat Kontragent / izohda) — bunday yozuv Ish haqi → Ushlanmalar →
 * «Oylikdan qarz» ga tushmaydi (`lib/hr/deductions.ts` → staffCashFor faqat `employeeId` bo'yicha oladi), vedomost ushlamaydi.
 * Ism bo'yicha qoida importdagi bilan bir xil — `lib/hr/employee-match.ts`: faqat «aniq» moslar bog'lanadi.
 *
 *   ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx scripts/xodim-kassa-boglash.ts            (faqat ro'yxat)
 *   ... --yes                       — aniq moslarni yozish
 *   ... --map fayl.json             — qo'lda tanlov: { "<cashTxId>": "<employeeId>" | "skip" } (taxminiy/topilmaganlar uchun)
 *
 * Tegilmaydi: bekor qilingan, nasiyali (EmployeeDebt), brigada/komanda/mijoz/yetkazuvchiga bog'langan yozuvlar.
 * Har o'zgarish AuditLog'ga UPDATE bo'lib yoziladi; yangilash shartli (oraliqda qo'lda bog'langan bo'lsa — tegilmaydi).
 * Oldin pg_dump zaxira oling.
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "./env";
loadEnv();

async function main() {
  const { db } = await import("@/lib/db");
  const { auditMany } = await import("@/lib/audit");
  const { isStaffSettle } = await import("@/lib/cash-categories");
  const { loadEmployeeIndex, matchEmployee } = await import("@/lib/hr/employee-match");
  const { dbLabel } = await import("./demo-guard");
  const confirmed = process.argv.includes("--yes");
  const mapArg = process.argv.indexOf("--map");
  const manual: Record<string, string> = mapArg > 0 ? JSON.parse(readFileSync(process.argv[mapArg + 1]!, "utf8")) : {};

  const [idx, txs, emps] = await Promise.all([
    loadEmployeeIndex(),
    db.cashTransaction.findMany({
      where: { cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, employeeId: null, brigadeId: null, teamId: null, customerId: null, supplierId: null, debt: { is: null } },
      orderBy: { date: "asc" },
      select: { id: true, date: true, type: true, amount: true, category: true, subCategory: true, counterparty: true, note: true },
    }),
    db.employee.findMany({ select: { id: true, fullName: true } }),
  ]);
  const empName = new Map(emps.map((e) => [e.id, e.fullName]));
  const staff = txs.filter((t) => isStaffSettle(t.category, t.subCategory));

  type Row = { tx: (typeof staff)[number]; employeeId: string | null; how: "aniq" | "qo'lda" | "taxminiy" | "topilmadi" | "o'tkazildi"; guess: string };
  const rows: Row[] = staff.map((t) => {
    const m = manual[t.id];
    if (m === "skip") return { tx: t, employeeId: null, how: "o'tkazildi", guess: "" };
    if (m) {
      if (!empName.has(m)) throw new Error(`--map: ${t.id} uchun xodim topilmadi (${m})`);
      return { tx: t, employeeId: m, how: "qo'lda", guess: empName.get(m)! };
    }
    const hit = matchEmployee(idx, t.counterparty, t.note);
    if (!hit) return { tx: t, employeeId: null, how: "topilmadi", guess: "" };
    return hit.sure ? { tx: t, employeeId: hit.id, how: "aniq", guess: hit.name } : { tx: t, employeeId: null, how: "taxminiy", guess: [hit.name, ...hit.others].join(" / ") };
  });

  const fmt = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 0 });
  const sum = (list: Row[]) => list.reduce((s, r) => s + (r.tx.type === "INCOME" ? -1 : 1) * Number(r.tx.amount), 0);
  console.log(`Baza: ${dbLabel()}. Xodimga bog'lanmagan «oylik hisobidan» yozuvlar: ${staff.length} (chiqim − qaytgan = ${fmt(sum(rows))})\n`);
  for (const how of ["aniq", "qo'lda", "taxminiy", "topilmadi", "o'tkazildi"] as const) {
    const list = rows.filter((r) => r.how === how);
    if (!list.length) continue;
    console.log(`── ${how}: ${list.length} ta, ${fmt(sum(list))}`);
    for (const r of list) {
      const t = r.tx;
      console.log(`  ${t.id}  ${t.date.toISOString().slice(0, 10)}  ${t.type === "INCOME" ? "+" : "-"}${fmt(Number(t.amount))}  «${t.counterparty ?? ""}» «${t.note ?? ""}»${r.guess ? `  → ${r.guess}` : ""}`);
    }
  }
  const todo = rows.filter((r) => r.employeeId);
  // Xodim bo'yicha yig'ma — Ushlanmalarda «Oylikdan qarz» ga shuncha qo'shiladi (oy — yozuv sanasi)
  const per = new Map<string, number>();
  for (const r of todo) per.set(`${empName.get(r.employeeId!)} · ${r.tx.date.toISOString().slice(0, 7)}`, (per.get(`${empName.get(r.employeeId!)} · ${r.tx.date.toISOString().slice(0, 7)}`) ?? 0) + (r.tx.type === "INCOME" ? -1 : 1) * Number(r.tx.amount));
  console.log(`\nBog'lanadi: ${todo.length} ta, ${fmt(sum(todo))}. Ushlanmalarga tushadigan (xodim · oy):`);
  for (const [k, v] of [...per.entries()].sort()) console.log(`  ${k}: ${fmt(v)}`);
  if (!todo.length) return;
  if (!confirmed) { console.log("\nYozish uchun --yes bilan qayta ishga tushiring."); return; }

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi — AuditLog uchun foydalanuvchi kerak");
  const done = await db.$transaction(async (tx) => {
    const changed: { id: string; before: unknown; after: unknown }[] = [];
    for (const r of todo) {
      const u = await tx.cashTransaction.updateMany({
        where: { id: r.tx.id, employeeId: null, brigadeId: null, teamId: null, customerId: null, supplierId: null, cancelledAt: null },
        data: { employeeId: r.employeeId },
      });
      if (u.count) changed.push({ id: r.tx.id, before: { employeeId: null }, after: { employeeId: r.employeeId, via: "xodim-kassa-boglash", how: r.how } });
    }
    await auditMany(tx, director.id, "UPDATE", "CashTransaction", changed);
    return changed.length;
  }, { timeout: 60_000 });
  console.log(`\nYozildi: ${done} ta yozuv xodimga bog'landi. Ish haqi → Ushlanmalar → «Oylikdan qarz» da ko'rinadi; noyabr vedomostini qayta hisoblang.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
