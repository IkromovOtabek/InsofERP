// QA (B) — Logistika moliya (alohida hisob, 2026-11-12): faqat direktor, ish boshqaruvchi va mexanik ko'radi; logistika
// hisobidagi pul zavod kassasiga tushmaydi, zavod hisobidan berilgani kassada hujjatga bog'langan qator bo'ladi; o'tkazma
// zavod → logistika; logistika so'rovining (transport, reys haqi) pulini kassir emas, ish boshqaruvchi beradi (manba tanlab);
// oylik reys haqi logistika hisobidan to'lansa zavod vedomostiga tushmaydi, bekor qilinsa qaytadi.
// Ishga tushirish: npx tsx scripts/qa/b-logi-moliya.mts (b-all.sh ichida)
import { as, check, summary, fd, q, q1, n1, token } from "./b-client.mjs";

const LM = "(app)/logistika/moliya/actions";
const MX = "(app)/mexanik-sorovlar/actions";
const P = "/logistika/moliya?tab=jurnal";
const prorab = await as("prorab"), mexanik = await as("mexanik"), disp = await as("dispetcher"), logist = await as("logistika");
const kassa = await as("kassa"), buh = await as("buh");
const { tripPayByDriver } = await import("../../src/lib/driver-trip-pay");
const { dateTime } = await import("../../src/lib/format");
const tag = Date.now() % 1_000_000;
/** So'rov raqami haqiqiy ko'rinishda (MX-YYYY-…): ekranda shu ko'rinishdagi raqam olib tashlanadi */
const num = String(tag).padStart(6, "0");
/** Bazadagi vaqt ekrandagi ko'rinishda: «23/12/2026 14:32» (baza UTC'da saqlaydi) */
const moment = (sql: string) => dateTime(new Date(`${q1(sql)!.replace(" ", "T")}Z`));
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const from = new Date(now.getFullYear(), now.getMonth(), 1), to = new Date(now.getFullYear(), now.getMonth() + 1, 1);

const LACC = q1(`select id from "LogisticsAccount" where "isActive" order by "createdAt" limit 1`);
check(!!LACC, "sukut logistika hisobi bor (migratsiya)");
const L = `L:${LACC}`;
const cashAcc = q1(`select id from "CashAccount" where type='CASH' and "isActive" order by name limit 1`)!;
const userId = (login: string) => q1(`select id from "User" where login=${lit(login)}`)!;
const prorabId = userId("test.prorab"), mexId = userId("test.mexanik");
const veh = q1(`select id from "Vehicle" where "isActive" and not external order by plate limit 1`)!;
// Zavod kassasiga yetarli pul (o'tkazma va chiqim qoldiqdan oshmasin)
q(`insert into "CashTransaction" (id, date, type, "cashAccountId", amount, category, "createdById", "createdAt") values ('qa_lm_seed_${tag}', now(), 'INCOME', ${lit(cashAcc)}, 50000000, 'Boshqa tushum', ${lit(prorabId)}, now())`);
const cashBal = () => n1(`select coalesce(sum(case when type='INCOME' then amount else -amount end),0) from "CashTransaction" where "cashAccountId"=${lit(cashAcc)} and "cancelledAt" is null`)
  + n1(`select coalesce(sum(amount),0) from "Payment" where "cashAccountId"=${lit(cashAcc)}`);
const logiBal = () => n1(`select coalesce(sum(case when type='INCOME' then amount else -amount end),0) from "LogisticsTx" where "accountId"=${lit(LACC!)} and "cancelledAt" is null`);
const lastLm = () => q1(`select id from "LogisticsTx" order by "createdAt" desc limit 1`)!;
const tx = (o: Record<string, string | number>) => fd({ date: today, clientToken: token(), ...o });

// ── Kim ko'radi ──
for (const [c, name, ok] of [[prorab, "ish boshqaruvchi", true], [mexanik, "mexanik", true], [disp, "dispetcher", false], [logist, "logistika", false], [buh, "buxgalteriya", false], [kassa, "kassir", false]] as const) {
  const g = await c.get("/logistika/moliya?tab=jurnal");
  const seen = g.status === 200 && g.text.includes("Chiqim — logistika hisobidan");
  check(seen === ok, `${name}: Logistika moliya ${ok ? "ochiladi" : "yopiq"}`, g.status);
}

