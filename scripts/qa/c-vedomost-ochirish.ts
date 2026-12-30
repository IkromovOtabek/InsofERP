/**
 * QA (C) — bekor qilingan vedomostni o'chirish (`deleteRun`) va «Faqat reys haqi» (PayType TRIP):
 *   · faqat direktor, faqat CANCELLED, to'lov yozuvi bo'lsa rad; qatorlari ham ketadi, AuditLog'da nusxasi qoladi;
 *   · o'chirilgandan keyin yangi vedomost raqami mavjud raqam bilan to'qnashmaydi;
 *   · TRIP: davomati va stavkasi bo'lsa ham oylik 0, ogohlantirishsiz.
 *   · soati bor a'zoni brigadadan faqat direktor chiqaradi (chiqarish soatni ham o'chiradi).
 *   npx tsx scripts/qa/c-vedomost-ochirish.ts   (server kerak emas, baza insof_test…)
 */
import { check, done, section } from "./c-lib";
import { PrismaClient } from "@/generated/prisma";
import { calculate, calculateRun, cancelRun, deleteRun } from "@/lib/hr/payroll";
import { removeFromGroup, tabelMonth } from "@/lib/hr/tabel";
import { canMarkAttendance } from "@/lib/hr/face-only";

const db = new PrismaClient();
const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const M = "2024-02", OPEN = "2024-03"; // boshqa testlar tegmaydigan oylar

