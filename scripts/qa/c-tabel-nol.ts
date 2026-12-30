/**
 * QA (C) — tabelda «0»: Face ID / kelish vaqti bilan belgilangan kun ish kuni hisoblanmaydi (kadr va vaqt davomatda qoladi),
 * vedomost va KPI ham shuni ko'radi; katak tozalansa davomatdagi soat qaytadi; belgisiz kunda «0» — tozalash.
 *   npx tsx scripts/qa/c-tabel-nol.ts   (server kerak emas, baza insof_test…)
 */
import { check, done, section } from "./c-lib";
import { PrismaClient } from "@/generated/prisma";
import { saveTabel, tabelMonth } from "@/lib/hr/tabel";
import { calculate } from "@/lib/hr/payroll";

const db = new PrismaClient();
const MONTH = "2020-02"; // 3–7-fevral — dush–juma
const at = (d: number) => new Date(`${MONTH}-${String(d).padStart(2, "0")}T00:00:00.000Z`);

async function main() {
  const dir = await db.user.findUniqueOrThrow({ where: { login: "test.direktor" } });
  const who = { userId: dir.id };
  const e = await db.employee.create({ data: { fullName: "QA Tabel Nol", position: "Ishchi", payType: "DAILY", tariffRate: 100000, hiredAt: new Date("2020-01-01T00:00:00Z") } });
  const row = (d: number) => db.attendance.findUnique({ where: { employeeId_date: { employeeId: e.id, date: at(d) } } });
  const cell = async (d: number) => (await tabelMonth(MONTH, "all")).rows.find((r) => r.id === e.id)?.cells[d];
  const line = async () => (await calculate(MONTH, "FINAL", { employeeIds: [e.id] }))[0]!;
  try {
    for (const d of [3, 4]) await db.attendance.create({ data: { employeeId: e.id, date: at(d), status: "PRESENT", checkIn: "09:00", checkOut: "17:00", lateMinutes: 60, source: "FACE_ID", faceVerifiedAt: new Date() } });
    section("Tabelda «0»");
    const before = await line();
    check("oldin: 2 kun", before.workedDays === 2 && Number(before.base) === 200000, { days: before.workedDays, base: before.base });

    let r = await saveTabel(who, MONTH, [{ employeeId: e.id, day: 4, value: "0" }]);
    let a = await row(4);
    check("Face ID kuniga 0 saqlandi", r.saved === 1 && !r.skipped.length && a?.hours != null && Number(a.hours) === 0, { r, h: a?.hours });
    check("kelgan vaqti va Face ID belgisi qoldi", a?.checkIn === "09:00" && a.source === "FACE_ID" && !!a.faceVerifiedAt, a);
    check("jadvalda «0» ko'rinadi (qo'lda)", (await cell(4))?.v === "0" && !(await cell(4))?.auto, await cell(4));
    const after = await line();
    check("vedomost: ish kuni 1 taga kamaydi", after.workedDays === 1 && Number(after.base) === 100000, { days: after.workedDays, base: after.base });
    check("daqiqa ham kamaydi", after.workedMinutes < before.workedMinutes, [before.workedMinutes, after.workedMinutes]);

    r = await saveTabel(who, MONTH, [{ employeeId: e.id, day: 4, value: "" }]);
    a = await row(4);
    check("tozalansa davomatdagi soat qaytadi", a?.hours == null && !!(await cell(4))?.auto && (await line()).workedDays === 2, await cell(4));

    await saveTabel(who, MONTH, [{ employeeId: e.id, day: 5, value: "8" }]);
    await saveTabel(who, MONTH, [{ employeeId: e.id, day: 5, value: "0" }, { employeeId: e.id, day: 6, value: "0" }]);
    check("qo'lda yozilgan / bo'sh kunda 0 — yozuv qolmaydi", !(await row(5)) && !(await row(6)));
  } finally {
    await db.attendance.deleteMany({ where: { employeeId: e.id } });
    await db.employee.delete({ where: { id: e.id } });
  }
}

main().catch((x) => { check("skript xatosiz tugadi", false, String(x?.stack ?? x)); }).finally(async () => { await db.$disconnect(); done(); });
