// QA (B) — Haydovchilar tabeli → «Hisob varag'i» (dispetcher Excel'i, mashina bo'yicha varaq): ECO'ga tushmagan reys qo'lda
// qator bo'lib yoziladi (zapravka `FuelLog`, ta'mir/zapchast/vulkanizator `TransportExpense` shu qatorga bog'lanadi),
// bekor qilinsa ular ham bekor bo'ladi; reys qatorida ECO bermagan km / baraban soati qo'lda yoziladi; reysi yo'q mashinaning
// xarajati «reyssiz» qator bo'lib ko'rinadi. Logistika va dispetcher (`logistika.ledger`), sklad — yo'q.
// Yoqilg'i xarajati = zapravka puli: kassadagi yoqilg'i to'lovi unga qo'shilmaydi, faqat zapravka qilib yozilmagan qismi
// alohida xarajat. Yoqilg'i qoldig'i formada va tahrir oynasida varaqdagi bilan bir xil (2026-12-23).
// Ishga tushirish: npx tsx scripts/qa/b-logi-ledger.mts (b-all.sh ichida)
import { as, check, summary, fd, q, q1, n1, token } from "./b-client.mjs";

const LA = "(app)/logistika/actions";
const disp = await as("dispetcher"), logist = await as("logistika"), sklad = await as("sklad"), prorab = await as("prorab");
const { driverLedger, fuelBalanceAt, openFuelPays } = await import("../../src/lib/driver-ledger");
const { fuelUse } = await import("../../src/lib/ledger-totals");
const { ledgerEditData } = await import("../../src/lib/ledger-edit");
const { avtoReport } = await import("../../src/lib/fin-report/avto");
const { noSerial, opAt } = await import("../../src/lib/format");
const tag = Date.now() % 1_000_000;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const from = new Date(now.getFullYear(), now.getMonth(), 1), to = new Date(now.getFullYear(), now.getMonth() + 1, 1);

// Metanli test mashinasi (norma: 100 km ga 50 m³, soatiga 4 m³) va haydovchi
const pos = q1(`select name from "WorkPosition" where "isDriver" and "isActive" order by name limit 1`) ?? "Haydovchi";
const DRV = `qa_ldrv_${tag}`, NAME = `QA Varaq Haydovchi ${tag}`;
q(`insert into "Employee" (id, "fullName", position, "isActive", "createdAt") values (${lit(DRV)}, ${lit(NAME)}, ${lit(pos)}, true, now())`);
const VEH = `qa_lveh_${tag}`, PLATE = `01Q${tag}`;
q(`insert into "Vehicle" (id, plate, type, "isActive", "fuelType", "fuelNormL100", "idleNormPerHour")
   values (${lit(VEH)}, ${lit(PLATE)}, 'MIXER', true, 'METHANE', 50, 4)`);
const P = `/logistika/tabel?bolim=hisob&transport=${VEH}`;
const sheet = async (vehicleId = VEH) => (await driverLedger(from, to, { vehicleId })).rows;

const row = (o: Record<string, string | number> = {}) => fd({
  date: today, vehicleId: VEH, driverId: DRV, pickup: "Zavod", dropoff: `QA Obyekt ${tag}`, cargo: "M-250 10 m³", trips: 1, clientToken: token(), ...o,
});