// ── O'tkazma: zavod kassasidan logistika hisobiga ──
let c0 = cashBal(), l0 = logiBal();
let r = await prorab.action(`${LM}#addTx`, [undefined, tx({ type: "INCOME", category: "Zavod hisobidan o'tkazma", source: L, fromCashAccountId: cashAcc, amount: 1000000 })], P);
check(r.ok, "o'tkazma: zavod → logistika yozildi", r.error ?? r.text.slice(0, 200));
const tr = lastLm();
check(logiBal() - l0 === 1000000 && c0 - cashBal() === 1000000, "o'tkazma: logistika +1 mln, zavod kassasi −1 mln");
check(n1(`select count(*) from "CashTransaction" where "refType"='LogisticsTx' and "refId"=${lit(tr)} and type='EXPENSE'`) === 1, "o'tkazma: kassada hujjatga bog'langan bitta qator");

// ── Logistika boshlig'i (spend, 2026-11-26): jami pulni ko'radi, faqat logistika hisobidan o'zi chiqim qiladi ──
// Qoldiq hisoblanadi (Tushum − Xarajat − Oylik): chiqim uchun tushum kerak — bugungi kirimli qator (oxirida bekor qilinadi)
const QYQ = `qa_lm_rev_${tag}`;
q(`insert into "LogisticsEntry" (id, "docNo", date, "vehicleId", trips, revenue, "revenueType", dropoff, note, "createdById", "createdAt") values (${lit(QYQ)}, ${lit(`QY-QAR-${tag}`)}, now(), ${lit(veh)}, 1, 900000000, 'OBJECT', 'QA tushum', 'QA tushum', ${lit(prorabId)}, now())`);
{
  const g = await logist.get("/logistika/moliya");
  check(g.status === 200 && g.text.includes("Qoldiq") && !g.text.includes("Chiqim — logistika hisobidan"), "logistika boshlig'i: kassa qoldig'i ko'rinadi, to'liq moliya yopiq", g.status);
  const l1 = logiBal(), c1 = cashBal();
  let rs = await logist.action(`${LM}#spendTx`, [undefined, tx({ category: "Yo'l kira, shtraf", source: L, counterparty: "QA logist", amount: 50000 })], "/logistika/moliya");
  check(rs.ok && l1 - logiBal() === 50000 && cashBal() === c1, "logistika boshlig'i: logistika hisobidan chiqim yozildi, kassa o'zgarmadi", rs.error ?? rs.text.slice(0, 200));
  rs = await logist.action(`${LM}#spendTx`, [undefined, tx({ category: "Yo'l kira, shtraf", source: cashAcc, amount: 1000 })], "/logistika/moliya");
  check(!rs.ok, "logistika boshlig'i: zavod kassasidan chiqim qila olmaydi");
  rs = await logist.action(`${LM}#spendTx`, [undefined, tx({ category: "Yo'l kira, shtraf", source: L, amount: 5000000000 })], "/logistika/moliya");
  check(!rs.ok, "logistika boshlig'i: qoldiqdan ortiq chiqim yo'q");
  rs = await disp.action(`${LM}#spendTx`, [undefined, tx({ category: "Yo'l kira, shtraf", source: L, amount: 1000 })], "/logistika/moliya");
  check(!rs.ok, "dispetcher: chiqim qila olmaydi");
}

// ── Logistika hisobidan chiqim: kassaga tushmaydi, mashina ta'miri Foydaga (transport xarajati) ──
c0 = cashBal(); l0 = logiBal();
r = await prorab.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Ta'mir", source: L, vehicleId: veh, counterparty: "QA usta", amount: 300000 })], P);
check(r.ok, "chiqim: logistika hisobidan yozildi", r.error ?? r.text.slice(0, 200));
const ex1 = lastLm();
check(l0 - logiBal() === 300000 && cashBal() === c0, "chiqim: logistika −300 ming, zavod kassasi o'zgarmadi");
check(n1(`select count(*) from "CashTransaction" where "refId"=${lit(ex1)}`) === 0, "chiqim: kassaga qator yozilmadi");
const te1 = q1(`select "transportExpenseId" from "LogisticsTx" where id=${lit(ex1)}`);
check(!!te1 && n1(`select count(*) from "TransportExpense" where id=${lit(te1 ?? "")} and kind='REPAIR' and "cancelledAt" is null`) === 1, "chiqim: mashina ta'miri transport xarajatiga tushdi");
check(/^LM-\d{4}-\d{5}$/.test(q1(`select "docNo" from "LogisticsTx" where id=${lit(ex1)}`) ?? ""), "hujjat raqami LM-YYYY-00001");
check(n1(`select count(*) from "AuditLog" where entity='LogisticsTx' and "entityId"=${lit(ex1)}`) >= 1, "yozuv AuditLog'da");

