/**
 * QA (C) — To'lov grafigi (`lib/fin-report/payment-grid.ts`): oraliq, qoldiq zanjiri, naqd yetmaganda bankdan olish,
 * ta'minotchi va'dasi qarzidan ayirilishi (ikki marta sanalmaydi), bo'lim (naqd / perechisleniye), muddatsiz qarz.
 * To'lov Kirim-Chiqimdan kiritilsa mijoz / ta'minotchi rejasi shuncha kamayadi (`lib/debt-promises.ts`), bekor bo'lsa qaytadi.
 * Tekshiruvlar o'z yozuvlari bo'yicha. Faqat lokal insof_test… bazasi (c-lib tekshiradi).
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_c npx tsx scripts/qa/c-grafik.ts
 */
import { check, section, done } from "./c-lib";
import { db } from "@/lib/db";
import { cashCalendar, coverByPromises, startOfDay } from "@/lib/fin-report/calendar";
import { cancelCashEntry, createCashEntry } from "@/lib/cash-entry";
import { coverPlans, duePromises, planParty } from "@/lib/debt-promises";
import { gridDays, paymentGrid, rollBalances } from "@/lib/fin-report/payment-grid";

const DAY = 86_400_000;
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

async function main() {
  const tag = Date.now() % 1_000_000;
  const user = await db.user.findFirst({ select: { id: true } }) ?? await db.user.create({ data: { login: `qa.grf.${tag}`, passwordHash: "x", fullName: "QA Grafik", role: "FINANCE" } });
  const U = user.id, today = startOfDay(new Date()), inDays = (n: number) => new Date(today.getTime() + n * DAY);

  section("1. Hisob qoidalari");
  check("30.12 → 31.01 (33 kun)", gridDays(new Date(2026, 11, 30)) === 33, gridDays(new Date(2026, 11, 30)));
  check("01.01 → 31.01 (31 kun)", gridDays(new Date(2027, 0, 1)) === 31);
  const z = { inBank: 0, outBank: 0, inCash: 0, outCash: 0 };
  const roll = rollBalances({ bank: 100, cash: 20 }, [{ ...z, outCash: 50 }, { ...z, outBank: 90 }, { ...z, inBank: 5 }, { ...z, outBank: 10 }]);
  check("naqd yetmagani bankdan olinadi", roll[0]!.toCash === 30 && roll[0]!.cash === 0 && roll[0]!.bank === 70, roll[0]);
  check("bank minusi — shu kungi yetishmovchilik", roll[1]!.bank === -20 && roll[1]!.short === 20 && roll[1]!.shortSum === 20, roll[1]);
  check("kirim kelgan kuni yangi yetishmovchilik yo'q, keyin faqat qo'shilgani", roll[2]!.short === 0 && roll[2]!.shortSum === 15 && roll[3]!.short === 10 && roll[3]!.shortSum === 25, roll);
  const cov = coverByPromises([{ amount: 30, day: 5 }, { amount: 50, day: 0 }], 60);
  check("va'da avval muddati o'tganini yopadi", cov.length === 1 && cov[0]!.day === 5 && cov[0]!.amount === 20, cov);

  section("2. Ta'minotchi: boshlang'ich qarz 10 mln, 4 mln ga sana qo'yildi");
  const sup = await db.supplier.create({ data: { name: `QA grafik ta'minotchi ${tag}`, payKind: "CASH" } });
  await db.openingBalance.create({ data: { kind: "SUPPLIER", date: inDays(-40), supplierId: sup.id, amount: 10_000_000, activeKey: `SUPPLIER:${sup.id}`, createdById: U } });
  await db.plannedFlow.create({ data: { type: "EXPENSE", date: inDays(3), amount: 4_000_000, counterparty: sup.name, supplierId: sup.id, createdById: U } });
  await db.plannedFlow.create({ data: { type: "EXPENSE", date: inDays(200), amount: 1_000_000, counterparty: sup.name, supplierId: sup.id, createdById: U } });
  await db.plannedFlow.create({ data: { type: "EXPENSE", date: inDays(-3), amount: 700_000, counterparty: `QA eski ${tag}`, payKind: "CASH", createdById: U } });
  await db.plannedFlow.create({ data: { type: "INCOME", date: inDays(2), amount: 2_000_000, counterparty: `QA tushum ${tag}`, createdById: U } });
  const dom = inDays(4).getDate();
  for (const amount of [100_000, 200_000]) await db.recurringPayment.create({ data: { name: `QA svet ${tag}`, category: "Ijara", dayOfMonth: dom, amount, createdById: U } });
  const g = await paymentGrid(), T = g.todayCol;
  const s = g.rows.filter((r) => r.party?.id === sup.id);
  check("bitta qator, naqd bo'limida", s.length === 1 && s[0]!.section === "CASH" && s[0]!.flow === "out", s.map((r) => r.key));
  check("4 mln — 3-kunda, 1 mln — keyin, 5 mln — muddati yo'q, jami 10 mln", s[0]!.sums[T + 3] === 4_000_000 && s[0]!.later === 1_000_000 && s[0]!.undated === 5_000_000 && s[0]!.total === 10_000_000, s[0]);
  const old = g.rows.find((r) => r.name === `QA eski ${tag}`);
  check("muddati o'tgan reja bugunda, belgisi bilan", old?.sums[T] === 700_000 && old.cells[T]![0]!.overdue && old.section === "CASH", old);
  const inc = g.rows.find((r) => r.name === `QA tushum ${tag}`);
  check("pul turi belgilanmagan tushum — perechisleniye", inc?.section === "BANK" && inc.sums[T + 2] === 2_000_000, inc);
  const svet = g.rows.filter((r) => r.name === `QA svet ${tag}`);
  check("bir nomdagi doimiy to'lovlar bitta qatorda", svet.length === 1 && svet[0]!.recurringIds?.length === 2 && svet[0]!.sums[T + 4] === 300_000, svet);

  section("3. Qoldiq zanjiri");
  const plan = (c: number) => g.rows.reduce((x, r) => x + (r.flow === "in" ? 1 : -1) * (r.sums[c] ?? 0), 0);
  const tot = (i: number) => g.days[i]!.bank + g.days[i]!.cash;
  check("bugun = hozirgi pul + bugungi reja", near(tot(T), g.now.BANK.close + g.now.CASH.close + plan(T)), [tot(T), g.now]);
  check("har kun = oldingi kun + reja", g.days.every((_, i) => i <= T || near(tot(i), tot(i - 1) + plan(i))));
  check("naqd minusga tushmaydi", g.days.slice(T).every((d) => d.cash >= 0));
  for (const k of ["BANK", "CASH"] as const) check(`${k}: kun boshi + tushdi − chiqdi ± o'tkazma = hozirgi`, near(g.now[k].open + g.now[k].in - g.now[k].out + g.now[k].transfer, g.now[k].close), g.now[k]);
  check("ustun va kunlar soni teng", g.cols.length === g.days.length && g.cols[T]!.today);

  section("4. Oddiy kalendar: ta'minotchi qarzi va kelishilgan sana ikki marta sanalmaydi");
  const cal = await cashCalendar(), ci = cal.items.filter((i) => i.partyId === sup.id), due = cal.suppliers.find((x) => x.supplierId === sup.id);
  check("qarz 10 mln: 5 mln hujjat + 4 mln kelishilgan (1 mln — 30 kundan keyin)", near(ci.filter((i) => i.kind === "SUPPLIER").reduce((x, i) => x + i.amount, 0), 5_000_000) && near(ci.filter((i) => i.kind === "DEBT_OUT").reduce((x, i) => x + i.amount, 0), 4_000_000), ci);
  check("ta'minotchi qatori: qarz 10, muddati o'tgan 5, 30 kunda 4, keyin 1", !!due && near(due.debt, 10_000_000) && near(due.overdue, 5_000_000) && near(due.due30, 4_000_000) && near(due.later, 1_000_000), due);

  section("5. Va'da kunidan oldin kelgan to'lov rejadan ayiriladi");
  const at = (h: number, d = 0) => new Date(today.getTime() + d * DAY + h * 3_600_000);
  const plan1 = (id: string, day: number, amount: number, x: Partial<Parameters<typeof coverPlans>[0][number]> = {}) => ({ id, date: inDays(day), amount, status: "PLANNED" as const, createdAt: at(9), closedAt: null, ...x });
  const c1 = coverPlans([plan1("a", 6, 100), plan1("b", 10, 50)], [{ date: inDays(4), at: at(9, 4), amount: 120 }]);
  check("avval yaqin muddat to'liq, ortig'i keyingisidan", c1.get("a")!.paid === 100 && !!c1.get("a")!.closedAt && c1.get("b")!.paid === 20 && !c1.get("b")!.closedAt, [...c1]);
  const c2 = coverPlans([plan1("a", 6, 100)], [{ date: today, at: at(8), amount: 100 }, { date: inDays(-9), at: at(12), amount: 100 }]);
  check("rejadan oldingi to'lov va keyin kiritilgan eski sanali to'lov ayirilmaydi", c2.get("a")!.paid === 0, [...c2]);
  const c3 = coverPlans([plan1("a", 6, 100, { status: "DONE", closedAt: at(10) }), plan1("b", 10, 50)], [{ date: today, at: at(10), amount: 100, planId: "a" }, { date: today, at: at(11), amount: 30 }]);
  check("«To'landi» to'lovi faqat o'z rejasini yopadi, keyingisi boshqasidan", c3.get("a")!.paid === 100 && c3.get("b")!.paid === 30, [...c3]);
  const c4 = coverPlans([plan1("a", 6, 100, { status: "DONE", closedAt: at(10) }), plan1("b", 10, 50)], [{ date: today, at: at(11), amount: 100 }]);
  check("qo'lda «Bajarildi» + keyin kassaga yozilgan pul boshqa rejani kamaytirmaydi", c4.get("b")!.paid === 0, [...c4]);

  const acc = await db.cashAccount.findFirst({ where: { type: "CASH", isActive: true } }) ?? await db.cashAccount.create({ data: { name: `QA naqd ${tag}`, type: "CASH" } });
  const cust = await db.customer.create({ data: { name: `QA grafik mijoz ${tag}` } });
  await db.invoice.create({ data: { invoiceNo: `QA-GRF-${tag}`, date: inDays(-40), customerId: cust.id, amount: 10_000_000, isOpening: true } });
  const link = await planParty("INCOME", cust.name, null);
  check("reja nomi mijozniki — o'zi bog'lanadi", link.customerId === cust.id && link.supplierId === null, link);
  await db.plannedFlow.create({ data: { type: "INCOME", date: inDays(6), amount: 6_000_000, counterparty: cust.name, customerId: cust.id, createdById: U } });
  const view = async () => { const x = await paymentGrid(), r = x.rows.filter((q) => q.party?.id === cust.id && q.flow === "in"); return { n: r.length, day6: r.reduce((q, y) => q + (y.sums[x.todayCol + 6] ?? 0), 0), undated: r.reduce((q, y) => q + y.undated, 0), total: r.reduce((q, y) => q + y.total, 0), items: r.flatMap((y) => y.cells[x.todayCol + 6] ?? []) }; };
  const v0 = await view();
  check("boshida: 6 mln va'da kunida, 4 mln muddatsiz, jami 10 mln", v0.day6 === 6_000_000 && v0.undated === 4_000_000 && v0.total === 10_000_000, v0);
  const pay = (amount: number) => createCashEntry({ type: "INCOME", date: new Date(), cashAccountId: acc.id, amount, category: "Savdo", customerId: cust.id, note: "QA" }, U);
  const p1 = await pay(2_000_000), v1 = await view();
  check("Kirim-Chiqimdan 2 mln: reja 4 mln, muddatsiz 4 mln, jami 8 mln", !!p1.id && v1.day6 === 4_000_000 && v1.undated === 4_000_000 && v1.total === 8_000_000 && v1.items[0]?.paid === 2_000_000 && v1.items[0]?.full === 6_000_000, [p1, v1]);
  const p2 = await pay(4_000_000), v2 = await view();
  check("qolgan 4 mln ham keldi: reja yo'qoldi, jami 4 mln (muddatsiz)", !!p2.id && v2.day6 === 0 && v2.undated === 4_000_000 && v2.total === 4_000_000, [p2, v2]);
  check("oddiy kalendarda ham yo'q", !(await cashCalendar()).items.some((i) => i.partyId === cust.id));
  await cancelCashEntry(p2.id!, "QA bekor", U);
  const v3 = await view();
  check("to'lov bekor qilindi — reja qaytdi", v3.day6 === 4_000_000 && v3.total === 8_000_000, v3);
  await db.plannedFlow.updateMany({ where: { customerId: cust.id }, data: { date: today } });
  check("sanasi kelgan va'dalar bannerida qolgani", (await duePromises("customer")).find((x) => x.partyId === cust.id)?.amount === 4_000_000);

  const s0 = await cashCalendar(), out = (c: typeof s0) => c.items.filter((i) => i.partyId === sup.id).reduce((x, i) => x + i.amount, 0);
  await db.cashTransaction.create({ data: { type: "EXPENSE", date: new Date(), cashAccountId: acc.id, amount: 3_000_000, category: "Xomashyo", supplierId: sup.id, createdById: U } });
  const s1 = await cashCalendar(), g2 = (await paymentGrid()).rows.find((r) => r.party?.id === sup.id);
  check("ta'minotchiga 3 mln: kelishilgan 4 → 1, qarz 10 → 7 mln", near(out(s0) - out(s1), 3_000_000) && s1.items.find((i) => i.kind === "DEBT_OUT" && i.partyId === sup.id)?.amount === 1_000_000 && g2?.total === 7_000_000 && g2.undated === 5_000_000, g2);
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