// ── Rad etiladiganlar ──
let r = await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({ vehicleId: "", km: 10 })], P);
check(/Transportni tanlang/.test(r.error ?? ""), "transportsiz qator rad etildi", r.error);
r = await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({ revenue: 100000 })], P);
check(/Kirim turini/.test(r.error ?? ""), "kirim turisiz rad etildi", r.error);
r = await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({ payAmount: 50000 })], P);
check(/To'lov turini/.test(r.error ?? ""), "haq to'lov turisiz rad etildi", r.error);
r = await sklad.action(`${LA}#createLedgerRowAction`, [undefined, row({ km: 10 })], P);
check(!r.ok && (r.forbidden || !!r.error), "sklad qator qo'sha olmaydi");

// ── To'liq qator (Excel'dagidek): km, baraban, zapravka, haq (naqd), ta'mir, vulkanizator, kirim (obyekt) ──
const tk = token();
r = await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({
  km: 30, drumHours: 4.5, refuel: 50, fuelPrice: 5200, payAmount: 120000, payType: "CASH", repair: 100000, vulc: 30000,
  revenue: 500000, revenueType: "OBJECT", note: "Tun 22:30", clientToken: tk,
})], P);
check(r.ok, "dispetcher to'liq qator qo'shdi", r.error ?? r.text.slice(0, 200));
await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({ km: 30, clientToken: tk })], P);
check(n1(`select count(*) from "LogisticsEntry" where "clientToken"=${lit(tk)}`) === 1, "bir kalit bilan ikki marta — bitta qator");
const E = q1(`select id from "LogisticsEntry" where "clientToken"=${lit(tk)}`)!;
const e = q(`select pickup, dropoff, cargo, "drumHours"::float, km::float, "revenueType", "payType", "payAmount"::int from "LogisticsEntry" where id=${lit(E)}`)[0];
check(e?.[0] === "Zavod" && e[1] === `QA Obyekt ${tag}` && e[2] === "M-250 10 m³" && e[3] === "4.5" && e[4] === "30" && e[5] === "OBJECT" && e[6] === "CASH" && e[7] === "120000", "qator maydonlari saqlandi", e);
const fuel = q(`select liters::float, "pricePerL"::int, amount::int, "fuelType", "driverId" from "FuelLog" where "entryId"=${lit(E)} and "cancelledAt" is null`);
check(fuel.length === 1 && fuel[0]![0] === "50" && fuel[0]![1] === "5200" && fuel[0]![2] === "260000" && fuel[0]![3] === "METHANE" && fuel[0]![4] === DRV, "zapravka FuelLog'ga qatorga bog'lanib yozildi (metan)", fuel);
const costs = q(`select kind, amount::int, note from "TransportExpense" where "entryId"=${lit(E)} and "cancelledAt" is null order by kind::text`);
check(costs.length === 2 && costs.every((c) => c[0] === "REPAIR") && costs.some((c) => c[1] === "30000" && /Vulkanizatsiya/.test(c[2]!)) && costs.some((c) => c[1] === "100000"), "ta'mir va vulkanizator TransportExpense'ga bog'lanib yozildi", costs);
check(n1(`select count(*) from "AuditLog" where entity in ('LogisticsEntry','FuelLog','TransportExpense') and ("entityId"=${lit(E)} or "entityId" in (select id from "FuelLog" where "entryId"=${lit(E)}) or "entityId" in (select id from "TransportExpense" where "entryId"=${lit(E)})) and action='CREATE'`) === 4, "qator, zapravka va 2 xarajat AuditLog'da");
// Kirim logistika kassasiga (2026-11-26): qator kirimi = LogisticsTx «LedgerEntry»
const lkIn = () => q(`select amount::int, type from "LogisticsTx" where "refType"='LedgerEntry' and "refId"=${lit(E)} and "cancelledAt" is null`);
// 2026-11-26 dan kirim nusxasi ochilmaydi — logistika qoldig'i hisoblanadi (lib/logistics-balance.ts)
check(lkIn().length === 0, "qator kirimining kassa nusxasi ochilmadi (qoldiq hisoblanadi)", lkIn());

// ── Hisob varag'i: qator Excel ustunlarida ──
let rows = await sheet();
const me = rows.find((x) => x.kind === "entry" && x.id === E);
check(!!me && me.km === 30 && me.workHours === 4.5 && me.drumUse === 18 && me.use === 33 && me.refuel === 50, "varaq: km 30, baraban 4,5 soat → baraban sarfi 18, jami sarf 33 m³, zapravka 50", me && [me.km, me.workHours, me.drumUse, me.use, me.refuel]);
check(!!me && me.repair === 100000 && me.vulc === 30000 && me.revOther === 500000 && me.pay === 120000 && me.payType === "CASH", "varaq: ta'mir, vulkanizator, obyekt kirimi, naqd haq", me && [me.repair, me.vulc, me.revOther, me.pay, me.payType]);
check(!!me && Math.abs(me.balAfter - (me.balBefore + 50 - 33)) < 0.11, "varaq: gaz qoldig'i = oldingi + zapravka − sarf", me && [me.balBefore, me.balAfter]);
check(!!me && Math.abs(me.profit - (me.revenue - me.total)) < 0.01 && Math.abs(me.total - (me.pay + me.repair + me.parts + me.vulc + me.other + me.fuelCost + me.extCost)) < 0.01, "varaq: jami xarajat va foyda formulasi");
check(!!me && me.fuelCost === 260000 && me.extCost === 0 && me.total === 510000 && me.profit === -10000, "varaq: zapravka 50 × 5 200 = 260 000, jami xarajat 510 000, foyda −10 000", me && [me.fuelCost, me.extCost, me.total, me.profit]);