r = await prorab.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Yo'l kira, shtraf", source: L, amount: 999999999 })], P);
check(/yetarli pul yo'q/.test(r.error ?? ""), "chiqim: logistika qoldig'idan oshsa rad etildi", r.error);

// ── «Boshqa» toifasi va To'lovlar tabi yo'q (2026-12-24) ──
{
  const before = lastLm();
  r = await prorab.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Boshqa chiqim", source: L, amount: 1000 })], P);
  check(!r.ok && /Toifani tanlang/.test(r.error ?? "") && lastLm() === before, "«Boshqa chiqim» toifasi bilan yozib bo'lmaydi", r.error);
  const j = await prorab.get(P), o = await prorab.get("/logistika/moliya?tab=tolov");
  check(j.status === 200 && !j.text.includes("Boshqa chiqim") && !j.text.includes("tab=tolov"), "Kirim-chiqim: «Boshqa chiqim» toifasi va To'lovlar tugmasi yo'q", j.status);
  check(o.status === 200 && o.text.includes("Tushum tarkibi") && !o.text.includes("Oylik reys haqi —"), "eski To'lovlar havolasi — Umumiy ochiladi", o.status);
  const { spendPurposes, purposeOf } = await import("../../src/lib/logi-spend"), { expenseLabel } = await import("../../src/lib/logistics");
  const c = (key: string, cat: string, note: string | null, cost: number) => ({ key, cat, note, who: null, cost, amount: cost, fuel: false, date: new Date(), when: "", vehicleId: null });
  const old = [c("X1", expenseLabel({ kind: "OTHER", note: "Boshqa xarajat · 01A" }), "Boshqa xarajat · 01A", 10), c("X2", expenseLabel({ kind: "OTHER", note: "Vulkanizatsiya · 01A" }), "Vulkanizatsiya · 01A", 20), c("L3", "Toifasi yozilmagan", null, 30)];
  const ps = spendPurposes(old);
  check(old.map(purposeOf).join() === "yol,balon,yozilmagan" && ps.every((p) => p.label !== "Boshqa") && ps.reduce((a, p) => a + p.sum, 0) === 60, "eski «Boshqa» yozuvlar o'z yo'nalishida, jami yo'qolmaydi", ps.map((p) => `${p.label} ${p.sum}`));
}

// ── Zavod kassasidan chiqim: kassada qisqa qator, logistika hisobi o'zgarmaydi ──
c0 = cashBal(); l0 = logiBal();
r = await prorab.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Yoqilg'i", source: cashAcc, amount: 200000 })], P);
check(r.ok, "chiqim: zavod kassasidan yozildi", r.error ?? r.text.slice(0, 200));
const ex2 = lastLm();
check(c0 - cashBal() === 200000 && logiBal() === l0, "zavod chiqimi: kassa −200 ming, logistika hisobi o'zgarmadi");
check(q1(`select category from "CashTransaction" where "refType"='LogisticsTx' and "refId"=${lit(ex2)}`) === "Transport", "zavod chiqimi: kassada «Transport» qatori, hujjatga bog'langan");

// ── Huquq: dispetcher va kassir yoza olmaydi ──
r = await disp.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Ta'mir", source: L, amount: 1000 })], P);
check(!r.ok, "dispetcher logistika moliyaga yoza olmaydi");
r = await kassa.action(`${LM}#addTx`, [undefined, tx({ type: "EXPENSE", category: "Ta'mir", source: cashAcc, amount: 1000 })], P);
check(!r.ok, "kassir logistika moliyaga yoza olmaydi");

// ── Bekor qilish: pul qaytadi, transport xarajati ham bekor ──
l0 = logiBal();
r = await prorab.action(`${LM}#cancelTx`, [ex1, undefined, fd({ reason: "QA xato yozuv" })], P);
check(r.ok, "chiqim bekor qilindi", r.error ?? r.text.slice(0, 200));
check(logiBal() - l0 === 300000, "bekor: logistika hisobiga 300 ming qaytdi");
check(n1(`select count(*) from "TransportExpense" where id=${lit(te1 ?? "")} and "cancelledAt" is not null`) === 1, "bekor: transport xarajati ham bekor");
c0 = cashBal();
r = await prorab.action(`${LM}#cancelTx`, [ex2, undefined, fd({ reason: "QA xato yozuv" })], P);
check(r.ok && cashBal() - c0 === 200000, "zavod chiqimi bekor: kassaga 200 ming qaytdi", r.error);

// ── Mexanik so'rovi: logistika so'rovini ish boshqaruvchi beradi, kassir emas ──
const MR = `qa_lm_mx_${tag}`, MF = `qa_lm_mf_${tag}`;
q(`insert into "MechanicRequest" (id, "docNo", target, "vehicleId", problem, amount, note, status, "createdById", "decidedById", "decidedAt", "createdAt")
   values (${lit(MR)}, 'MX-2098-${num}', 'TRANSPORT', ${lit(veh)}, 'Ta''mir', 100000, 'QA transport ta''miri', 'APPROVED', ${lit(mexId)}, ${lit(prorabId)}, now(), now())`);
q(`insert into "MechanicRequest" (id, "docNo", target, object, problem, amount, note, status, "createdById", "decidedById", "decidedAt", "createdAt")
   values (${lit(MF)}, 'MX-2099-${num}', 'FACTORY', 'Kompressor', 'Ta''mir', 70000, 'QA zavod ta''miri', 'APPROVED', ${lit(mexId)}, ${lit(prorabId)}, now(), now())`);
let g = await kassa.get("/mexanik-sorovlar?tab=APPROVED");
check(g.status === 200 && !g.text.includes(`/mexanik-sorovlar/${MR}`) && g.text.includes(`/mexanik-sorovlar/${MF}`), "kassir ro'yxatida faqat zavod so'rovi (logistika so'rovi yo'q)");
check(!g.text.includes(`MX-2099-${num}`) && g.text.includes(moment(`select "createdAt" from "MechanicRequest" where id=${lit(MF)}`)), "so'rovlar ro'yxatida raqam emas, sana va vaqt");
r = await kassa.action(`${MX}#pay`, [MR, undefined, fd({ cashAccountId: cashAcc })], `/mexanik-sorovlar/${MR}`);
check(!r.ok, "kassir logistika so'rovini to'lay olmaydi", r.error);
r = await prorab.action(`${MX}#payLogi`, [MF, undefined, fd({ cashAccountId: L })], `/mexanik-sorovlar/${MF}`);
check(!r.ok, "zavod so'rovi logistika hisobidan to'lanmaydi", r.error);
l0 = logiBal(); c0 = cashBal();
r = await prorab.action(`${MX}#payLogi`, [MR, undefined, fd({ cashAccountId: L })], `/mexanik-sorovlar/${MR}`);
check(r.ok, "ish boshqaruvchi logistika so'rovini logistika hisobidan berdi", r.error ?? r.text.slice(0, 200));
check(q1(`select status from "MechanicRequest" where id=${lit(MR)}`) === "PAID" && !!q1(`select "logisticsTxId" from "MechanicRequest" where id=${lit(MR)}`) && !q1(`select "cashTxId" from "MechanicRequest" where id=${lit(MR)}`), "so'rov PAID, logistika yozuviga bog'langan, kassa qatori yo'q");
check(l0 - logiBal() === 100000 && cashBal() === c0, "so'rov puli: logistika −100 ming, zavod kassasi o'zgarmadi");
check(n1(`select count(*) from "TransportExpense" where note like 'MX-2098-${num}%'`) === 1, "so'rov: transport xarajati bir marta yozildi");
r = await kassa.action(`${MX}#pay`, [MF, undefined, fd({ cashAccountId: cashAcc })], `/mexanik-sorovlar/${MF}`);
check(r.ok && !!q1(`select "cashTxId" from "MechanicRequest" where id=${lit(MF)}`), "kassir zavod so'rovini kassadan berdi (avvalgidek)", r.error);

// ── Jurnal: qayerdan bo'lmasin — hammasi; zavod so'rovi jurnalga kirmaydi ──
g = await prorab.get(P);
const doc = (id: string) => q1(`select "docNo" from "LogisticsTx" where id=${lit(id)}`)!;
check(g.status === 200 && g.text.includes(tr) && g.text.includes(`/mexanik-sorovlar/${MR}`) && !g.text.includes(`/mexanik-sorovlar/${MF}`), "jurnal: o'tkazma va logistika so'rovi bor, zavod so'rovi yo'q");
check(!g.text.includes(doc(tr)) && !g.text.includes(`MX-2098-${num}`) && g.text.includes(moment(`select "createdAt" from "LogisticsTx" where id=${lit(tr)}`)), "jurnalda raqam emas, sana va vaqt");

// ── Oylik reys haqi: logistika hisobidan to'lansa vedomostga tushmaydi, bekor qilinsa qaytadi ──
const pos = q1(`select name from "WorkPosition" where "isDriver" and "isActive" order by name limit 1`) ?? "Haydovchi";
const DRV = `qa_lm_drv_${tag}`;
q(`insert into "Employee" (id, "fullName", position, "isActive", "createdAt") values (${lit(DRV)}, 'QA LM Haydovchi ${tag}', ${lit(pos)}, true, now())`);
q(`insert into "LogisticsEntry" (id, "docNo", date, "driverId", "vehicleId", trips, "payAmount", "payType", "payApprovedAt", "payApprovedById", note, "createdById", "createdAt")
   values ('qa_lm_e_${tag}', 'QY-QA-${tag}', now(), ${lit(DRV)}, ${lit(veh)}, 1, 250000, 'PAYROLL', now(), ${lit(prorabId)}, 'QA oylik haq', ${lit(prorabId)}, now())`);
const inPayroll = async () => (await tripPayByDriver(from, to, [DRV])).get(DRV)?.sum ?? 0;
check((await inPayroll()) === 250000, "oylik haq vedomostga tushadi (to'lanmagan)");
const locked = n1(`select count(*) from "PayrollRun" where month=${lit(month)} and kind='FINAL' and status in ('SUBMITTED','APPROVED','PAID')`) > 0;
if (!locked) {
  const dirPay = await as("direktor");
  r = await dirPay.action(`${LM}#payMonth`, [month, DRV, undefined, fd({ source: L })], "/ish-haqi");
  check(r.ok, "oylik reys haqi logistika hisobidan to'landi", r.error ?? r.text.slice(0, 200));
  const mp = q1(`select "payLogiTxId" from "LogisticsEntry" where id='qa_lm_e_${tag}'`);
  check(!!mp && (await inPayroll()) === 0, "to'langan haq zavod vedomostiga tushmaydi");
  r = await prorab.action(`${LM}#cancelTx`, [mp!, undefined, fd({ reason: "QA qaytarish" })], P);
  check(r.ok && (await inPayroll()) === 250000, "bekor qilinsa haq yana vedomostga qaytadi", r.error);
} else check(true, "shu oy vedomosti tasdiqlangan — oylik to'lov tekshiruvi o'tkazib yuborildi");

// ── Skladdan berilgani xarajat emas (2026-12-23): xarajat — kassadan yoqilg'iga to'langan pul; sklad transportga zapchast va
//    haydovchiga yoqilg'i bersa — faqat sklad yozuvi (logistika hisobi, zavod kassasi va mashina xarajati o'zgarmaydi). Pul nimaga
//    ketgani, kimga berilgani, kim ishlatgani va kimda turgani — «Xarajat nimaga ketdi» tabida ──
const { logiSpend } = await import("../../src/lib/logi-spend"), { shortName } = await import("../../src/lib/hr-docs");
const sklad = await as("sklad"), dir = await as("direktor");
const RX = "(app)/stock/rasxod/actions", SP = "/logistika/moliya?tab=xarajat";
const wh = q1(`select id from "Warehouse" where "isActive" order by "isDefault" desc limit 1`)!;
const MAT = `qa_lm_zap_${tag}`, DT = `qa_lm_dt_${tag}`, V2 = `qa_lm_v_${tag}`, D2 = `qa_lm_d2_${tag}`, PLATE = `QL${tag}`;
const pay = (id: string, sum: number) => q(`insert into "CashTransaction" (id, date, type, "cashAccountId", amount, category, "subCategory", note, "createdById", "createdAt")
  values (${lit(`qa_lm_${id}_${tag}`)}, now(), 'EXPENSE', ${lit(cashAcc)}, ${sum}, 'Transport', 'Yoqilg''i', 'QA solyarka puli', ${lit(prorabId)}, now())`);
q(`insert into "Material" (id, code, name, unit, category, "unitPrice", "isActive", "createdAt") values
  (${lit(MAT)}, 'QA-ZAP-${tag}', 'QA zapchast ${tag}', 'dona', 'AVTO_ZAPCHAST', 120000, true, now()), (${lit(DT)}, 'QA-DT-${tag}', 'QA dizel ${tag}', 'l', 'AVTO_ZAPCHAST', 15000, true, now())`);
q(`insert into "StockMove" (id, date, type, "warehouseId", "materialId", qty, "unitCost", "createdById", "createdAt") values
  ('qa_lm_zr_${tag}', now() - interval '1 day', 'RECEIPT', ${lit(wh)}, ${lit(MAT)}, 10, 100000, ${lit(prorabId)}, now()), ('qa_lm_dr_${tag}', now() - interval '1 day', 'RECEIPT', ${lit(wh)}, ${lit(DT)}, 200, 15000, ${lit(prorabId)}, now())`);
// Mashina normasi 40 l / 100 km; haydovchi bugun 100 km yurgan (norma 40 l), varaqqa 60 l zapravka yozilgan
q(`insert into "Vehicle" (id, plate, type, "isActive", "fuelType", "fuelNormL100") values (${lit(V2)}, ${lit(PLATE)}, 'TRUCK', true, 'DIESEL', 40)`);
q(`insert into "Employee" (id, "fullName", position, "isActive", "createdAt") values (${lit(D2)}, 'QA LM Shofyor ${tag}', ${lit(pos)}, true, now())`);
q(`insert into "LogisticsEntry" (id, "docNo", date, "driverId", "vehicleId", trips, km, note, "createdById", "createdAt") values ('qa_lm_e2_${tag}', 'QY-QB-${tag}', now(), ${lit(D2)}, ${lit(V2)}, 1, 100, 'QA yoqilg''i', ${lit(prorabId)}, now())`);
pay("eski", 900000000); // bazadagi oldingi zapravkalar puli — keyingi to'lov to'liq xarajatga tushsin
const spend = () => logiSpend(from, to);
const s0 = await spend();
q(`insert into "FuelLog" (id, date, "vehicleId", "driverId", "fuelType", liters, "pricePerL", amount, "createdById", "createdAt", "entryId") values ('qa_lm_f_${tag}', now(), ${lit(V2)}, ${lit(D2)}, 'DIESEL', 60, 15000, 900000, ${lit(prorabId)}, now(), 'qa_lm_e2_${tag}')`);
pay("yangi", 1500000);
const s1 = await spend(), near = (x: number, y: number) => Math.abs(x - y) < 0.01;
check(near(s1.total - s0.total, 1500000) && near(s1.cash - s0.cash, 1500000), "xarajat: kassadan yoqilg'iga to'langan 1,5 mln qo'shildi (varaqdagi 60 l zapravka ustiga qo'shilmadi)", [s1.total - s0.total, s1.cash - s0.cash]);

l0 = logiBal(); c0 = cashBal();
const expN = () => n1(`select count(*) from "TransportExpense"`), lmN = () => n1(`select count(*) from "LogisticsTx"`), exp0 = expN(), lm0 = lmN();
const give = async (to: string, m: string, qty: string) => {
  const res = await sklad.action(`${RX}#createRasxod`, [undefined, fd({ warehouseId: wh, to, date: today, clientToken: token(), "materialId[]": [m], "qty[]": [qty] })], "/stock/rasxod/new");
  check(!res.error && /saved=1/.test(res.redirect ?? ""), `sklad: ${to.slice(0, 2)} ga chiqim yozdi (${m === DT ? "100 l dizel" : "3 dona zapchast"})`, res.error ?? res.redirect ?? String(res.status));
  return q1(`select "refId" from "StockMove" where "materialId"=${lit(m)} and "refType"='Issue'`) ?? "";
};
const zRef = await give(`v:${veh}`, MAT, "3"), fRef = await give(`e:${D2}`, DT, "100");
check(n1(`select count(*) from "StockMove" where "refType"='Issue' and "refId"=${lit(zRef)} and type='ISSUE' and "vehicleId"=${lit(veh)}`) === 1, "zapchast: ISSUE qatorida vehicleId = transport");
const s2 = await spend();
check(near(s2.total, s1.total) && near(s2.cash, s1.cash) && logiBal() === l0 && cashBal() === c0 && expN() === exp0 && lmN() === lm0,
  "skladdan berilgani xarajat emas: Xarajat, logistika hisobi, zavod kassasi va mashina xarajati o'zgarmadi", [s2.total - s1.total, logiBal() - l0, cashBal() - c0, expN() - exp0, lmN() - lm0]);
const h2 = s2.fuel.holders.find((h) => h.key === `v:${V2}` && h.kind === "DIESEL"), dz = (s: typeof s2) => s.fuel.flows.find((f) => f.kind === "DIESEL");
check(!!h2 && h2.given === 100 && h2.used === 40 && h2.held === 60 && h2.unwritten === 40, "haydovchiga berilgan 100 l mashinasida: ishlatdi 40, qo'lida 60, varaqqa yozilmagan 40", h2 && [h2.given, h2.used, h2.held, h2.unwritten]);
check(near((dz(s1)?.stock ?? 0) - (dz(s2)?.stock ?? 0), 100), "skladdagi dizel 100 l kamaydi", [dz(s1)?.stock, dz(s2)?.stock]);
check(s2.fuel.flows.every((f) => Math.abs(f.stock0 + f.held0 + f.bought + f.noStock + f.adjust - f.used - f.held - f.stock) < 0.01), "yoqilg'i tengligi: boshida + olindi = ishlatildi + qo'lda + skladda", s2.fuel.flows);
const zh = s2.parts.holders.find((h) => h.key === `v:${veh}`)?.items.find((i) => i.name === `QA zapchast ${tag}`);
check(zh?.q === 3 && zh.sum === 360000, "zapchast kimga berilgani: transportda 3 dona, 360 000 so'm (faqat ko'rsatish uchun)", zh);

g = await prorab.get(SP);
const kim = `kim=${encodeURIComponent(`v:${V2}|DIESEL`)}`;
check(g.status === 200 && g.text.includes(PLATE) && g.text.includes(kim) && g.text.includes("40 l varaqqa yozilmagan") && g.text.includes(`QA zapchast ${tag} 3 dona`), "«Xarajat nimaga ketdi»: mashina, qo'lidagi yoqilg'i va berilgan zapchast ko'rinadi", g.status);
g = await prorab.get(`${SP}&${kim}`);
check(g.status === 200 && g.text.includes("zapravka qilib yozilmagan") && g.text.includes(shortName(`QA LM Shofyor ${tag}`)), "yoqilg'i paneli: haydovchi, oldi, ishlatdi, qo'lida", g.status);
g = await prorab.get(`${SP}&mol=${encodeURIComponent(`v:${veh}`)}`);
check(g.status === 200 && g.text.includes(`zap=${zRef}`), "zapchast paneli: chiqim hujjatiga o'tiladi (zap=)", g.status);
g = await prorab.get(`${SP}&zap=${zRef}`);
check(g.status === 200 && g.text.includes("Skladdan berilgan —") && g.text.includes(`QA zapchast ${tag}`), "chiqim hujjati paneli: zapchast nomi va manbasi", g.status);
g = await prorab.get(`${SP}&zap=boshqa-${tag}`);
check(g.status === 200 && !g.text.includes("Skladdan berilgan —"), "sahifada yo'q hujjat id'si bilan panel ochilmaydi", g.status);
g = await prorab.get(P);
check(g.status === 200 && !g.text.includes(`QA zapchast ${tag}`), "Kirim-chiqim jurnalida sklad chiqimi yo'q", g.status);
for (const [c, name] of [[logist, "logistika boshlig'i"], [disp, "dispetcher"], [buh, "buxgalteriya"]] as const) {
  g = await c.get(SP);
  check(!g.text.includes(kim) && !g.text.includes("40 l varaqqa yozilmagan"), `${name}: «Xarajat nimaga ketdi» yopiq`, g.status);
}
// Dispetcher ombori: o'ziga oladi, mashinaga beradi — zapchast xarajat bo'lmaydi, yoqilg'i zapravka bo'lib yoziladi (puli kassadan to'langan)
{
  const DX = "(app)/stock/dispetcher/actions", DP = "/stock/dispetcher", held = (m: string) => n1(`select coalesce(sum(qty),0) from "StockMove" where "warehouseId"='dispetcher' and "materialId"=${lit(m)}`);
  r = await disp.action(`${DX}#takeAction`, [undefined, fd({ warehouseId: wh, rows: JSON.stringify([{ materialId: MAT, qty: 2 }, { materialId: DT, qty: 50 }]), clientToken: token() })], DP);
  check(r.ok && held(MAT) === 2 && held(DT) === 50, "dispetcher o'ziga oldi: 2 dona zapchast, 50 l dizel", r.error ?? [held(MAT), held(DT)]);
  for (const [m, qty] of [[MAT, 2], [DT, 50]] as const) {
    r = await disp.action(`${DX}#issueAction`, [undefined, fd({ vehicleId: V2, materialId: m, qty, date: today, driverId: D2, clientToken: token() })], DP);
    check(r.ok, `dispetcher mashinaga berdi (${m === DT ? "50 l dizel" : "2 dona zapchast"})`, r.error ?? r.text.slice(0, 200));
  }
  const refOf = (m: string) => q1(`select "refId" from "StockMove" where "materialId"=${lit(m)} and "refType" in ('DispatchPart','DispatchFuel') and "vehicleId"=${lit(V2)}`) ?? "";
  const sd = await spend(), hd = sd.fuel.holders.find((h) => h.key === `v:${V2}` && h.kind === "DIESEL");
  check(near(sd.total, s1.total) && expN() === exp0 && lmN() === lm0 && logiBal() === l0, "dispetcher bergani ham xarajat emas: Xarajat va mashina xarajati o'zgarmadi", [sd.total - s1.total, expN() - exp0]);
  check(hd?.given === 150 && hd.held === 110 && hd.unwritten === 40, "dispetcher bergan 50 l ham mashina qo'lida, zapravka bo'lib varaqda turibdi", hd && [hd.given, hd.held, hd.unwritten]);
  check(sd.parts.holders.find((h) => h.key === `v:${V2}`)?.sum === 240000, "dispetcher bergan zapchast shu mashinada: 2 × 120 000", sd.parts.holders.find((h) => h.key === `v:${V2}`)?.sum);
  g = await disp.get(DP);
  check(g.status === 200 && g.text.includes(PLATE), "dispetcher jurnalida mashina raqami ko'rinadi", g.status);
  for (const m of [MAT, DT]) { r = await disp.action(`${DX}#cancelIssueAction`, [refOf(m), "QA bekor"], DP); check(r.ok, "dispetcher berganini bekor qildi", r.error); }
  r = await disp.action(`${DX}#cancelIssueAction`, [refOf(MAT), "QA takror"], DP);
  check(!r.ok && /allaqachon/.test(r.error ?? "") && held(MAT) === 2 && held(DT) === 50, "ikkinchi bekor rad etildi, mol dispetcher omborida bir marta qaytdi", r.error ?? [held(MAT), held(DT)]);
  check(n1(`select count(*) from "FuelLog" where "vehicleId"=${lit(V2)} and station is not null and "cancelledAt" is null`) === 0, "bekor qilingan yoqilg'i zapravkasi ham bekor");
}
for (const ref of [zRef, fRef]) { r = await dir.action(`${RX}#cancelRasxod`, [ref, "QA bekor"], "/stock/rasxod"); check(!r.error, "sklad chiqimi bekor qilindi", r.error); }
const s3 = await spend(), left = (m: string) => n1(`select coalesce(sum(qty),0) from "StockMove" where "materialId"=${lit(m)}`);
check(near(s3.total, s1.total) && logiBal() === l0 && left(MAT) === 10 && left(DT) === 200, "bekor: mol skladga qaytdi, xarajat baribir o'zgarmadi", [s3.total - s1.total, left(MAT), left(DT)]);
q(`update "CashTransaction" set "cancelledAt"=now(), "cancelReason"='QA' where id in ('qa_lm_eski_${tag}', 'qa_lm_yangi_${tag}')`);

// ── Boshqa sahifalar: dispetcherga jami xarajat / foyda ko'rinmaydi, ish boshqaruvchiga ko'rinadi ──
g = await disp.get(`/logistika/transport/${veh}`);
check(g.status === 200 && !g.text.includes("Jami xarajat"), "transport kartasi: dispetcherga jami xarajat va foyda yo'q", g.status);
g = await logist.get("/logistika/transport");
check(g.status === 200 && !g.text.includes(">Foyda<"), "transport ro'yxati: logistikaga foyda ustuni yo'q", g.status);
g = await buh.get("/bi-tahlil/logistika/avtotransport");
check(g.status !== 200 || !g.text.includes("Avtotransport tahlili"), "Tahlil → Avtotransport buxgalteriyaga yopiq", g.status);

q(`update "LogisticsEntry" set "cancelledAt"=now(), "cancelReason"='QA' where id=${lit(QYQ)}`);
summary("b-logi-moliya");
