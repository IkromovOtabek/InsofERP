/**
 * QA (C) — nazorat agenti (`lib/data-issues`): qoidalar, takrorlanmaslik, javob tugmalari, ko'rish chegarasi, ertalabki xabar.
 * Server kerak emas; Telegram'ga murojaat yo'q. Hujjatlarga yozmasligi ham tekshiriladi.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_c npx tsx scripts/qa/c-farqlar.ts
 */
import { check, section, done } from "./c-lib";
import type { Role } from "@/generated/prisma";
import { db } from "@/lib/db";
import { answerIssue, syncIssues, undoAnswer, visibleIssues } from "@/lib/data-issues/sync";
import { sameCustomer } from "@/lib/data-issues/rules";
import { KINDS } from "@/lib/data-issues/kinds";
import { dataIssuesTick } from "@/lib/data-issues/watch";
import { SALES_CATEGORY } from "@/lib/cash-categories";

process.env.TELEGRAM_BOT_TOKEN = ""; // haqiqiy botga hech narsa ketmasin

async function main() {
  const tag = String(Date.now() % 1_000_000);
  await db.dataIssue.deleteMany({}); await db.dataIssueRun.deleteMany({}); // faqat agentning o'z jadvallari, test bazasi
  const user = (role: Role, n: string) => db.user.create({ data: { login: `qa.fq.${n}.${tag}`, passwordHash: "x", fullName: `QA ${n}`, role } });
  const [log1, log2, wh, dir] = await Promise.all([user("LOGISTICS", "log1"), user("LOGISTICS", "log2"), user("WAREHOUSE", "sklad"), user("DIRECTOR", "dir")]);
  const who = (u: { id: string; role: Role }) => ({ userId: u.id, role: u.role, perms: undefined });
  const now = new Date();

  const ttn = async (no: string, o: { qty?: number; price?: number; name?: string } = {}) => {
    const e = await db.realizationEntry.create({ data: { date: now, payGroup: "CASH", customerName: o.name ?? `QA mijoz ${tag}`, productName: "QA plita", groupName: "Plita", ttn: no, unit: "dona", qty: o.qty ?? 10, price: o.price ?? 100, createdById: log1.id } });
    const w = await db.waybill.create({ data: { no, date: now, status: "POSTED", customerName: `QA mijoz ${tag}`, payGroup: "CASH", createdById: log1.id, lines: { create: { pos: 0, productName: "QA plita", unit: "dona", qty: 10, price: 100, realizationEntryId: e.id } } } });
    return { e, w, key: `ttn:${w.id}` };
  };
  const get = (key: string) => db.dataIssue.findUnique({ where: { key } });

  section("1. Birinchi yugurish");
  const same = await ttn(`7${tag}1`), old = await ttn(`7${tag}2`, { price: 90 });
  await syncIssues({ now });
  check("mos hujjat — farq yo'q", !(await get(same.key)));
  const o1 = await get(old.key);
  check("narx farqi topildi", (o1?.diffs as { field: string; a: string; b: string }[])?.[0]?.field === "narx" && o1?.status === "OPEN", o1);
  check("eski farq xabarsiz yozildi", !!o1?.notifiedAt);
  check("mas'ul — tahrir yo'q bo'lsa TTN yozgan xodim", o1?.assigneeId === log1.id);

  section("2. Yangi farq, mas'ul, takror");
  const nw = await ttn(`7${tag}3`, { qty: 8 });
  await db.auditLog.create({ data: { userId: log2.id, action: "UPDATE", entity: "RealizationEntry", entityId: nw.e.id } });
  const docs = async () => JSON.stringify([await db.waybill.findMany({ where: { createdById: log1.id }, include: { lines: true }, orderBy: { id: "asc" } }), await db.realizationEntry.findMany({ where: { createdById: log1.id }, orderBy: { id: "asc" } })]);
  const before = await docs();
  const r2 = await syncIssues({ now }), r3 = await syncIssues({ now });
  check("bitta yangi", r2?.opened === 1, r2);
  check("ikkinchi yugurishda yangi yo'q", r3?.opened === 0 && r3.resolved === 0, r3);
  check("mas'ul — oxirgi tahrirlagan", (await get(nw.key))?.assigneeId === log2.id);
  check("yangi farq xabar kutadi", (await get(nw.key))?.notifiedAt === null);

  section("3. Ko'rish va javob");
  const n1 = (await get(nw.key))!;
  const sees = async (u: { id: string; role: Role }) => (await db.dataIssue.count({ where: { AND: [{ id: n1.id }, visibleIssues(who(u))] } })) === 1;
  check("egasi va direktor ko'radi", await sees(log2) && await sees(dir));
  check("boshqa xodim ko'rmaydi", !(await sees(log1)) && !(await sees(wh)));
  check("boshqa xodim javob bera olmaydi", !!(await answerIssue(who(log1), n1.id, n1.hash, "ok")).error);
  check("noto'g'ri tugma — rad", !!(await answerIssue(who(log2), n1.id, n1.hash, "constructor")).error);
  check("eskirgan savol — rad", !!(await answerIssue(who(log2), n1.id, "eski", "ok")).error);
  const two = await Promise.all([answerIssue(who(log2), n1.id, n1.hash, "real"), answerIssue(who(dir), n1.id, n1.hash, "ttn")]);
  check("bir vaqtda ikki javob — bittasi o'tadi", two.filter((x) => !x.error).length === 1, two);
  check("javobdan keyin ham ochiq (hujjat tuzatilmagan)", (await get(nw.key))?.status === "OPEN");
  await syncIssues({ now });
  check("tekshiruv javobni o'chirmaydi", !!(await get(nw.key))?.answer);
  check("qaytarish", !(await undoAnswer(who(log2), n1.id)).error && (await get(nw.key))?.answer === null);
  await answerIssue(who(log2), n1.id, n1.hash, "ok");
  await syncIssues({ now });
  check("«Xato emas» — qayta so'ralmaydi", (await get(nw.key))?.status === "IGNORED");
  check("audit yozildi", (await db.auditLog.count({ where: { entity: "DataIssue", entityId: n1.id } })) >= 3);
  check("hujjatlar o'zgarmadi", (await docs()) === before);

  section("4. O'zgarish, tuzalish, qaytish");
  await db.realizationEntry.update({ where: { id: nw.e.id }, data: { qty: 7 } });
  await syncIssues({ now });
  const n2 = await get(nw.key);
  check("qiymat o'zgardi — savol qayta ochildi", n2?.status === "OPEN" && n2.answer === null && n2.notifiedAt === null, n2);
  await db.realizationEntry.update({ where: { id: nw.e.id }, data: { qty: 10 } });
  const r4 = await syncIssues({ now });
  check("tuzatildi — o'zi yopildi", (await get(nw.key))?.status === "RESOLVED" && r4?.resolved === 1, r4);
  await db.realizationEntry.update({ where: { id: nw.e.id }, data: { qty: 7 } });
  await syncIssues({ now });
  check("qaytdi — o'sha yozuv ochildi", (await get(nw.key))?.id === n1.id && (await get(nw.key))?.status === "OPEN");
  await db.realizationEntry.delete({ where: { id: old.e.id } });
  await syncIssues({ now });
  check("realizatsiya o'chgan TTN", (await get(`ttn_yoq:${old.w.id}`))?.kind === "ttn_yoq" && (await get(old.key))?.status === "RESOLVED");
  // Davrdan chiqqan ochiq farq «tuzaldi» bo'lib yopilib qolmasin
  await syncIssues({ now: new Date(now.getTime() + 60 * 86_400_000) });
  check("60 kundan keyin ham ochiq", (await get(nw.key))?.status === "OPEN");

  section("5. Kirim va to'lov");
  const sup = await db.supplier.create({ data: { name: `QA ta'minotchi ${tag}` } });
  const whs = await db.warehouse.create({ data: { name: `QA FQ ${tag}` } });
  const mat = await db.material.create({ data: { code: `QAFQ-${tag}`, name: `QA armatura ${tag}`, unit: "t" } });
  const rec = async (n: number, price: number, qty: number, waybillNo: string, move = true) => {
    const r = await db.goodsReceipt.create({ data: { docNo: `QAFQ-${tag}-${n}`, date: now, supplierId: sup.id, warehouseId: whs.id, waybillNo, createdById: wh.id, items: { create: { materialId: mat.id, qty, price } } } });
    if (move) await db.stockMove.create({ data: { type: "RECEIPT", warehouseId: whs.id, materialId: mat.id, qty, refType: "GoodsReceipt", refId: r.id, createdById: wh.id } });
    return r;
  };
  for (const [n, p] of [[1, 1000], [2, 1010], [3, 990], [4, 1000]] as const) await rec(n, p, n, `A-${n}`);
  const bad = await rec(5, 10, 5, "A-5"), tw1 = await rec(6, 1000, 6, "A-6"), tw2 = await rec(7, 1000, 6, "№6"), noMove = await rec(8, 1000, 9, "A-8", false);
  const acc = await db.cashAccount.create({ data: { name: `QA kassa ${tag}`, type: "CASH" } });
  const pay = await db.cashTransaction.create({ data: { type: "INCOME", cashAccountId: acc.id, amount: 5000, category: SALES_CATEGORY, counterparty: `Nomalum ${tag}`, createdById: dir.id } });
  await syncIssues({ now });
  check("narx 100 barobar kam", (await get(`kirim_narx:${bad.id}:${mat.id}`))?.assigneeId === wh.id);
  check("oddiy narx — farq emas", (await db.dataIssue.count({ where: { rule: "kirim_narx", key: { contains: mat.id } } })) === 1);
  check("takror kirim (A-6 = №6)", !!(await get(`kirim_takror:${tw1.id}:${tw2.id}`)));
  const g = await db.dataIssue.findFirst({ where: { rule: "sklad", key: { contains: noMove.id } } });
  check("skladga tushmagan kirim — direktorga", g?.assigneeRole === "DIRECTOR" && g.assigneeId === null, g);
  const pi = await get(`tolov:${pay.id}`);
  check("mijozsiz to'lov — direktor yozgan bo'lsa kassirga", pi?.assigneeId === null && pi?.assigneeRole === "CASHIER", pi);

  section("6. Mijoz nomi va savollar");
  check("imlo farqi — bitta mijoz", sameCustomer("Eco Karon", "Eco Karton"));
  check("raqami boshqa — boshqa mijoz", !sameCustomer("Yangiyol 8172", "Yangiyol 3221") && !sameCustomer("Smart Class", "Imorat Trest"));
  check("savollar qisqa, javoblar tugmada (≤3)", Object.values(KINDS).every((k) => k.question.length <= 30 && k.answers.length <= 3 && k.answers.every((a) => a.label.length <= 16)));

  section("7. Tungi tekshiruv va 08:30 xabari");
  const day = (h: number, m: number) => new Date(Date.UTC(2030, 0, 15, h - 5, m)); // Toshkent vaqti
  const notes = (u: { id: string }) => db.notification.count({ where: { userId: u.id, type: "DATA_ISSUES" } });
  check("01:00 — tekshirmaydi", (await dataIssuesTick(day(1, 0))).opened === null);
  const night = await dataIssuesTick(day(2, 5));
  check("02:05 — tekshirdi, xabar yo'q", night.opened !== null && night.sent === 0, night);
  check("08:25 — hali erta", (await dataIssuesTick(day(8, 25))).sent === 0);
  const par = await Promise.all([dataIssuesTick(day(8, 31)), dataIssuesTick(day(8, 31))]);
  check("08:31 — xabar bir marta (ikki jarayon)", par.filter((x) => x.sent > 0).length === 1, par);
  check("xodimga bitta jamlanma", (await notes(log2)) === 1 && (await notes(wh)) === 1, [await notes(log2), await notes(wh)]);
  check("takrorlanmaydi", (await dataIssuesTick(day(9, 0))).sent === 0 && (await notes(log2)) === 1);

  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