// Kassadan mashinasiz to'langan yoqilg'i qatorning xarajatini oshirmaydi: qatorda faqat o'z zapravkasi
{
  const id = `qa_lfuel_${tag}`;
  q(`insert into "CashTransaction" (id, date, type, "cashAccountId", amount, category, "subCategory", note, "createdById")
     select ${lit(id)}, timestamp '${today} 05:00', 'EXPENSE', (select id from "CashAccount" where type='CASH' order by id limit 1), 2466990, 'Transport', 'Yoqilg''i', ${lit(`QA yoqilg'i to'lovi ${tag}`)}, (select id from "User" order by id limit 1)`);
  const paid = (await sheet()).find((x) => x.id === E);
  check(!!paid && paid.fuelCost === 260000 && paid.total === 510000 && paid.profit === -10000, "kassadagi mashinasiz yoqilg'i to'lovi (2 466 990) qatorga qo'shilmadi", paid && [paid.fuelCost, paid.extCost, paid.total]);
  q(`delete from "CashTransaction" where id=${lit(id)}`);
}
{
  const on = (m: number, d: number) => new Date(2026, m - 1, d, 12);
  const pay = (at: Date, amount: number, vehicleId: string | null = null) => ({ id: "t", at, vehicleId, amount });
  const fill = (vehicleId: string, at: Date, amount: number) => ({ vehicleId, at, amount });
  const open = (p: ReturnType<typeof pay>, ...f: ReturnType<typeof fill>[]) => openFuelPays([p], f).get("t") ?? 0;
  check(open(pay(on(12, 5), 2466990), fill("a", on(12, 3), 1400000), fill("b", on(12, 9), 1066990)) === 0, "yoqilg'i to'lovi oy zapravkalariga teng — alohida xarajat yo'q");
  check(open(pay(on(12, 5), 2466990), fill("a", on(12, 3), 1400000), fill("a", on(11, 20), 2000000)) === 0, "ortgan qismi oldingi oy zapravkasining (qarz) to'lovi");
  check(open(pay(on(12, 5), 2466990), fill("a", on(12, 3), 1400000)) === 1066990, "zapravka qilib yozilmagan qismi xarajat bo'lib qoladi");
  check(open(pay(on(12, 5), 500000, "b"), fill("a", on(12, 3), 1400000)) === 500000, "mashinaga yozilgan to'lov boshqa mashina zapravkasini yopmaydi");
}

// Faqat km (haqsiz, kirimsiz) qator ham yoziladi — ECO'siz reys; logistika ham qo'sha oladi
r = await logist.action(`${LA}#createLedgerRowAction`, [undefined, row({ km: 12, drumHours: 2, driverId: "", dropoff: `QA Logist ${tag}` })], P);
check(r.ok, "logistika faqat km/baraban qatorini qo'shdi", r.error);
const E2 = q1(`select id from "LogisticsEntry" where dropoff=${lit(`QA Logist ${tag}`)}`)!;
rows = await sheet();
check(rows.filter((x) => x.kind === "entry").length === 2, "varaqda ikkala qo'lda qator", rows.map((x) => x.kind));

// Avtotransport tahlili ham shu qatorni ko'radi (reys, km, soat)
const a = (await avtoReport(from, to, { vehicleId: VEH })).rows[0]!;
check(Math.round(a.total) === 510000 && Math.round(a.profit) === -10000, "avtotransport: jami xarajat va foyda varaqdagidek", [a.total, a.profit]);
check(a.trips === 2 && Math.round(a.km) === 42 && Math.round(a.hours * 10) === 65 && Math.round(a.pay) === 120000 && Math.round(a.revenue) === 500000, "avtotransport: 2 reys, 42 km, 6,5 soat, haq va kirim", [a.trips, a.km, a.hours, a.pay, a.revenue]);

// Yoqilg'i qoldig'i: «Qator qo'shish» dagi hozirgi qoldiq va tahrir oynasidagi hisob — varaqdagi bilan bir xil
{
  const card = { id: VEH, fuelType: "METHANE", fuelNormL100: 50, idleNormPerHour: 4, gasNormPer100: null, gasIdlePerHour: null };
  const now2 = (await fuelBalanceAt([VEH], to))(card), last = rows[rows.length - 1]!;
  check(Math.abs(now2 - last.balAfter) < 0.11 && Math.abs(last.balAfter - 3) < 0.11, "hozirgi qoldiq = varaqdagi oxirgi qoldiq (50 − 33 − 14 = 3 m³)", [now2, last.balAfter]);
  const d = await ledgerEditData("entry", E), r0 = rows.find((x) => x.id === E)!;
  check(!("error" in d) && d.balBefore === r0.balBefore && d.balAfter === r0.balAfter && d.total === r0.total && d.norm?.join() === "50,4" && fuelUse(d.norm, d.unit === "m³", d) === r0.use,
    "tahrir oynasi: qatordan oldingi qoldiq, norma va sarf varaqdagidek", d);
  // DT / gazga bo'lingan qator: metan — faqat gazda yurgani, dizel — qolgani
  const split = { km: 100, hours: 5, kmGas: 40, hoursGas: 2 };
  check(fuelUse([50, 4], true, split) === 28 && fuelUse([50, 4], false, split) === 42 && fuelUse(null, true, split) === null, "sarf formulasi: bo'lingan qator va normasiz mashina");
}

