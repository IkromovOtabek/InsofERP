// QA (B) — kassasiz berilgan summani tahrirlash: avans varaqasi (`editGivenAdvance`) va vedomost (`editNoCashPaid`).
// Kassadan berilgani, yopiq oy va begona xodim — rad; oy yakuni qoralamasi eskirgan bo'lsa tasdiqlanmaydi.
// Ishga tushirish: npx tsx scripts/qa/b-nocash-edit.mts (b-all.sh ichida)
import { as, check, summary, q, q1, n1 } from "./b-client.mjs";

const PA = "(app)/ish-haqi/actions", AV = "(app)/avans/actions";
const kadr = await as("kadr"), dir = await as("direktor"), kassa = await as("kassa"), sklad = await as("sklad");
const tag = Date.now() % 1_000_000;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const kassaId = q1(`select id from "User" where login='test.kassa'`) ?? q1(`select id from "User" where role='CASHIER' limit 1`)!;
// Boshqa testlarga tegmasin — alohida kelajak oyi
const M = `20${40 + (tag % 50)}-0${1 + (tag % 9)}`;
const E = `qa_nc_${tag}`;
q(`insert into "Employee" (id, "fullName", position, "tariffRate", "payType", "hiredAt", "isActive", "createdAt") values (${lit(E)}, ${lit(`QA Kassasiz ${tag}`)}, 'QA', 1000000, 'SALARY', '2020-01-01', true, now())`);
const acc = q1(`select id from "CashAccount" where "isActive" and type='CASH' limit 1`)!;
const cashCount = () => n1(`select count(*) from "CashTransaction"`);

console.log("\n1. Avans varaqasi");
const S = `qa_ncs_${tag}`, L = `${S}_l`;
q(`insert into "AdvanceSheet" (id, "docNo", month, "asOf", status, "createdById", "recipientId", "doneAt", "updatedAt") values (${lit(S)}, ${lit(S)}, '${M}', '${M}-15', 'DONE', ${lit(kassaId)}, ${lit(kassaId)}, now(), now())`);
q(`insert into "AdvanceLine" (id, "sheetId", "employeeId", amount, "givenAt", "givenById") values (${lit(L)}, ${lit(S)}, ${lit(E)}, 500000, now(), ${lit(kassaId)})`);
const amt = () => n1(`select amount from "AdvanceLine" where id=${lit(L)}`);
const c0 = cashCount();
let r = await kassa.action(`${AV}#editGivenAdvanceAction`, [S, L, "650 000"], `/avans/${S}`);
check(r.ok && amt() === 650_000 && q1(`select ("changedAt" is not null)::text from "AdvanceLine" where id=${lit(L)}`) === "true", "bergan xodim 500 000 → 650 000 qildi", r.error);
check(n1(`select count(*) from "AuditLog" where "entityId"=${lit(L)}`) === 1 && cashCount() === c0, "auditga yozildi, kassa yozuvi yo'q");
r = await kadr.action(`${AV}#editGivenAdvanceAction`, [S, L, "1"], `/avans/${S}`);
check(!r.ok && amt() === 650_000, "boshqa xodim tahrirlay olmaydi", r.error);
for (const bad of ["0", "", "-5", "abc"]) { r = await dir.action(`${AV}#editGivenAdvanceAction`, [S, L, bad], `/avans/${S}`); check(!r.ok && amt() === 650_000, `«${bad}» rad etildi`, r.error); }
const page = await kassa.get(`/avans/${S}`);
check(page.status === 200 && page.text.includes("summani tahrirlash"), "varaqada qalamcha bor", page.status);