async function main() {
  const tag = Date.now() % 1_000_000;
  const [dir, hr] = await Promise.all(["test.direktor", "test.kadr"].map((login) => db.user.findUniqueOrThrow({ where: { login } })));
  const del = async (...a: Parameters<typeof deleteRun>): Promise<{ error?: string; note?: string }> => deleteRun(...a);
  const boss = { userId: dir!.id, role: dir!.role }, kadr = { userId: hr!.id, role: hr!.role };
  const emp = (n: string, payType: "DAILY" | "TRIP") => db.employee.create({ data: { fullName: `QA ${n} ${tag}`, position: "Haydovchi", payType, tariffRate: 200_000, hiredAt: at("2020-01-01") } });
  const T = await emp("Reysli", "TRIP"), D = await emp("Kunbay", "DAILY");
  const ids = [T.id, D.id];
  let brId = "";
  try {
    for (const id of ids) for (const d of ["05", "06"]) await db.attendance.create({ data: { employeeId: id, date: at(`${M}-${d}`), status: "PRESENT", hours: 8 } });

    section("Faqat reys haqi (TRIP)");
    const lines = await calculate(M, "FINAL", { employeeIds: ids });
    const t = lines.find((l) => l.employeeId === T.id), d = lines.find((l) => l.employeeId === D.id);
    check("kunbay 2 × 200 000 (nazorat)", d?.base === 400_000, d?.base);
    check("TRIP: 2 kun kelgan, stavkasi bor — oylik 0, qo'lga 0", !t || (t.base === 0 && t.gross === 0 && t.net === 0), t);
    check("TRIP: ogohlantirish yo'q", !t || t.breakdown.warnings.length === 0, t?.breakdown.warnings);
    const row = (await tabelMonth(M, "all")).rows.find((r) => r.id === T.id);
    check("Tabel: stavka 0 — «Hisob» 0", row?.rate === 0, row);

    section("Vedomostni o'chirish");
    const a = await calculateRun(M, "FINAL", boss);
    const A = a.id!;
    const first = await db.payrollRun.findUniqueOrThrow({ where: { id: A }, include: { _count: { select: { lines: true } } } });
    check(`qoralama hisoblandi: ${first.docNo}, ${first._count.lines} qator`, first.status === "DRAFT" && first._count.lines > 0, a);
    let r: { error?: string; note?: string } = await del(A, boss);
    check("bekor qilinmagan vedomost o'chmaydi", !!r.error && !!(await db.payrollRun.findUnique({ where: { id: A } })), r);
    await cancelRun(A, "QA bekor", boss);
    const b = await calculateRun(M, "FINAL", boss);
    const second = await db.payrollRun.findUniqueOrThrow({ where: { id: b.id! } });
    check(`bekor qilingandan keyin yangi raqam: ${second.docNo}`, second.docNo !== first.docNo, b);
    r = await del(A, kadr);
    check("otdel kadr o'chira olmaydi", /direktor/.test(r.error ?? "") && !!(await db.payrollRun.findUnique({ where: { id: A } })), r);
    const line = await db.payrollLine.findFirstOrThrow({ where: { runId: A } });
    await db.payrollLine.update({ where: { id: line.id }, data: { paid: 1000 } });
    r = await del(A, boss);
    check("to'lov yozuvi bor vedomost o'chmaydi", /to'lov/.test(r.error ?? "") && !!(await db.payrollRun.findUnique({ where: { id: A } })), r);
    await db.payrollLine.update({ where: { id: line.id }, data: { paid: 0 } });
    r = await del(A, boss);
    check("direktor o'chirdi: vedomost va qatorlari yo'q", !r.error && !(await db.payrollRun.findUnique({ where: { id: A } })) && (await db.payrollLine.count({ where: { runId: A } })) === 0, r);
    const log = await db.auditLog.findFirst({ where: { entity: "PayrollRun", entityId: A, action: "DELETE" } });
    check("AuditLog'da kim va nima o'chirgani qoldi", log?.userId === dir!.id && JSON.stringify(log).includes(first.docNo), log);
    r = await del(A, boss);
    check("qayta bosilsa — tushunarli xato", !!r.error, r);
    await cancelRun(b.id!, "QA bekor 2", boss);
    const c = await calculateRun(M, "FINAL", boss);
    const third = c.id ? await db.payrollRun.findUnique({ where: { id: c.id } }) : null;
    check(`o'chirilgandan keyingi raqam to'qnashmaydi: ${third?.docNo}`, !!third && third.docNo !== second.docNo, c);

    section("Davomat huquqi");
    const roles = (await db.user.findMany({ distinct: ["role"], select: { role: true } })).map((u) => u.role);
    const can = roles.filter((role) => canMarkAttendance({ role }));
    check(`qo'lda faqat direktor (${can.join()})`, can.every((x) => x === "DIRECTOR" || x === "SUPERADMIN") && can.includes("DIRECTOR"), can);

    section("Brigadadan chiqarish soatni aylanma yo'l bilan o'chirmasin");
    const br = await db.brigade.create({ data: { name: `QA Brigada ${tag}` } });
    brId = br.id;
    await db.employee.update({ where: { id: D.id }, data: { brigadeId: br.id } });
    await db.brigadeHours.create({ data: { brigadeId: br.id, employeeId: D.id, date: at(`${OPEN}-05`), hours: 8 } });
    let g = await removeFromGroup(kadr, OPEN, D.id, `b:${br.id}`, canMarkAttendance(kadr));
    check("soati bor a'zoni direktor bo'lmagan chiqara olmaydi", /direktor/.test(g.error ?? "") && (await db.brigadeHours.count({ where: { brigadeId: br.id } })) === 1, g);
    g = await removeFromGroup(boss, OPEN, D.id, `b:${br.id}`, canMarkAttendance(boss));
    check("direktor chiqaradi", !g.error && (await db.brigadeHours.count({ where: { brigadeId: br.id } })) === 0, g);
  } finally {
    if (brId) { await db.brigadeHours.deleteMany({ where: { brigadeId: brId } }); await db.employee.updateMany({ where: { brigadeId: brId }, data: { brigadeId: null } }); await db.brigade.delete({ where: { id: brId } }); }
    await db.payrollRun.deleteMany({ where: { month: M } });
    await db.attendance.deleteMany({ where: { employeeId: { in: ids } } });
    await db.employee.deleteMany({ where: { id: { in: ids } } });
  }
}

main().catch((x) => { check("skript xatosiz tugadi", false, String(x?.stack ?? x)); }).finally(async () => { await db.$disconnect(); done(); });
