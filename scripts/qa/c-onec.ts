/**
 * QA (C) — 1C navbati (`lib/onec`): qaysi yozuv tushadi, moslash, INN, o'zgarish → UPDATE, yo'qolish → CANCEL,
 * bo'lingan to'lov bitta hujjat, qo'lda belgilash va qaytarish. Server kerak emas.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_onec npx tsx scripts/qa/c-onec.ts
 */
import { check, section, done } from "./c-lib";
import { db } from "@/lib/db";
import { linkPaymentToInvoice } from "@/lib/payments";
import { createTransfer, cancelTransfer } from "@/lib/cash-transfer";
import { syncOneC } from "@/lib/onec/sync";
import { markOneCDone, saveOneCConfig, saveOneCMap, setPartyInn, skipOneC, unmarkOneC, unskipOneC } from "@/lib/onec/admin";
import { onecPayload, type OneCPayload } from "@/lib/onec/labels";
import type { OneCSource } from "@/generated/prisma";

async function main() {
  const tag = String(Date.now()).slice(-6);
  const U = (await db.user.findFirstOrThrow({ select: { id: true } })).id;
  await db.oneCDoc.deleteMany(); await db.oneCMap.deleteMany(); await db.oneCConfig.deleteMany();
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const old = new Date(start.getTime() - 86_400_000), now = new Date(start.getTime() + 3_600_000);

  const bank = await db.cashAccount.create({ data: { name: `QA bank ${tag}`, type: "BANK", allowOverdraft: true } });
  const cash = await db.cashAccount.create({ data: { name: `QA naqd ${tag}`, type: "CASH" } });
  const cust = await db.customer.create({ data: { name: `QA mijoz ${tag}` } });
  const sup = await db.supplier.create({ data: { name: `QA yetk ${tag}`, inn: `301${tag}` } });
  const top = await db.cashCategory.create({ data: { name: `QA manba ${tag}`, type: "EXPENSE" } });
  const sub = await db.cashCategory.create({ data: { name: `QA sub ${tag}`, type: "EXPENSE", parentId: top.id } });
  const pay = (amount: number, date = now, cashAccountId = bank.id) => db.payment.create({ data: { customerId: cust.id, cashAccountId, amount, date, createdById: U } });
  const exp = (over: object = {}) => db.cashTransaction.create({ data: { type: "EXPENSE", date: now, cashAccountId: bank.id, amount: 500, category: top.name, createdById: U, supplierId: sup.id, ...over } });
  const doc = (source: OneCSource, sourceId: string) => db.oneCDoc.findUnique({ where: { source_sourceId: { source, sourceId } } });

  section("1. Nima navbatga tushadi");
  const p = await pay(1_000_000), pOld = await pay(1, old), pCash = await pay(2, now, cash.id), x = await exp();
  const op = await exp({ type: "OPENING", amount: 5_000_000, category: "Boshlang'ich qoldiq" });
  check("yoqilmagan — hech narsa qilmaydi", (await syncOneC()) === null && (await db.oneCDoc.count()) === 0);
  check("sanasiz yoqilmaydi", "error" in await saveOneCConfig({ enabled: true, startDate: null }, U));
  await saveOneCConfig({ enabled: true, startDate: start }, U);
  await syncOneC();
  check("bank to'lovi va chiqimi tushdi", !!(await doc("PAYMENT", p.id)) && !!(await doc("CASH_TX", x.id)));
  check("eski sana, naqd va boshlang'ich qoldiq tushmadi", !(await doc("PAYMENT", pOld.id)) && !(await doc("PAYMENT", pCash.id)) && !(await doc("CASH_TX", op.id)));
  const b0 = await doc("PAYMENT", p.id);
  check("moslanmagan — BLOCKED, tayyor hujjat yo'q", b0?.status === "BLOCKED" && onecPayload(b0.payload) === null, b0?.payload);

  section("2. Moslash va INN");
  check("noto'g'ri hisob raqami rad", "error" in await saveOneCMap({ key: `acc:${bank.id}`, account: "5110", name: "123", needParty: false }, U));
  check("noto'g'ri 1C hisobi rad", "error" in await saveOneCMap({ key: "pay", account: "abc", name: null, needParty: true }, U));
  check("naqd kassa moslanmaydi", "error" in await saveOneCMap({ key: `acc:${cash.id}`, account: "5010", name: "2".repeat(20), needParty: false }, U));
  await saveOneCMap({ key: `acc:${bank.id}`, account: "5110", name: "2020 8000 1234 5678 9012", needParty: false }, U);
  await saveOneCMap({ key: "pay", account: "4010", name: "Xaridordan tushum", needParty: true }, U);
  await saveOneCMap({ key: `cat:${top.id}`, account: "6010", name: null, needParty: true }, U);
  await syncOneC();
  let d = (await doc("PAYMENT", p.id))!;
  check("INN'siz mijoz — BLOCKED, sababi yozilgan", d.status === "BLOCKED" && d.problems.length === 1 && d.problems[0]!.endsWith("INN yo'q"), d.problems);
  check("INN'li yetkazuvchi — READY", (await doc("CASH_TX", x.id))?.status === "READY");
  check("INN 5 raqam — rad", "error" in await setPartyInn("customer", cust.id, "12345", U));
  check("INN yozildi", "ok" in await setPartyInn("customer", cust.id, `302 ${tag}`, U));
  check("bor INN ustidan yozilmaydi", "error" in await setPartyInn("customer", cust.id, "999888777", U));
  await syncOneC();
  d = (await doc("PAYMENT", p.id))!;
  const pl = d.payload as unknown as OneCPayload;
  check("tayyor hujjat to'g'ri", d.status === "READY" && pl.doc === "RECEIPT" && pl.amount === "1000000.00" && pl.bank.number === "20208000123456789012" && pl.corr.account === "4010" && pl.party?.inn === `302${tag}`, pl);
  const xs = await exp({ subCategory: sub.name });
  await syncOneC();
  check("sub manba moslashi yo'q — manbaniki", ((await doc("CASH_TX", xs.id))?.payload as unknown as OneCPayload)?.corr.account === "6010");
  await saveOneCMap({ key: `cat:${sub.id}`, account: "6410.1", name: null, needParty: false }, U);
  await syncOneC();
  check("sub manbaning o'z moslashi ustun", ((await doc("CASH_TX", xs.id))?.payload as unknown as OneCPayload)?.corr.account === "6410.1");
  const xn = await exp({ category: `Yo'q ${tag}` });
  await syncOneC();
  check("ro'yxatda yo'q manba — BLOCKED", (await doc("CASH_TX", xn.id))?.status === "BLOCKED");
  const again = await syncOneC();
  check("ikkinchi solishtirish hech narsa yozmaydi", !!again && again.created + again.updated + again.removed === 0, again);

  section("3. 1C da bor → o'zgarish va bekor");
  check("eski ekran bilan belgilanmaydi", "error" in await markOneCDone(d.id, "eski", U));
  check("belgilandi", "ok" in await markOneCDone(d.id, d.stateSig, U));
  await db.customer.update({ where: { id: cust.id }, data: { name: `QA yangi nom ${tag}` } });
  await saveOneCMap({ key: "pay", account: "4011", name: null, needParty: true }, U);
  await syncOneC();
  check("mijoz nomi va moslash o'zgarsa qayta yuborilmaydi", (await doc("PAYMENT", p.id))?.status === "SENT");
  await db.payment.update({ where: { id: p.id }, data: { amount: 900_000 } });
  await syncOneC();
  d = (await doc("PAYMENT", p.id))!;
  check("summa o'zgardi — UPDATE navbatda", d.status === "READY" && d.op === "UPDATE" && Number(d.amount) === 900_000, d);
  check("1C da bor hujjat chetga qo'yilmaydi", "error" in await skipOneC(d.id, d.stateSig, "sabab", U));
  await db.payment.update({ where: { id: p.id }, data: { amount: 1_000_000 } });
  await syncOneC();
  check("asl holiga qaytdi — yana SENT", (await doc("PAYMENT", p.id))?.status === "SENT");
  await db.payment.update({ where: { id: p.id }, data: { date: old } });
  await syncOneC();
  d = (await doc("PAYMENT", p.id))!;
  check("sana boshlanishdan oldinga surildi — UPDATE (CANCEL emas)", d.op === "UPDATE" && d.status === "READY", d.op);
  await db.payment.update({ where: { id: p.id }, data: { date: now, cashAccountId: cash.id } });
  await syncOneC();
  check("bankdan naqdga ko'chdi — CANCEL", (await doc("PAYMENT", p.id))?.op === "CANCEL");
  await db.payment.delete({ where: { id: p.id } });
  await syncOneC();
  d = (await doc("PAYMENT", p.id))!;
  check("o'chirildi — CANCEL navbatda qoladi", d.op === "CANCEL" && d.status === "READY");
  await markOneCDone(d.id, d.stateSig, U);
  await syncOneC();
  d = (await doc("PAYMENT", p.id))!;
  check("1C da ham bekor qilindi — tarixda qoladi", d.op === "CANCEL" && d.status === "SENT");
  check("belgini olish — CANCEL yana navbatda", "ok" in await unmarkOneC(d.id, d.stateSig, U));
  await syncOneC();
  check("   holati READY / CANCEL", (await doc("PAYMENT", p.id))?.op === "CANCEL" && (await doc("PAYMENT", p.id))?.status === "READY");
  await db.cashTransaction.update({ where: { id: x.id }, data: { cancelledAt: new Date() } });
  await syncOneC();
  check("1C ga bormagan yozuv bekor qilinsa — navbatdan chiqadi", !(await doc("CASH_TX", x.id)));

  section("4. Chetga qo'yish");
  let e = (await doc("CASH_TX", xs.id))!;
  check("sababsiz bo'lmaydi", "error" in await skipOneC(e.id, e.stateSig, " ", U));
  await skipOneC(e.id, e.stateSig, "1C da akt bilan yopilgan", U);
  await db.cashTransaction.update({ where: { id: xs.id }, data: { amount: 777 } });
  await syncOneC();
  e = (await doc("CASH_TX", xs.id))!;
  check("o'zgarsa ham chetda qoladi, summasi yangilanadi", e.status === "SKIPPED" && Number(e.amount) === 777, e);
  await unskipOneC(e.id, e.stateSig, U); await syncOneC();
  check("navbatga qaytdi", (await doc("CASH_TX", xs.id))?.status === "READY");

  section("5. Bo'lingan to'lov");
  const big = await pay(10_000_000);
  await syncOneC();
  let b = (await doc("PAYMENT", big.id))!;
  await markOneCDone(b.id, b.stateSig, U);
  const inv = (n: number, amount: number) => db.invoice.create({ data: { invoiceNo: `QA-1C-${tag}-${n}`, customerId: cust.id, amount } });
  const i1 = await inv(1, 6_000_000), i2 = await inv(2, 1_000_000);
  await linkPaymentToInvoice(big.id, i1.id, U);
  const rest = await db.payment.findFirstOrThrow({ where: { splitFromId: big.id } });
  await linkPaymentToInvoice(rest.id, i2.id, U);
  await syncOneC();
  b = (await doc("PAYMENT", big.id))!;
  check("3 qismga bo'lindi — 1C da baribir bitta 10 mln, qayta yuborilmaydi", b.status === "SENT" && Number(b.amount) === 10_000_000 && !(await doc("PAYMENT", rest.id)) && (await db.payment.count({ where: { splitFromId: big.id } })) === 2, b);

  section("6. O'tkazma");
  const t = await createTransfer({ date: now, fromAccountId: bank.id, toAccountId: cash.id, amount: 300_000, fee: 1_000 }, U);
  await saveOneCMap({ key: "transfer", account: "5710", name: null, needParty: false }, U);
  await syncOneC();
  const legs = await db.cashTransaction.findMany({ where: { refType: "CashTransfer", refId: t.id } });
  const legDocs = await db.oneCDoc.findMany({ where: { sourceId: { in: legs.map((l) => l.id) } } });
  check("bank → naqd: faqat bank tomoni va komissiya", legs.length === 3 && legDocs.length === 2 && legDocs.every((l) => !l.income), legDocs.length);
  check("o'tkazma 5710 orqali, READY", legDocs.some((l) => l.status === "READY" && (l.payload as unknown as OneCPayload).corr.account === "5710"));
  const c = await cancelTransfer(t.id!, "QA storno", U);
  await syncOneC();
  check("storno — navbatdan chiqdi", !c.error && (await db.oneCDoc.count({ where: { sourceId: { in: legs.map((l) => l.id) } } })) === 0, c);

  section("7. Parallel");
  await pay(123);
  const both = await Promise.allSettled([syncOneC(), syncOneC(), syncOneC()]);
  check("bir vaqtda 3 ta solishtirish — xatosiz, takror yo'q", both.every((r) => r.status === "fulfilled"), both);
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