console.log("\n2. Vedomost (alohida to'lov va oy yakuni)");
const X = `qa_ncx_${tag}`, F = `qa_ncf_${tag}`;
const mk = (id: string, kind: string, status: string, net: number, paid: number, bd: unknown) => {
  q(`insert into "PayrollRun" (id, "docNo", month, kind, status, gross, net, paid, "createdById", "calculatedAt", "createdAt", "updatedAt") values (${lit(id)}, ${lit(id)}, '${M}', '${kind}', '${status}', ${net}, ${net}, ${paid}, ${lit(kassaId)}, now(), now(), now())`);
  q(`insert into "PayrollLine" (id, "runId", "employeeId", "payType", base, gross, net, paid, "paidAt", breakdown) values (${lit(`${id}_l`)}, ${lit(id)}, ${lit(E)}, 'SALARY', ${net}, ${net}, ${net}, ${paid}, ${paid ? "now()" : "null"}, ${lit(JSON.stringify(bd))}::jsonb)`);
};
const paid = (id: string) => [n1(`select paid from "PayrollLine" where id=${lit(`${id}_l`)}`), n1(`select paid from "PayrollRun" where id=${lit(id)}`), n1(`select net from "PayrollLine" where id=${lit(`${id}_l`)}`)].join("/");
const edit = (who: typeof kassa, id: string, v: string) => who.action(`${PA}#editNoCashPaidAction`, [id, `${id}_l`, v], `/ish-haqi/${id}`);
mk(X, "EXTRA", "PAID", 300_000, 300_000, { advances: [], rules: [], manual: [], warnings: [] });
r = await edit(kassa, X, "250000");
check(r.ok && paid(X) === "250000/250000/300000", "kassir: berilgan 250 000, vedomost jami yangilandi, «Qo'lga» o'zgarmadi", r.error ?? paid(X));
r = await edit(sklad, X, "1000"); check(!r.ok && paid(X) === "250000/250000/300000", "sklad tahrirlay olmaydi", r.error);
r = await edit(kassa, X, "0"); check(!r.ok, "0 rad etildi", r.error);
// Oy yakuni qoralamasi eski 250 000 ni ushlagan — keyin 200 000 ga tuzatildi: qayta hisoblanmasdan tasdiqlanmaydi
q(`update "AdvanceLine" set "changedAt"=now() - interval '1 hour' where id=${lit(L)}`);
q(`update "PayrollLine" set "paidAt"=now() - interval '1 hour' where id=${lit(`${X}_l`)}`);
mk(F, "FINAL", "DRAFT", 700_000, 0, { advances: [{ docNo: X, amount: 250_000 }], rules: [], manual: [], warnings: [] });
r = await edit(kassa, X, "200000"); check(r.ok, "oy yakuni qoralamada — tahrir mumkin", r.error);
r = await kadr.action(`${PA}#submitAction`, [F], `/ish-haqi/${F}`);
check(/keyin o'zgargan/.test(r.error ?? "") && q1(`select status from "PayrollRun" where id=${lit(F)}`) === "DRAFT", "eskirgan oy yakuni tasdiqlanmadi", r.error);
r = await edit(kassa, X, "250000");
r = await kadr.action(`${PA}#submitAction`, [F], `/ish-haqi/${F}`);
check(r.ok && q1(`select status from "PayrollRun" where id=${lit(F)}`) === "APPROVED", "summa mos — oy yakuni tasdiqlandi", r.error);
r = await edit(kassa, X, "100000"); check(/yopilgan/.test(r.error ?? "") && paid(X).startsWith("250000/"), "oy yopiq — alohida to'lov tahrirlanmaydi", r.error);
r = await dir.action(`${AV}#editGivenAdvanceAction`, [S, L, "100"], `/avans/${S}`); check(/yopilgan/.test(r.error ?? "") && amt() === 650_000, "oy yopiq — avans tahrirlanmaydi", r.error);
r = await edit(kassa, F, "100"); check(/hali berilmagan/.test(r.error ?? ""), "berilmagan qator tahrirlanmaydi", r.error);
r = await kassa.action(`${PA}#payLineAction`, [F, `${F}_l`, "", null, true], `/ish-haqi/${F}`);
check(r.ok && paid(F) === "700000/700000/700000", "oy yakuni kassasiz berildi", r.error);
r = await edit(kassa, F, "680000");
check(r.ok && paid(F) === "680000/680000/700000" && cashCount() === c0, "oy yakunida berilgan 680 000 ga tuzatildi, kassa yozuvisiz", r.error ?? paid(F));
const vp = await kassa.get(`/ish-haqi/${F}`);
check(vp.status === 200 && vp.text.includes("summani tahrirlash") && vp.text.includes("hisobdan"), "vedomostda qalamcha va farq ko'rinadi", vp.status);

console.log("\n3. Kassadan berilgani tahrirlanmaydi");
const ct = `qa_nct_${tag}`;
q(`insert into "CashTransaction" (id, type, date, "cashAccountId", amount, category, "createdById", "refType", "refId") values (${lit(ct)}, 'EXPENSE', now(), ${lit(acc)}, 680000, 'Ish haqi', ${lit(kassaId)}, 'Payroll', ${lit(F)})`);
q(`update "PayrollLine" set "cashTxId"=${lit(ct)} where id=${lit(`${F}_l`)}`);
r = await edit(dir, F, "100"); check(/Kassadan/.test(r.error ?? "") && paid(F).startsWith("680000/"), "vedomost: kassadan to'langan qator rad", r.error);
q(`update "PayrollRun" set status='CANCELLED' where id=${lit(F)}`);
q(`update "AdvanceLine" set "cashTxId"=${lit(ct)} where id=${lit(L)}`);
r = await dir.action(`${AV}#editGivenAdvanceAction`, [S, L, "100"], `/avans/${S}`); check(/kassadan/.test(r.error ?? "") && amt() === 650_000, "avans: kassadan berilgan qator rad", r.error);

console.log("\n4. Oy yakunidagi farq keyingi oyga o'tadi");
const { calculate } = await import("../../src/lib/hr/payroll");
const M2 = `${M.slice(0, 5)}11`, M3 = `${M.slice(0, 5)}12`;
const G = `qa_ncg_${tag}`, H = `qa_nch_${tag}`;
const bd0 = { advances: [], rules: [] as unknown[], manual: [], warnings: [] };
const calc = async (m: string) => (await calculate(m, "FINAL", { employeeIds: [E] }))[0]!;
const carryOf = (l: Awaited<ReturnType<typeof calc>>) => l.breakdown.rules.filter((x) => /^O'tgan oydan/.test(x.rule));
q(`update "Employee" set "tariffRate"=0 where id=${lit(E)}`);
mk(G, "FINAL", "PAID", 1_000_000, 1_000_000, bd0);
const base = await calc(M2);
check(carryOf(base).length === 0, "farq yo'q — keyingi oyga hech narsa o'tmaydi");
r = await edit(kassa, G, "900000");
let c = await calc(M2);
check(r.ok && carryOf(c)[0]?.amount === -100_000 && c.net === base.net + 100_000 && c.gross === base.gross && c.incomeTax === base.incomeTax, "100 000 kam berilgan — keyingi oyda soliqsiz qo'shildi", carryOf(c));
mk(H, "FINAL", "DRAFT", 500_000, 0, { ...bd0, rules: c.breakdown.rules });
q(`update "PayrollRun" set month='${M2}' where id=${lit(H)}`);
r = await edit(kassa, G, "1150000");
c = await calc(M2);
check(r.ok && carryOf(c)[0]?.amount === 150_000 && c.net === base.net - 150_000, "150 000 ko'p berilgan — keyingi oyda ushlandi", carryOf(c));
r = await kadr.action(`${PA}#submitAction`, [H], `/ish-haqi/${H}`);
check(/o'tgan oydan qoldiq/.test(r.error ?? ""), "eskirgan qoldiqli vedomost tasdiqlanmadi", r.error);
q(`update "PayrollLine" set breakdown=${lit(JSON.stringify({ ...bd0, rules: c.breakdown.rules }))}::jsonb where id=${lit(`${H}_l`)}`);
r = await kadr.action(`${PA}#submitAction`, [H], `/ish-haqi/${H}`);
check(r.ok && q1(`select status from "PayrollRun" where id=${lit(H)}`) === "APPROVED", "qoldiq mos — tasdiqlandi", r.error);
r = await edit(kassa, G, "1000000"); check(/keyingi oy yakuni/.test(r.error ?? "") && paid(G).startsWith("1150000/"), "keyingi oy yopilgach tahrir rad", r.error);
const uf = new FormData(); uf.set("reason", "QA sinov");
r = await dir.action(`${PA}#unpayAction`, [G, undefined, uf], `/ish-haqi/${G}`);
check(/keyingi oy yakuni/.test(r.error ?? "") && paid(G).startsWith("1150000/"), "farqi o'tgan to'lov bekor qilinmaydi", r.error);
check(carryOf(await calc(M3)).length === 0, "farq faqat bir marta o'tadi (undan keyingi oyda yo'q)");
const gp = await kassa.get(`/ish-haqi/${G}`), hp = await kassa.get(`/ish-haqi/${H}`);
check(gp.status === 200 && gp.text.includes("keyingi oyda ushlanadi") && hp.status === 200 && hp.text.includes("tgan oydan qarz"), "ikkala vedomostda ko'rinadi", [gp.status, hp.status]);

console.log("\n5. Yopilgan oy avansi — farqi keyingi oyga");
q(`update "PayrollRun" set status='CANCELLED' where id=${lit(H)}`);
q(`update "AdvanceLine" set "cashTxId"=null, amount=500000 where id=${lit(L)}`);
q(`update "PayrollLine" set paid=net, breakdown=${lit(JSON.stringify({ ...bd0, advances: [{ docNo: S, amount: 500_000 }] }))}::jsonb where id=${lit(`${G}_l`)}`);
const advEdit = (v: string) => kassa.action(`${AV}#editGivenAdvanceAction`, [S, L, v], `/avans/${S}`);
check(carryOf(await calc(M2)).length === 0, "avans mos — farq yo'q");
r = await advEdit("400000"); c = await calc(M2);
check(r.ok && amt() === 400_000 && carryOf(c)[0]?.amount === -100_000 && c.net === base.net + 100_000 && c.incomeTax === base.incomeTax, "avans 100 000 kam — keyingi oyda soliqsiz qo'shildi", r.error ?? carryOf(c));
r = await advEdit("620000"); c = await calc(M2);
check(r.ok && carryOf(c)[0]?.amount === 120_000 && c.net === base.net - 120_000, "avans 120 000 ko'p — keyingi oyda ushlandi", r.error ?? carryOf(c));
r = await edit(kassa, G, "970000"); c = await calc(M2);
check(r.ok && carryOf(c)[0]?.amount === 90_000, "avans va oylik farqi birga hisoblandi (120 000 − 30 000)", carryOf(c));
const ap = await kassa.get(`/avans/${S}`);
check(ap.status === 200 && ap.text.includes("summani tahrirlash") && ap.text.includes("farqi keyingi oyda") && !ap.text.includes("Avans qaytariladi"), "yopilgan oyda qalamcha va farq bor, «Qaytarish» yo'q", ap.status);
q(`update "PayrollRun" set status='APPROVED' where id=${lit(H)}`);
r = await advEdit("500000"); check(/keyingi oy yakuni/.test(r.error ?? "") && amt() === 620_000, "keyingi oy yopilgach avans tahriri rad", r.error);
q(`update "PayrollLine" set paid=0, "paidAt"=null where id=${lit(`${G}_l`)}`); q(`update "PayrollRun" set status='APPROVED', paid=0 where id=${lit(G)}`);
const rf = new FormData(); rf.set("note", "QA sinov");
r = await kadr.action(`${PA}#returnAction`, [G, undefined, rf], `/ish-haqi/${G}`);
check(/keyingi oy yakuni/.test(r.error ?? "") && q1(`select status from "PayrollRun" where id=${lit(G)}`) === "APPROVED", "farqi o'tgan yakun qoralamaga qaytmaydi", r.error);

// Tozalash
q(`delete from "AdvanceLine" where id=${lit(L)}`); q(`delete from "AdvanceSheet" where id=${lit(S)}`);
q(`delete from "PayrollRun" where id in (${lit(X)}, ${lit(F)}, ${lit(G)}, ${lit(H)})`); q(`delete from "CashTransaction" where id=${lit(ct)}`); q(`delete from "Employee" where id=${lit(E)}`);
summary("b-nocash-edit");
process.exit(process.exitCode ?? 0);
