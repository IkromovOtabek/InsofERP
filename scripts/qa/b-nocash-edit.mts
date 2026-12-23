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
// Oy yakuni qatori: qo'lga / ushlangan avans farqi / vedomost jami / breakdown'dagi avans / holat
const fin = (id: string) => q1(`select concat_ws('/', l.net::float8, l."advanceDeducted"::float8, r.net::float8, l.breakdown->'advances'->0->>'amount', r.status) from "PayrollLine" l join "PayrollRun" r on r.id=l."runId" where r.id=${lit(id)}`);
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
r = await edit(kassa, X, "100000"); check(r.ok && paid(X).startsWith("100000/") && fin(F) === "850000/-150000/850000/100000/APPROVED", "oy yopiq — alohida to'lov 250 000 → 100 000: shu oy yakunida «Qo'lga» 150 000 ko'paydi", r.error ?? fin(F));
r = await edit(kassa, X, "250000"); check(r.ok && fin(F) === "700000/0/700000/250000/APPROVED", "qaytarildi — yakun ham o'z holiga", r.error ?? fin(F));
r = await dir.action(`${AV}#editGivenAdvanceAction`, [S, L, "100"], `/avans/${S}`); check(/yopilgan/.test(r.error ?? "") && amt() === 650_000, "oy yopiq, avans yakunda ushlanmagan — tahrirlanmaydi", r.error);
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

console.log("\n5. Yopilgan oy avansi — shu oyning o'z oyligiga");
const setG = (paidNow: boolean, status: string) => {
  q(`update "PayrollLine" set net=1000000, "advanceDeducted"=500000, paid=${paidNow ? 1_000_000 : 0}, "paidAt"=${paidNow ? "now()" : "null"}, breakdown=${lit(JSON.stringify({ ...bd0, advances: [{ docNo: S, amount: 500_000 }] }))}::jsonb where id=${lit(`${G}_l`)}`);
  q(`update "PayrollRun" set status='${status}', net=1000000, paid=${paidNow ? 1_000_000 : 0} where id=${lit(G)}`);
};
q(`update "PayrollRun" set status='CANCELLED' where id=${lit(H)}`);
q(`update "AdvanceLine" set "cashTxId"=null, amount=500000 where id=${lit(L)}`);
const advEdit = (v: string) => kassa.action(`${AV}#editGivenAdvanceAction`, [S, L, v], `/avans/${S}`);
setG(false, "APPROVED");
r = await advEdit("400000"); c = await calc(M2);
check(r.ok && amt() === 400_000 && fin(G) === "1100000/400000/1100000/400000/APPROVED" && carryOf(c).length === 0 && cashCount() === c0 + 1, "avans 100 000 kam — shu oy oyligiga qo'shildi, keyingi oyga o'tmadi", r.error ?? [fin(G), carryOf(c)]);
r = await advEdit("620000"); c = await calc(M2);
check(r.ok && fin(G) === "880000/620000/880000/620000/APPROVED" && carryOf(c).length === 0, "avans 620 000 — oylikdan ayirildi", r.error ?? fin(G));
r = await advEdit("1600000"); c = await calc(M2);
check(r.ok && fin(G) === "-100000/1600000/0/1600000/APPROVED" && carryOf(c)[0]?.amount === 100_000, "avans oylikdan ko'p — qarz keyingi oyda ushlanadi, jami manfiy emas", r.error ?? [fin(G), carryOf(c)]);
r = await advEdit("620000");
r = await kassa.action(`${PA}#payLineAction`, [G, `${G}_l`, "", null, true], `/ish-haqi/${G}`);
check(r.ok && paid(G) === "880000/880000/880000", "tuzatilgan oylik to'liq berildi", r.error ?? paid(G));
r = await advEdit("500000"); c = await calc(M2);
check(r.ok && paid(G) === "880000/880000/1000000" && r.text.replace(/\u00a0/g, " ").includes("120 000") && carryOf(c)[0]?.amount === -120_000, "oylik berib bo'lingan — berilgani o'zgarmaydi, farqi ko'rsatildi", r.error ?? [paid(G), r.text.slice(-300)]);
r = await edit(kassa, G, "1000000"); c = await calc(M2);
check(r.ok && carryOf(c).length === 0, "qolgani ham berildi — keyingi oyga hech narsa o'tmaydi", r.error ?? carryOf(c));
// To'liq yopilgan vedomost: qo'lga 0 edi, endi to'lanadigan summa paydo bo'ldi
setG(false, "PAID"); q(`update "PayrollLine" set net=0, "advanceDeducted"=1500000 where id=${lit(`${G}_l`)}`);
r = await advEdit("450000");
check(r.ok && fin(G)?.startsWith("50000/") && fin(G)?.endsWith("/APPROVED"), "yopilgan vedomostda qoldiq paydo bo'ldi — yana to'lovga ochildi", r.error ?? fin(G));
// Avval tuzatilib, yakunga o'tkazilmagan avans (eski qoida): summa o'sha-o'sha, tugma yakunni tuzatadi
setG(false, "APPROVED");
c = await calc(M2); check(carryOf(c)[0]?.amount === -50_000, "eski tahrir — hozircha farqi keyingi oyda", carryOf(c));
let ap = await kassa.get(`/avans/${S}`);
check(ap.status === 200 && /Oylikka qo('|&#x27;)shish/.test(ap.text) && !ap.text.includes("Avans qaytariladi"), "varaqada «Oylikka qo'shish» bor, «Qaytarish» yo'q", ap.status);
r = await advEdit("450000"); c = await calc(M2);
check(r.ok && fin(G) === "1050000/450000/1050000/450000/APPROVED" && carryOf(c).length === 0, "eski farq shu oy oyligiga o'tdi", r.error ?? fin(G));
r = await advEdit("450000"); check(r.ok && fin(G) === "1050000/450000/1050000/450000/APPROVED", "takror bosilsa ikki marta qo'shilmaydi", r.error ?? fin(G));
ap = await kassa.get(`/avans/${S}`); check(ap.text.includes("summani tahrirlash") && !/Oylikka qo('|&#x27;)shish/.test(ap.text) && !ap.text.includes("oylikdan ushlangan"), "sariq yozuv yo'qoldi");
q(`update "PayrollRun" set status='APPROVED' where id=${lit(H)}`);
r = await advEdit("500000"); check(/keyingi oy yakuni/.test(r.error ?? "") && amt() === 450_000 && fin(G)?.startsWith("1050000/"), "keyingi oy yopilgach avans tahriri rad", r.error);
q(`update "AdvanceLine" set amount=430000 where id=${lit(L)}`);
const rf = new FormData(); rf.set("note", "QA sinov");
r = await kadr.action(`${PA}#returnAction`, [G, undefined, rf], `/ish-haqi/${G}`);
check(/keyingi oy yakuni/.test(r.error ?? "") && q1(`select status from "PayrollRun" where id=${lit(G)}`) === "APPROVED", "farqi o'tgan yakun qoralamaga qaytmaydi", r.error);

// Tozalash
q(`delete from "AdvanceLine" where id=${lit(L)}`); q(`delete from "AdvanceSheet" where id=${lit(S)}`);
q(`delete from "PayrollRun" where id in (${lit(X)}, ${lit(F)}, ${lit(G)}, ${lit(H)})`); q(`delete from "CashTransaction" where id=${lit(ct)}`); q(`delete from "Employee" where id=${lit(E)}`);
summary("b-nocash-edit");
process.exit(process.exitCode ?? 0);