// ── Sahifa ──
let g = await disp.get(P);
const docNo = q1(`select "docNo" from "LogisticsEntry" where id=${lit(E)}`)!;
const at = q(`select date, "createdAt" from "LogisticsEntry" where id=${lit(E)}`)[0]!.map((x) => new Date(`${x.replace(" ", "T")}Z`));
const when = opAt(at[0]!, at[1]!);
check(g.status === 200 && g.text.includes(when) && g.text.includes(PLATE) && g.text.includes("Qator qo&#x27;shish"), "hisob varag'i: mashina tabi, qo'lda qator va «Qator qo'shish»", g.status);
check(/ \d\d:\d\d$/.test(when) && !g.text.includes(docNo), "varaqda QY-raqam yo'q, o'rnida sana va vaqt", when);
// Saqlangan izohdagi raqam ekranda ko'rinmaydi (bazada va tarixda qoladi)
for (const [from, want] of [
  ["MX-2026-00012 · Ta'mir · usta", "Ta'mir · usta"], ["Hisob varag'i · qo'lda qator QY-2026-01964", "Hisob varag'i · qo'lda qator"],
  ["Hisob varag'ida tahrirlandi (qo'lda qator QY-2026-01964)", "Hisob varag'ida tahrirlandi (qo'lda qator)"], ["Qo'lda qator QY-2026-01964 bekor qilindi: sabab", "Qo'lda qator bekor qilindi: sabab"],
  ["Takror: shu ish dispetcher qatori QY-2026-01964 da", "Takror: shu ish dispetcher qatorida"], ["Dastavka: zayavka Z-2026-00012 · reys N-2026-00044", "Dastavka"],
  ["Reys N-2026-00044 · haydovchi Ali", "Reys · haydovchi Ali"], ["Avto chiqim: kirim K-2026-00310 → 996 — Mikser", "Avto chiqim: kirim → 996 — Mikser"],
  ["Yuklash bekor qilindi (N-2026-00044): sabab", "Yuklash bekor qilindi: sabab"], ["OT-2026-00001", ""], ["TTN №744", "TTN №744"], ["Soat 14:30 da keldi", "Soat 14:30 da keldi"],
  ["Zayavka Z-2026-00019 CANCELLED holatida — unga yangi reys qo'shib bo'lmaydi", "Zayavka CANCELLED holatida — unga yangi reys qo'shib bo'lmaydi"],
  ["Muammo — N-2026-00030: Boshqa", "Muammo: Boshqa"], ["Qo'lda haydovchi haqi: QY-2026-00002", "Qo'lda haydovchi haqi"], ["Yangi reys — N-2026-00002", "Yangi reys"],
] as const) if (noSerial(from) !== want) check(false, `izohdan raqam olinadi: ${from}`, noSerial(from));
const optOf = (text: string) => text.replace(/\\"/g, '"').match(new RegExp(`"id":"${VEH}"[^{}]*?"bal":(null|-?[\\d.]+)`))?.[1];
check(optOf(g.text) === "3", "forma ma'lumotida mashinaning hozirgi yoqilg'i qoldig'i — 3 m³", optOf(g.text));
g = await prorab.get(P);
check(g.status === 200 && !g.text.includes("Qator qo&#x27;shish"), "ish boshqaruvchi varaqni ko'radi, qator qo'shmaydi", g.status);

// ── Qatorni tahrirlash (qalam, hamma ustun): bitta yozuv — joyida, 0 — bekor, yangisi qatorga bog'lanadi; AuditLog'da ──
const LE = `${LA}#updateLedgerRowAction`;
const edit = (o: Record<string, string | number> = {}) => fd({
  date: today, vehicleId: VEH, driverId: DRV, pickup: "Zavod", dropoff: `QA Obyekt ${tag}`, cargo: "M-250 10 m³", trips: 1, km: 30, drumHours: 4.5,
  refuel: 50, fuelPrice: 5200, payAmount: 120000, payType: "CASH", repair: 100000, parts: "", vulc: 30000, other: "", revenue: 500000, revenueType: "OBJECT", note: "Tun 22:30", ...o,
});
const fuelId = q1(`select id from "FuelLog" where "entryId"=${lit(E)} and "cancelledAt" is null`)!;
r = await sklad.action(LE, ["entry", E, undefined, edit({ km: 31 })], P);
check(!r.ok && n1(`select km::int from "LogisticsEntry" where id=${lit(E)}`) === 30, "sklad varaq qatorini tahrirlay olmaydi");
const changed = { km: 40, pickup: "Sklad-2", cargo: "M-300 8 m³", refuel: 60, repair: 0, parts: 70000, other: 15000 };
r = await disp.action(LE, ["entry", E, undefined, edit(changed)], P);
check(r.ok, "dispetcher qo'lda qatorni tahrirladi (km, joy, yuk, zapravka, xarajatlar)", r.error ?? r.text.slice(0, 200));
const e2 = q(`select km::int, pickup, cargo from "LogisticsEntry" where id=${lit(E)}`)[0];
check(e2?.[0] === "40" && e2[1] === "Sklad-2" && e2[2] === "M-300 8 m³", "qator: km, yuklash joyi va yuk yangilandi", e2);
const f2 = q(`select id, liters::float, amount::int from "FuelLog" where "entryId"=${lit(E)} and "cancelledAt" is null`);
check(f2.length === 1 && f2[0]![0] === fuelId && f2[0]![1] === "60" && f2[0]![2] === "312000", "zapravka o'sha yozuvda 60 ga o'zgardi (summa 312 000)", f2);
const c2 = q(`select kind, amount::int, note from "TransportExpense" where "entryId"=${lit(E)} and "cancelledAt" is null order by kind::text, amount`);
check(c2.length === 3 && c2.some((c) => c[0] === "ROAD" && c[1] === "15000" && /Yo'l, jarima/.test(c[2]!)) && c2.some((c) => c[1] === "30000" && /Vulkaniz/.test(c[2]!)) && c2.some((c) => c[0] === "PARTS" && c[1] === "70000"),
  "xarajat: ta'mir bekor, zapchast va yo'l xarajati yangi, vulkanizator o'zgarmadi", c2);
check(/Hisob varag'ida tahrirlandi/.test(q1(`select "cancelReason" from "TransportExpense" where "entryId"=${lit(E)} and kind='REPAIR' and "cancelledAt" is not null`) ?? ""), "bekor qilingan ta'mir sababi — varaqdagi tahrir");
check(n1(`select count(*) from "AuditLog" where entity='FuelLog' and "entityId"=${lit(fuelId)} and action='UPDATE'`) === 1, "zapravka o'zgarishi AuditLog'da");
rows = await sheet();
const me2 = rows.find((x) => x.kind === "entry" && x.id === E);
check(!!me2 && me2.km === 40 && me2.refuel === 60 && me2.repair === 0 && me2.parts === 70000 && me2.vulc === 30000 && me2.other === 15000 && me2.pickup === "Sklad-2",
  "varaq yangi qiymatlarni ko'rsatadi", me2 && [me2.km, me2.refuel, me2.repair, me2.parts, me2.vulc, me2.other, me2.pickup]);
const expN = n1(`select count(*) from "TransportExpense" where "entryId"=${lit(E)}`);
r = await disp.action(LE, ["entry", E, undefined, edit(changed)], P);
check(r.ok && n1(`select count(*) from "TransportExpense" where "entryId"=${lit(E)}`) === expN && n1(`select count(*) from "AuditLog" where entity='FuelLog' and "entityId"=${lit(fuelId)} and action='UPDATE'`) === 1,
  "o'zgarishsiz qayta saqlash — zapravka va xarajat yozuvlariga tegilmadi", r.error);
r = await disp.action(LE, ["entry", E, undefined, edit({ ...changed, revenueType: "" })], P);
check(/Kirim turini/.test(r.error ?? ""), "tahrirda kirim turisiz rad etildi", r.error);

// ── Bekor qilish: zapravka va xarajat ham bekor bo'ladi ──
r = await logist.action(`${LA}#cancelEntryAction`, [E2, "QA xato yozildi"], P);
check(r.ok && !!q1(`select "cancelledAt" from "LogisticsEntry" where id=${lit(E2)}`), "logistika o'z qatorini bekor qildi", r.error);
r = await disp.action(`${LA}#cancelEntryAction`, [E, "QA qayta yoziladi"], P);
check(lkIn().length === 0, "qator bekor — logistika kassasidagi kirimi ham bekor", lkIn());
check(r.ok, "dispetcher to'liq qatorni bekor qildi", r.error);
check(n1(`select count(*) from "FuelLog" where "entryId"=${lit(E)} and "cancelledAt" is null`) === 0 && n1(`select count(*) from "TransportExpense" where "entryId"=${lit(E)} and "cancelledAt" is null`) === 0, "qator bilan zapravka va xarajatlar ham bekor qilindi");
check(/QY-.*bekor qilindi: QA qayta/.test(q1(`select "cancelReason" from "FuelLog" where "entryId"=${lit(E)}`) ?? ""), "zapravka bekor sababi qatorga ishora qiladi");
rows = await sheet();
check(!rows.some((x) => x.kind === "entry"), "bekor qilingan qatorlar varaqdan chiqdi", rows.map((x) => x.kind));

// ── Reysi ham, qatori ham yo'q mashina: xarajati «reyssiz» qator bo'lib ko'rinadi ──
r = await disp.action(`${LA}#addExpense`, [undefined, fd({ kind: "REPAIR", amount: "45000", date: today, vehicleId: VEH, note: `QA reyssiz ta'mir ${tag}` })], P);
check(r.ok, "reysi yo'q mashinaga ta'mir yozildi", r.error);
rows = await sheet();
const cost = rows.find((x) => x.kind === "cost");
check(!!cost && cost.repair === 45000 && cost.remarks.some((t) => t.includes(`QA reyssiz ta'mir ${tag}`)), "reyssiz kun qatori: ta'mir va izohi", rows.map((x) => [x.kind, x.repair]));
// Reyssiz kunni tahrirlash: ta'mir summasi o'sha yozuvda, zapravka — mashinaga yangi yozuv
r = await disp.action(LE, ["cost", cost!.id, undefined, fd({ refuel: 20, fuelPrice: 5000, repair: 50000 })], P);
check(r.ok, "reyssiz kun qatori tahrirlandi", r.error);
rows = await sheet();
const cost2 = rows.find((x) => x.kind === "cost");
check(!!cost2 && cost2.repair === 50000 && cost2.refuel === 20, "reyssiz kun: ta'mir 50 000, zapravka 20", cost2 && [cost2.repair, cost2.refuel]);
check(n1(`select count(*) from "TransportExpense" where "vehicleId"=${lit(VEH)} and note=${lit(`QA reyssiz ta'mir ${tag}`)} and "cancelledAt" is null and amount=50000`) === 1
  && n1(`select count(*) from "FuelLog" where "vehicleId"=${lit(VEH)} and "cancelledAt" is null and "entryId" is null and "tripId" is null and liters=20 and amount=100000`) === 1,
  "ta'mir yozuvi joyida o'zgardi, zapravka mashinaga yozildi");

// ── Reys qatorida km / baraban soatini qo'lda yozish ──
const trip = q1(`select id from "Trip" where status='DELIVERED' order by "deliveredAt" desc limit 1`);
if (trip) {
  const before = q(`select "payKm"::float, "workHours"::float from "Trip" where id=${lit(trip)}`)[0];
  r = await sklad.action(`${LA}#fixTripKmAction`, [trip, undefined, fd({ km: "77", hours: "3" })], P);
  check(!r.ok, "sklad reys km'ini o'zgartira olmaydi");
  r = await disp.action(`${LA}#fixTripKmAction`, [trip, undefined, fd({ km: "", hours: "" })], P);
  check(/Km yoki baraban/.test(r.error ?? ""), "bo'sh km va soat rad etildi", r.error);
  r = await disp.action(`${LA}#fixTripKmAction`, [trip, undefined, fd({ km: "77", hours: "3" })], P);
  const after = q(`select "payKm"::float, "workHours"::float from "Trip" where id=${lit(trip)}`)[0];
  check(r.ok && after?.[0] === "77" && after[1] === "3", "dispetcher reysga km 77 va baraban 3 soat yozdi", [r.error, after]);
  check(n1(`select count(*) from "AuditLog" where entity='Trip' and "entityId"=${lit(trip)} and action='UPDATE' and after::text like '%Hisob varag%'`) >= 1, "km tuzatish AuditLog'da (oldingi qiymat bilan)", before);

  // Reys qatorini tahrirlash: yuklash joyi, km, izoh; zapravka/xarajat va haq o'zgarmasa — tegilmaydi
  const [tv, td] = q(`select "vehicleId", "deliveredAt" from "Trip" where id=${lit(trip)}`)[0]!;
  const at = new Date(td!);
  const tr = (await driverLedger(new Date(at.getFullYear(), at.getMonth(), 1), new Date(at.getFullYear(), at.getMonth() + 1, 1), { vehicleId: tv! })).rows.find((x) => x.kind === "trip" && x.id === trip)!;
  const costN = n1(`select (select count(*) from "FuelLog" where "vehicleId"=${lit(tv!)}) + (select count(*) from "TransportExpense" where "vehicleId"=${lit(tv!)} or "tripId"=${lit(trip)})`);
  const tripEdit = fd({
    pickup: `QA BRU ${tag}`, km: "78", drumHours: "3", note: `QA reys izohi ${tag}`, payAmount: "",
    refuel: tr.refuel, fuelPrice: tr.refuelPrice ?? "", repair: tr.repair, parts: tr.parts, vulc: tr.vulc, other: tr.other,
  });
  r = await sklad.action(LE, ["trip", trip, undefined, tripEdit], P);
  check(!r.ok, "sklad reys qatorini tahrirlay olmaydi");
  r = await disp.action(LE, ["trip", trip, undefined, tripEdit], P);
  const t2 = q(`select "pickupAddress", "payKm"::float, "deliveryComment" from "Trip" where id=${lit(trip)}`)[0];
  check(r.ok && t2?.[0] === `QA BRU ${tag}` && t2[1] === "78" && t2[2] === `QA reys izohi ${tag}`, "reys qatori: yuklash joyi, km 78 va izoh yozildi", [r.error, t2]);
  check(n1(`select (select count(*) from "FuelLog" where "vehicleId"=${lit(tv!)}) + (select count(*) from "TransportExpense" where "vehicleId"=${lit(tv!)} or "tripId"=${lit(trip)})`) === costN,
    "reys tahririda o'zgarmagan zapravka/xarajatga yangi yozuv qo'shilmadi");
} else check(true, "yetkazilgan reys yo'q — km tuzatish o'tkazib yuborildi");
const notDelivered = q1(`select id from "Trip" where status<>'DELIVERED' limit 1`);
if (notDelivered) {
  r = await disp.action(`${LA}#fixTripKmAction`, [notDelivered, undefined, fd({ km: "10" })], P);
  check(/yetkazilgan reys/.test(r.error ?? ""), "yetkazilmagan reys km'i tuzatilmaydi", r.error);
  r = await disp.action(LE, ["trip", notDelivered, undefined, fd({ km: "10" })], P);
  check(/yetkazilgan reys/.test(r.error ?? ""), "yetkazilmagan reys qatori tahrirlanmaydi", r.error);
}

// ── Tahrirda boshqa mashina tanlansa (2026-12-23): zapravka yangi mashinaning yoqilg'isi va narxida, eskisining yozuvi joyida ──
{
  const { lastFuelPrice } = await import("../../src/lib/logistics-costs");
  const DIZ = `qa_ldiz_${tag}`, stray = `qa_lstray_${tag}`, mt = token();
  q(`insert into "Vehicle" (id, plate, type, "isActive", "fuelType", "fuelNormL100") values (${lit(DIZ)}, ${lit(`01D${tag}`)}, 'TRUCK', true, 'DIESEL', 30)`);
  r = await disp.action(`${LA}#createLedgerRowAction`, [undefined, row({ vehicleId: DIZ, km: 10, clientToken: mt })], P);
  const M = q1(`select id from "LogisticsEntry" where "clientToken"=${lit(mt)}`) ?? "";
  // Dizel mashinaning qatorga bog'lanmagan zapravkasi — varaqda shu qatorda turadi
  q(`insert into "FuelLog" (id, "vehicleId", date, "fuelType", liters, "pricePerL", amount, note, "createdById")
     select ${lit(stray)}, ${lit(DIZ)}, date, 'DIESEL', 50, 14321, 716050, ${lit(`QA alohida zapravka ${tag}`)}, "createdById" from "LogisticsEntry" where id=${lit(M)}`);
  check(r.ok && (await sheet(DIZ)).find((x) => x.id === M)?.refuel === 50, "dizel mashina qatorida o'zining alohida 50 l zapravkasi", r.error);
  const gasPrice = await lastFuelPrice("METHANE");
  r = await disp.action(LE, ["entry", M, undefined, edit({ vehicleId: VEH, km: 10, drumHours: "", refuel: 50, fuelPrice: "", payAmount: "", payType: "", repair: "", vulc: "", revenue: "", revenueType: "" })], P);
  const mf = q(`select "vehicleId", "fuelType", liters::float, "pricePerL"::float, amount::int from "FuelLog" where "entryId"=${lit(M)} and "cancelledAt" is null`);
  check(r.ok && mf.length === 1 && mf[0]![0] === VEH && mf[0]![1] === "METHANE" && mf[0]![2] === "50" && Number(mf[0]![3]) === gasPrice && mf[0]![4] === String(Math.round(50 * gasPrice!)),
    "qator metan mashinaga o'tdi: 50 m³ metan narxida yozildi (eskisida ham 50 l bo'lsa-da)", [r.error, mf, gasPrice]);
  const st = q(`select "vehicleId", liters::float, "cancelledAt" is null from "FuelLog" where id=${lit(stray)}`)[0];
  check(st?.[0] === DIZ && st[1] === "50" && st[2] === "t", "eski mashinaning alohida zapravkasi o'z joyida, o'zgarmadi", st);
  await disp.action(`${LA}#cancelEntryAction`, [M, "QA sinov tugadi"], P);
}

// ── Realizatsiya qo'lda qatori → Hisob varag'i (2026-11-26): qator, kirim kassaga, «Qisman», o'chirilsa bekor ──
{
  const RA = "(app)/sales/realizatsiya/actions";
  const prod = q1(`select name from "Product" where unit='m3' and "isActive" order by name limit 1`) ?? "Beton M300";
  const rt = token();
  let rr = await disp.action(`${RA}#createRealizationAction`, [undefined, fd({
    date: today, payGroup: "CASH", customerName: `QA Real Mijoz ${tag}`, productName: prod, qty: 8, price: 500000, delivery: 300000,
    vehicle: PLATE.toLowerCase().replace(/^(\d+)/, "$1 "), loadPlace: "BSU-1", destination: `QA Real Obyekt ${tag}`, clientToken: rt,
  })], "/sales/realizatsiya");
  check(rr.ok, "realizatsiya qo'lda qatori qo'shildi", rr.error ?? rr.text.slice(0, 200));
  const RE = q1(`select id from "RealizationEntry" where "clientToken"=${lit(rt)}`) ?? "";
  const le = q(`select id, "vehicleId", revenue::int, "revenueType", pickup, dropoff from "LogisticsEntry" where "realizationEntryId"=${lit(RE)} and "cancelledAt" is null`)[0];
  check(!!le && le[1] === VEH && le[2] === "300000" && le[3] === "CASH" && le[4] === "BSU-1" && le[5] === `QA Real Obyekt ${tag}`,
    "Hisob varag'ida qator: mashina raqamdan topildi, dastavka → kirim (naqd), joylar", le);
  const LE = le?.[0] ?? "";
  check(n1(`select count(*) from "LogisticsTx" where "refType"='LedgerEntry' and "refId"=${lit(LE)} and "cancelledAt" is null`) === 0, "realizatsiya dastavkasining kassa nusxasi ochilmadi");
  const { logiBalance } = await import("../../src/lib/logistics-balance");
  const bal = await logiBalance(from, to);
  const realRow = (await sheet()).find((x) => x.id === LE);
  check(!!realRow && realRow.revenue === 300000 && Math.abs(bal.qoldiq - (bal.tushum - bal.xarajat - bal.oylik)) < 0.01, "realizatsiya dastavkasi tushumda; qoldiq = tushum − xarajat − oylik", [realRow?.revenue, bal.tushum, bal.xarajat, bal.oylik, bal.qoldiq]);
  const rrow = (await sheet()).find((x) => x.id === LE);
  check(!!rrow && rrow.realId === RE && rrow.partial.includes("haydovchi") && rrow.partial.includes("km") && rrow.partial.includes("haq"), "qator «Qisman»: haydovchi, km, haq", rrow?.partial);
  const g = await disp.get(`${P}&qisman=1`);
  check(g.status === 200 && g.text.includes("Qisman"), "«Qisman» filtri ochiladi", g.status);
  rr = await disp.action(`${RA}#deleteRealizationAction`, [RE, "QA sinov"], "/sales/realizatsiya");
  check(rr.ok && !!q1(`select "cancelledAt" from "LogisticsEntry" where id=${lit(LE)}`)
    && n1(`select count(*) from "LogisticsTx" where "refType"='LedgerEntry' and "refId"=${lit(LE)} and "cancelledAt" is null`) === 0,
    "realizatsiya qatori o'chirildi — Hisob varag'i qatori va kassadagi kirimi bekor", rr.error);
}

summary("b-logi-ledger");
process.exit();
