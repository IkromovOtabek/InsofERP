/**
 * QA (C) — BRU: jamoadagi oylikchining oyligi sdelkachi pulidan ayiriladi (`lib/hr/bru-wages.ts`, 2026-12 dan):
 * varaq, vedomost, Tabel «Hisob» va Oylik varaqlari bir xil; oylikchi faqat oyligini oladi; yetmasa sdelkachiga 0;
 * sdelkachisiz BRU, oddiy brigada va eski oy — eskicha.
 *   npx tsx scripts/qa/c-bru-oylikchi.ts   (server kerak emas, baza insof_test…)
 */
import { check, done, section } from "./c-lib";
import { PrismaClient } from "@/generated/prisma";
import { calculate } from "@/lib/hr/payroll";
import { brigadeSheetPay } from "@/lib/hr/brigade-sheet";
import { tabelExtras } from "@/lib/hr/tabel-earnings";
import { calcBrigadeSheet } from "@/lib/hr/brigade-calc";
import { bruTeams } from "@/lib/hr/bru-wages";
import { erpWorkbook } from "@/lib/hr/erp-workbook";

const db = new PrismaClient();
const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const M = "2026-12", OLD = "2026-11";

async function main() {
  section("Formula");
  const f = (wages: number, hasPiece = true, piece = ["h"]) => calcBrigadeSheet({ days: 2, hours: { h: [8, 8], y: [8, 8] }, lines: [{ name: "B", rate: 9_000_000, qty: [1, 1] }], brak: 100_000, bru: { piece, hasPiece, wages } });
  let c = f(5_000_000);
  check("18 mln − 5 mln = 13 mln, oylikchiga ulush va brak yo'q", c.emp.h!.amount === 13_000_000 && c.emp.h!.brak === 100_000 && c.emp.y!.amount === 0 && c.emp.y!.brak === 0, c.emp);
  c = f(20_000_000);
  check("yetmasa: sdelkachiga 0, 2 mln yetmadi", c.emp.h!.amount === 0 && c.total.short === 2_000_000, c.total);
  c = f(5_000_000, false, []);
  check("sdelkachi yo'q — eskicha bo'linadi", c.total.wages === null && c.emp.h!.amount === 9_000_000 && c.emp.y!.amount === 9_000_000, c.emp);
  c = calcBrigadeSheet({ days: 1, hours: { a: [6], b: [2], y: [8] }, lines: [{ name: "B", rate: 18_000_000, qty: [1] }], brak: 0, bru: { piece: ["a", "b"], hasPiece: true, wages: 2_000_000 } });
  check("ikki sdelkachi: qolgani soatga qarab (12 va 4 mln)", c.emp.a!.amount === 12_000_000 && c.emp.b!.amount === 4_000_000, c.emp);

  const tag = Date.now() % 1_000_000;
  const mk = (isBru: boolean) => db.brigade.create({ data: { name: `QA BRU ${tag}${isBru ? "" : " oddiy"}`, isBru } });
  const bru = await mk(true), plain = await mk(false);
  const emp = (n: string, payType: "PIECE" | "DAILY", brigadeId: string, docOnly = false) => db.employee.create({ data: { fullName: `QA ${n} ${tag}`, position: "Operator", payType, tariffRate: payType === "DAILY" ? 500_000 : 0, brigadeId, docOnly, hiredAt: at("2020-01-01") } });
  const H = await emp("Sdelkachi", "PIECE", bru.id), Y = await emp("Oylikchi", "DAILY", bru.id), D = await emp("Hujjat", "DAILY", bru.id, true);
  const P = await emp("Oddiy sdelka", "PIECE", plain.id), Q = await emp("Oddiy oylik", "DAILY", plain.id);
  const ids = [H.id, Y.id, D.id, P.id, Q.id], bids = [bru.id, plain.id];
  try {
    for (const m of [M, OLD]) for (const b of bids) {
      await db.brigadeMonth.create({ data: { brigadeId: b, month: m, lines: [{ name: "QA beton", rate: 100_000, productId: null }] } });
      await db.brigadeOutput.create({ data: { brigadeId: b, line: "QA beton", date: at(`${m}-03`), qty: 100 } });
      for (const e of b === bru.id ? [H, Y] : [P, Q]) await db.brigadeHours.create({ data: { brigadeId: b, employeeId: e.id, date: at(`${m}-03`), hours: 8 } });
    }
    // Oylikchilar: 3 va 4 — ish kuni, 6-dekabr — yakshanba (oddiy kun kabi, 1 kunlik)
    for (const e of [Y, D, Q]) for (const iso of [`${OLD}-03`, `${OLD}-04`, `${M}-03`, `${M}-04`, `${M}-06`]) await db.attendance.create({ data: { employeeId: e.id, date: at(iso), status: "PRESENT", hours: 8 } });

    section("Dekabr — BRU");
    const team = (await bruTeams(M, `${M}-31`, [bru.id])).get(bru.id)!;
    check("oylikchi 2 ish kuni + yakshanba 1x = 3 × 500 000; «hujjat uchun» xodim kirmaydi", team.hasPiece && team.wages.length === 1 && team.wages[0]!.amount === 1_500_000, team);
    const lines = await calculate(M, "FINAL", { employeeIds: ids });
    const l = (id: string) => lines.find((x) => x.employeeId === id)!;
    check("vedomost: sdelkachi 10 mln − 1,5 mln = 8,5 mln", l(H.id).base === 8_500_000, l(H.id).base);
    check("vedomost: oylikchi faqat oyligi, ayirilgan summa bilan teng", l(Y.id).base === 1_500_000 && l(Y.id).base === team.wages[0]!.amount, l(Y.id).base);
    const it = l(H.id).breakdown.sheets?.[0];
    check("izohda ishlagani va ayirilgani", it?.raw === 10_000_000 && it?.cut === 1_500_000, it);
    check("Tabel «Hisob» ham 8,5 mln", (await tabelExtras(M))[H.id]?.sheet === 8_500_000);
    const half = await brigadeSheetPay(M, `${M}-03`, { final: false });
    check("avans davri (3-kungacha): faqat 1 kunlik oylik ayiriladi", half.byEmp.get(H.id)?.[0]?.amount === 9_500_000, half.byEmp.get(H.id));
    const wb = await erpWorkbook(M);
    const cells = JSON.stringify(wb.find((s) => s.name.startsWith(`QA BRU ${tag}`) && !/tabel|oddiy/.test(s.name))?.data ?? null);
    check("Oylik varaqlarida «Sdelkachiga» 8,5 mln", cells.includes("Sdelkachiga") && cells.includes("8500000"), wb.map((s) => s.name).filter((n) => n.includes("QA")));

    section("O'zgarmasligi kerak bo'lganlar");
    check("oddiy brigada: ulush teng yarim, oylikchi oylik + ulush", l(P.id).base === 5_000_000 && l(Q.id).base === 6_500_000, [l(P.id).base, l(Q.id).base]);
    const old = await calculate(OLD, "FINAL", { employeeIds: ids });
    const o = (id: string) => old.find((x) => x.employeeId === id)!.base;
    check("noyabr eskicha: fond uch kishiga (davomatli hujjat xodimi ham), oylikchi oylik + ulush", o(H.id) === 3_330_000 && o(Y.id) === 4_330_000, [o(H.id), o(Y.id)]);
    await db.brigadeOutput.updateMany({ where: { brigadeId: bru.id, date: at(`${M}-03`) }, data: { qty: 10 } });
    const poor = (await calculate(M, "FINAL", { employeeIds: ids })).find((x) => x.employeeId === H.id)!;
    check("BRU puli 1 mln — sdelkachiga 0 va ogohlantirish", poor.base === 0 && poor.breakdown.warnings.some((w) => w.includes("yetmadi")) && !poor.breakdown.warnings.some((w) => w.includes("soati yo'q")), poor.breakdown.warnings);
    await db.employee.update({ where: { id: H.id }, data: { payType: "DAILY", tariffRate: 0 } });
    await db.brigadeOutput.updateMany({ where: { brigadeId: bru.id, date: at(`${M}-03`) }, data: { qty: 100 } });
    const none = await calculate(M, "FINAL", { employeeIds: ids });
    check("hammasi oylikda — eskicha (karta o'zgarmaguncha hech narsa o'zgarmaydi)", none.find((x) => x.employeeId === H.id)!.base === 3_330_000 && none.find((x) => x.employeeId === Y.id)!.base === 4_830_000);
  } finally {
    await db.attendance.deleteMany({ where: { employeeId: { in: ids } } });
    await db.brigadeHours.deleteMany({ where: { brigadeId: { in: bids } } });
    await db.brigadeOutput.deleteMany({ where: { brigadeId: { in: bids } } });
    await db.brigadeMonth.deleteMany({ where: { brigadeId: { in: bids } } });
    await db.employee.deleteMany({ where: { id: { in: ids } } });
    await db.brigade.deleteMany({ where: { id: { in: bids } } });
  }
}

main().catch((x) => { check("skript xatosiz tugadi", false, String(x?.stack ?? x)); }).finally(async () => { await db.$disconnect(); done(); });
