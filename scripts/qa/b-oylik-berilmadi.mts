// QA (B) — oylik vedomostida «Berilmadi» (`refuseLines` / `unrefuseLine`): kassa yozuvisiz, vedomost yopiladi / qayta ochiladi,
// oy yakuni summasi keyingi oyga qo'shiladi, keyingi oy yopilgan eski vedomostda ham ishlaydi.
// Ishga tushirish: npx tsx scripts/qa/b-oylik-berilmadi.mts (b-all.sh ichida)
import { as, check, summary, q, q1, n1 } from "./b-client.mjs";

const PA = "(app)/ish-haqi/actions";
const kadr = await as("kadr"), dir = await as("direktor"), kassa = await as("kassa"), sklad = await as("sklad");
const tag = Date.now() % 1_000_000;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const kassaId = q1(`select id from "User" where login='test.kassa'`) ?? q1(`select id from "User" where role='CASHIER' limit 1`)!;
const Y = `20${40 + (tag % 50)}`, M1 = `${Y}-10`, M2 = `${Y}-11`;
const E = [`qa_br1_${tag}`, `qa_br2_${tag}`];
for (const e of E) q(`insert into "Employee" (id, "fullName", position, "tariffRate", "payType", "hiredAt", "isActive", "createdAt") values (${lit(e)}, ${lit(`QA Berilmadi ${e}`)}, 'QA', 0, 'SALARY', '2020-01-01', true, now())`);
const bd0 = { advances: [], rules: [] as unknown[], manual: [], warnings: [] };
const mk = (id: string, month: string, kind: string, status: string, emps: string[], bd: unknown = bd0) => {
  q(`insert into "PayrollRun" (id, "docNo", month, kind, status, gross, net, paid, "createdById", "calculatedAt", "createdAt", "updatedAt") values (${lit(id)}, ${lit(id)}, '${month}', '${kind}', '${status}', ${emps.length * 1_000_000}, ${emps.length * 1_000_000}, 0, ${lit(kassaId)}, now(), now(), now())`);
  for (const e of emps) q(`insert into "PayrollLine" (id, "runId", "employeeId", "payType", base, gross, net, paid, breakdown) values (${lit(`${id}_${e}`)}, ${lit(id)}, ${lit(e)}, 'SALARY', 1000000, 1000000, 1000000, 0, ${lit(JSON.stringify(bd))}::jsonb)`);
};
const F = `qa_brf_${tag}`, G = `qa_brg_${tag}`, X = `qa_brx_${tag}`;
const [l1, l2] = E.map((e) => `${F}_${e}`) as [string, string];
const st = (id: string) => q1(`select status from "PayrollRun" where id=${lit(id)}`);
const refusedOf = (l: string) => q1(`select coalesce("refuseReason",'-') from "PayrollLine" where id=${lit(l)}`);
const cash = () => n1(`select count(*) from "CashTransaction"`);
const refuse = (w: typeof kassa, run: string, ids: string[], why = "ta'tilda edi") => w.action(`${PA}#refuseLinesAction`, [run, ids, why], `/ish-haqi/${run}`);
const undo = (w: typeof kassa, run: string, l: string) => w.action(`${PA}#unrefuseLineAction`, [run, l], `/ish-haqi/${run}`);
const { calculate } = await import("../../src/lib/hr/payroll");
const carry = async (e: string) => (await calculate(M2, "FINAL", { employeeIds: [e] }))[0]!.breakdown.rules.filter((x) => /^O'tgan oydan/.test(x.rule));

console.log("\n1. Belgilash va qaytarish");
mk(F, M1, "FINAL", "DRAFT", E);
const c0 = cash();
let r = await refuse(kassa, F, [l1]); check(!r.ok && refusedOf(l1) === "-", "qoralamada belgilanmaydi", r.error);
q(`update "PayrollRun" set status='APPROVED' where id=${lit(F)}`);
let p = await kassa.get(`/ish-haqi/${F}`);
check(p.status === 200 && p.text.includes("Berilmadi"), "eski (tasdiqlangan) vedomostda tugma bor", p.status);
r = await refuse(kassa, F, [l1], " "); check(!r.ok && refusedOf(l1) === "-", "sababsiz rad", r.error);
r = await refuse(sklad, F, [l1]); check(!r.ok && refusedOf(l1) === "-", "sklad belgilay olmaydi", r.error);
r = await refuse(kassa, F, [l1]); check(r.ok && refusedOf(l1) === "ta'tilda edi" && st(F) === "APPROVED" && cash() === c0, "kassir belgiladi — kassa yozuvi yo'q, vedomost ochiq", r.error);
check(n1(`select count(*) from "AuditLog" where "entityId"=${lit(F)}`) === 1, "auditga yozildi");
r = await refuse(kassa, F, [l1]); check(!r.ok, "ikkinchi marta rad", r.error);
r = await kassa.action(`${PA}#payLineAction`, [F, l1, "", null, true], `/ish-haqi/${F}`); check(!r.ok && n1(`select paid from "PayrollLine" where id=${lit(l1)}`) === 0, "«Berilmadi» qatorga pul berilmaydi", r.error);
r = await kassa.action(`${PA}#payLineAction`, [F, l2, "", null, true], `/ish-haqi/${F}`);
check(r.ok && st(F) === "PAID" && n1(`select paid from "PayrollRun" where id=${lit(F)}`) === 1_000_000, "qolgani berildi — vedomost yopildi, to'langan faqat berilgani", r.error);
p = await kassa.get(`/ish-haqi/${F}`); check(p.status === 200 && p.text.includes("Qaytarish") && p.text.includes("berilmadi: 1 xodim"), "sahifada belgi, «Qaytarish» va jami bor", p.status);
r = await undo(sklad, F, l1); check(!r.ok, "sklad qaytara olmaydi", r.error);
r = await undo(kassa, F, l1); check(r.ok && refusedOf(l1) === "-" && st(F) === "APPROVED", "qaytarildi — vedomost yana ochiq", r.error);

console.log("\n2. Keyingi oyga o'tishi");
check((await carry(E[0]!)).length === 0, "berilmagan, lekin belgilanmagan qator o'tmaydi");
r = await refuse(kassa, F, [l1]);
const c = await carry(E[0]!);
check(r.ok && st(F) === "PAID" && c[0]?.amount === -1_000_000, "belgilandi — keyingi oy yakuniga 1 000 000 qo'shiladi", c);
check((await carry(E[1]!)).length === 0, "pul olgan xodimga qo'shilmaydi");
mk(G, M2, "FINAL", "DRAFT", [E[0]!]);
r = await kadr.action(`${PA}#submitAction`, [G], `/ish-haqi/${G}`); check(/o'tgan oydan qoldiq/.test(r.error ?? ""), "eskirgan keyingi oy tasdiqlanmaydi", r.error);
q(`update "PayrollLine" set breakdown=${lit(JSON.stringify({ ...bd0, rules: c }))}::jsonb where "runId"=${lit(G)}`);
q(`update "PayrollRun" set status='APPROVED' where id=${lit(G)}`);
r = await undo(kassa, F, l1); check(/qo'shilgan/.test(r.error ?? "") && refusedOf(l1) !== "-", "keyingi oyga qo'shilgan — qaytarilmaydi (ikki marta to'lanmasin)", r.error);

console.log("\n3. Keyingi oyi yopilgan eski vedomost");
q(`update "PayrollLine" set breakdown=${lit(JSON.stringify(bd0))}::jsonb where "runId"=${lit(G)}`);
r = await undo(kassa, F, l1); check(r.ok && st(F) === "APPROVED", "qo'shilmagan bo'lsa qaytariladi", r.error);
r = await refuse(kassa, F, [l1]); check(r.ok && refusedOf(l1) !== "-" && r.text.includes("yopilgan"), "keyingi oy yopiq — belgilandi, ogohlantirildi", r.error);

console.log("\n4. Avans / alohida to'lov va qoralamaga qaytarish");
mk(X, M1, "EXTRA", "APPROVED", E);
r = await refuse(kassa, X, E.map((e) => `${X}_${e}`)); check(r.ok && st(X) === "PAID" && n1(`select paid from "PayrollRun" where id=${lit(X)}`) === 0, "bir yo'la 2 xodim — vedomost yopildi", r.error);
r = await undo(kassa, X, `${X}_${E[0]}`);
const fd = new FormData(); fd.set("note", "QA sinov");
r = await dir.action(`${PA}#returnAction`, [X, undefined, fd], `/ish-haqi/${X}`);
check(r.ok && st(X) === "DRAFT" && n1(`select count(*) from "PayrollLine" where "runId"=${lit(X)} and "refusedAt" is not null`) === 0, "qoralamaga qaytganda belgilar tozalandi", r.error);
check(cash() === c0, "kassaga hech narsa yozilmadi");

q(`delete from "PayrollRun" where id in (${lit(F)}, ${lit(G)}, ${lit(X)})`); q(`delete from "Employee" where id in (${E.map(lit).join(",")})`);
summary("b-oylik-berilmadi");
process.exit(process.exitCode ?? 0);
