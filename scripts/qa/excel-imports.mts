// Excel importlari — HAQIQIY .xlsx fayllar bilan: mijozlar, yetkazuvchilar (1000 qator ham), boshlang'ich qoldiqlarning
// 4 turi. Fayl `xlsx` paketi bilan yoziladi, brauzerdagi `ExcelImport` kabi o'qiladi (raw, sarlavha qatori, sinonimlar),
// so'ng server action'ga yuboriladi. Yomon qatorlar: bo'sh nom, manfiy, raqam o'rniga matn, takroriy INN, kirill nomlar,
// "1 250 000,50" kabi raqamlar. Kutilgan natija: xato qator raqami bilan, yaxshi qatorlar yoziladi, yarim yozuv yo'q.
// Ishga tushirish: npx tsx scripts/qa/excel-imports.mts  (README.md ga qarang)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as XLSX from "xlsx";
import { guessColumn, headerRowIndex, matchKey, str, trimEmptyRows, unpivotDayGroups, type ImportField } from "../../src/lib/excel";
import { PARTY_FIELDS } from "../../src/lib/party-fields";
// @ts-expect-error — .mjs yordamchilari (tipsiz)
import { Client, fd, check, eq2, summary } from "./client.mjs";
// @ts-expect-error — .mjs yordamchilari (tipsiz)
import { q, q1, lit, exec } from "./db.mjs";
import { grantExcelSql } from "./perm.mts";

const T = Date.now().toString(36).slice(-5);
const today = new Date().toISOString().slice(0, 10);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "insof-qa-xlsx-"));

/** Haqiqiy .xlsx yoziladi va brauzerdagidek qaytadan o'qiladi → server kutadigan `rows` JSON. */
function xlsxRows(name: string, header: string[], data: unknown[][], fields: ImportField[]): Record<string, unknown>[] {
  const file = path.join(DIR, `${name}.xlsx`);
  const ws = XLSX.utils.aoa_to_sheet([["Hisobot: QA test fayli"], header, ...data]); // tepada nom qatori (sarlavha emas)
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Varaq1");
  fs.writeFileSync(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  const rb = XLSX.read(fs.readFileSync(file), { type: "buffer", raw: true });
  const aoa = trimEmptyRows(XLSX.utils.sheet_to_json<unknown[]>(rb.Sheets[rb.SheetNames[0]], { header: 1, defval: "", raw: true }));
  const hi = headerRowIndex(aoa);
  const hdr = aoa[hi].map((c, i) => str(c) || `Ustun ${i + 1}`);
  const taken = new Set<string>(); const map: Record<string, string> = {};
  for (const f of fields) { const g = guessColumn(hdr, f.synonyms, taken); if (g) { map[f.key] = g; taken.add(g); } }
  const rows = aoa.slice(hi + 1).filter((r) => r.some((c) => str(c) !== "")).map((r) => Object.fromEntries(hdr.map((h, i) => [h, r[i] ?? ""])));
  return rows.map((r) => Object.fromEntries(fields.map((f) => [f.key, map[f.key] ? r[map[f.key]] : ""])));
}
const CUST_FIELDS: ImportField[] = [...PARTY_FIELDS, { key: "creditLimit", label: "Kredit limit", synonyms: ["limit", "лимит", "kredit", "кредит"] }];
const OPEN_FIELDS: Record<string, ImportField[]> = {
  PARTY: [
    { key: "name", label: "Nomi", synonyms: ["mijoz", "yetkazuvchi", "контрагент", "nomi", "наимен", "name"] },
    { key: "inn", label: "INN", synonyms: ["инн", "inn", "стир"] },
    { key: "amount", label: "Summa", synonyms: ["qarz", "долг", "сальдо", "summa", "сумма"] },
    { key: "note", label: "Izoh", synonyms: ["izoh", "примеч"] },
  ],
  // Mijoz qarzi sana-sana (kunlik jadval yoyilgach): Nomi · Sana · Kirim · Chiqim · Qoldiq
  DEBT: [
    { key: "name", label: "Nomi", synonyms: ["mijoz", "nomi", "name"] },
    { key: "date", label: "Sana", synonyms: ["sana", "дата"] },
    { key: "amount", label: "Qoldiq", synonyms: ["qoldiq", "остаток", "summa"] },
    { key: "kirim", label: "Kirim", synonyms: ["kirim"] },
    { key: "chiqim", label: "Chiqim", synonyms: ["chiqim"] },
  ],
  CASH: [
    { key: "name", label: "Hisob", synonyms: ["hisob", "kassa", "касса", "bank", "nomi"] },
    { key: "amount", label: "Qoldiq", synonyms: ["qoldiq", "остаток", "summa"] },
    { key: "note", label: "Izoh", synonyms: ["izoh"] },
  ],
  STOCK: [
    { key: "name", label: "Mahsulot", synonyms: ["mahsulot", "товар", "kod", "nomi"] },
    { key: "warehouse", label: "Sklad", synonyms: ["sklad", "склад"] },
    { key: "qty", label: "Miqdor", synonyms: ["miqdor", "кол", "qty"] },
    { key: "unitCost", label: "Tannarx", synonyms: ["tannarx", "себестоим", "narx"] },
  ],
};
const count = (sql: string) => Number(q1(`select count(*)::int as n from (${sql}) x`).n);

const buh = new Client("buh"), sotuv = new Client("sotuv"), sklad = new Client("sklad"), dir = new Client("direktor"), fin = new Client("finance");
await Promise.all([buh.login("test.buh"), sotuv.login("test.sotuv"), sklad.login("test.sklad"), dir.login("test.direktor"), fin.login("test.finance")]);
// Import faqat Excel ruxsati bilan (2026-12-08): ruxsatsiz xodim — 403, keyin direktor bergandek beriladi
{
  const x = await sotuv.action("customers/actions#importCustomersFromExcel", [undefined, fd({ rows: JSON.stringify([{ name: "QA ruxsatsiz import" }]) })], "/customers/import");
  check("0.1 Excel ruxsatisiz import rad etiladi, hech narsa yozilmaydi", !x.result?.ok && count(`select id from "Customer" where name='QA ruxsatsiz import'`) === 0, x.result ?? x.status);
}
for (const [login, role, mod, win] of [["test.buh", "ACCOUNTING", "customers", "mijozlar"], ["test.buh", "ACCOUNTING", "opening", "qoldiqlar"], ["test.sotuv", "SALES", "customers", "mijozlar"], ["test.sklad", "WAREHOUSE", "stock", "yetkazuvchilar"], ["test.kadr", "HR", "employees", "kadr"]] as const) exec(grantExcelSql(login, role, mod, win));
const importCustomers = (c: typeof buh, rows: unknown[], update = false) =>
  c.action("customers/actions#importCustomersFromExcel", [undefined, fd({ rows: JSON.stringify(rows), ...(update ? { updateExisting: "on" } : {}) })], "/customers/import");
const importSuppliers = (rows: unknown[]) =>
  sklad.action("suppliers/actions#importSuppliersFromExcel", [undefined, fd({ rows: JSON.stringify(rows) })], "/suppliers/import");
const importOpen = (kind: string, rows: unknown[], extra: Record<string, string> = {}) =>
  buh.action("settings/boshlangich-qoldiq/actions#importOpeningsAction", [kind, undefined, fd({ rows: JSON.stringify(rows), date: today, ...extra })], "/settings/boshlangich-qoldiq");

// ───────── 1. Mijozlar ─────────
console.log("\n1. Mijozlar importi");
const inn = (n: number) => `3${T.replace(/\D/g, "").padEnd(3, "7").slice(0, 3)}${String(n).padStart(5, "0")}`; // 9 xonali, test bo'yicha noyob
const custHeader = ["Наименование", "ИНН", "Телефон", "Адрес", "Контакт", "Кредит лимит"];
const good = [
  [`ООО «Тест Курилиш» ${T}`, inn(1), "+998 90 111 22 33", "Тошкент", "Иванов И.", "1 250 000,50"],
  [`"QA Lotin MCHJ" ${T}`, inn(2), "", "Chilonzor", "", 5000000],
  [`ООО «Тест Курилиш» ${T}`, inn(1), "", "", "", ""], // fayl ichida takror INN — bitta karta
];
const bad = [
  ["", inn(9), "+998901112299", "", "", ""], // nom yo'q
  [`Manfiy limit ${T}`, inn(3), "", "", "", "-5"],
  [`Matn limit ${T}`, inn(4), "", "", "", "abc"],
  [`Qisqa INN ${T}`, "12345", "", "", "", ""],
];
const before = count(`select id from "Customer"`);
let r = await importCustomers(buh, xlsxRows("mijoz-xato", custHeader, [...good, ...bad], CUST_FIELDS));
const err = r.result?.error ?? "";
check("1.1 yomon fayl rad etildi, xatolar qator raqami bilan", /4 ta qatorda xato/.test(err) && /4-qator: nomi yo'q/.test(err) && /5-qator/.test(err) && /6-qator/.test(err) && /7-qator.*INN/.test(err), err);
check("1.2 hech narsa yozilmadi", count(`select id from "Customer"`) === before);
r = await importCustomers(buh, xlsxRows("mijoz-togri", custHeader, good, CUST_FIELDS));
check("1.3 yaxshi qatorlar yozildi (2 yangi, takror INN birlashdi)", /2 ta yangi mijoz/.test(r.result?.note ?? "") && /takroriy/.test(r.result?.note ?? ""), r.result);
const cyr = q1(`select name, inn, phone, "creditLimit" from "Customer" where inn=${lit(inn(1))}`);
check("1.4 kirill nom va «1 250 000,50» limit to'g'ri saqlandi", cyr?.name === `ООО «Тест Курилиш» ${T}` && eq2(cyr.creditLimit, 1250000.5) && cyr.phone === "+998901112233", cyr);
r = await importCustomers(buh, xlsxRows("mijoz-takror", custHeader, good, CUST_FIELDS));
check("1.5 qayta yuklash — dublikat ochilmadi", /0 ta yangi/.test(r.result?.note ?? "") && count(`select id from "Customer" where inn=${lit(inn(1))}`) === 1, r.result);
r = await importCustomers(sotuv, xlsxRows("mijoz-sotuv", custHeader, [[`Sotuvchi mijozi ${T}`, inn(5), "", "", "", "99000000"]], CUST_FIELDS));
check("1.6 sotuvchi importida limit standart 0 (o'zi limit qo'ya olmaydi)", eq2(q1(`select "creditLimit" from "Customer" where inn=${lit(inn(5))}`)?.creditLimit ?? -1, 0), r.result);
const big = Array.from({ length: 1000 }, (_, i) => [`QA Katta ${T} №${i + 1}`, inn(10000 + i).slice(0, 9), `+99893${String(1000000 + i).slice(-7)}`, `Manzil ${i}`, "", i % 3 ? "10 000 000" : ""]);
let t0 = Date.now();
r = await importCustomers(buh, xlsxRows("mijoz-1000", custHeader, big, CUST_FIELDS));
const ms = Date.now() - t0;
check(`1.7 1000 qatorli fayl ${ms} ms da yozildi`, /1000 ta yangi mijoz/.test(r.result?.note ?? "") && ms < 60000, r.result ?? r.text.slice(0, 200));

// ───────── 2. Yetkazuvchilar ─────────
console.log("\n2. Yetkazuvchilar importi");
const supHeader = ["Поставщик", "ИНН", "Телефон", "Адрес", "Контакт"];
const sBefore = count(`select id from "Supplier"`);
r = await importSuppliers(xlsxRows("yetk-xato", supHeader, [[`ООО «Цемент» ${T}`, inn(20), "", "", ""], ["", inn(21), "+998901234567", "", ""], [`Yomon INN ${T}`, "abc12", "", "", ""]], PARTY_FIELDS));
check("2.1 yomon fayl rad etildi (qator raqami bilan), hech narsa yozilmadi", /2-qator: nomi yo'q/.test(r.result?.error ?? "") && /3-qator/.test(r.result?.error ?? "") && count(`select id from "Supplier"`) === sBefore, r.result);
const bigS = Array.from({ length: 1000 }, (_, i) => [`QA Yetkazuvchi ${T} №${i + 1}`, i % 2 ? inn(30000 + i).slice(0, 9) : "", "", "", ""]);
t0 = Date.now();
r = await importSuppliers(xlsxRows("yetk-1000", supHeader, bigS, PARTY_FIELDS));
check(`2.2 1000 yetkazuvchi ${Date.now() - t0} ms da yozildi`, /1000 ta yangi yetkazuvchi/.test(r.result?.note ?? ""), r.result ?? r.text.slice(0, 200));
r = await importSuppliers(xlsxRows("yetk-1000-takror", supHeader, bigS, PARTY_FIELDS));
check("2.3 qayta yuklash — dublikat yo'q", /0 ta yangi/.test(r.result?.note ?? ""), r.result);

// ───────── 3. Boshlang'ich qoldiqlar importi (4 tur) ─────────
console.log("\n3. Boshlang'ich qoldiqlar importi");
const custName = (n: number) => q1(`select name from "Customer" where inn=${lit(inn(n))}`).name;
const partyHeader = ["Контрагент", "ИНН", "Сумма", "Примечание"];
const obBefore = count(`select id from "OpeningBalance"`);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mijoz-xato", partyHeader, [
  [custName(1), inn(1), "1 250 000,50", "1C"],
  ["", "", "100", ""], // nom yo'q
  [custName(2), inn(2), "abc", ""], // matn
  [custName(1), inn(1), "5", ""], // fayl ichida takror
  [`Бозорда йўқ ${T}`, "", "300000", ""], // bazada yo'q, createMissing yo'q
], OPEN_FIELDS.PARTY));
const oe = r.result?.error ?? "";
check("3.1 mijoz qoldig'i: yomon fayl — 4 xato qator raqami bilan, hech narsa yozilmadi", /4 ta qatorda xato/.test(oe) && /2-qator/.test(oe) && /3-qator/.test(oe) && /4-qator/.test(oe) && /5-qator/.test(oe) && count(`select id from "OpeningBalance"`) === obBefore, oe);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mijoz", partyHeader, [
  [custName(1), inn(1), "1 250 000,50", "1C"],
  [custName(2), "", "-300 000", "avans"],
  [`Бозорда йўқ ${T}`, "", "300000", ""],
], OPEN_FIELDS.PARTY), { createMissing: "on" });
check("3.2 mijoz qoldig'i: 3 ta yozildi, yangi karta ochildi", /3 ta mijoz: 3 ta yozuv qo'shildi/.test(r.result?.note ?? "") && /1 ta yangi karta/.test(r.result?.note ?? ""), r.result);
const inv1 = q1(`select i.amount, i.status, i."isOpening" from "OpeningBalance" o join "Invoice" i on i.id=o."invoiceId" join "Customer" c on c.id=o."customerId" where c.inn=${lit(inn(1))} and o."cancelledAt" is null`);
check("3.3 qarz schyoti 1 250 000,50 OPEN; avans PAID", inv1 && eq2(inv1.amount, 1250000.5) && inv1.status === "OPEN" && inv1.isOpening, inv1);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mijoz-takror", partyHeader, [[custName(1), inn(1), "1 250 000,50", ""]], OPEN_FIELDS.PARTY));
check("3.4 takror import — o'zgarmadi (ikki marta yozilmadi)", /0 ta yozuv qo'shildi, 1 tasi o'zgarmadi/.test(r.result?.note ?? ""), r.result);

// Sana-sana: kecha 1 000 000, bugun 1 300 000 → kechaga yangi yozuv, bugungisi farqqa (300 000) tushadi
const c1 = q1(`select id from "Customer" where inn=${lit(inn(1))}`).id;
const pad2 = (n: number) => String(n).padStart(2, "0");
const localIso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dayAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
// Bugun — formadagi sana bilan bir xil (UTC kuni; tunda Toshkentdan bir kun orqada bo'lishi mumkin — kelajak bo'lmaydi)
const tIso = today, yIso = (() => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const custEntries = (id: string) => q(`select to_char(date, 'YYYY-MM-DD') d, amount from "OpeningBalance" where "customerId"=${lit(id)} and "cancelledAt" is null order by date`);
const custBal = (id: string) => Number(q1(`select coalesce((select sum(amount) from "Invoice" where "customerId"=${lit(id)} and status<>'CANCELLED'),0) - coalesce((select sum(amount) from "Payment" where "customerId"=${lit(id)}),0) b`).b);
const sanaHeader = ["Контрагент", "ИНН", "Sana", "Сумма"];
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mijoz-sana", sanaHeader, [[custName(1), inn(1), yIso.split("-").reverse().join("."), "1 000 000"], [custName(1), inn(1), tIso, "1 300 000"]], [...OPEN_FIELDS.PARTY, { key: "date", label: "Sana", synonyms: ["sana"] }]), { date: "" });
let ce = custEntries(c1);
check("3.4a «Sana» ustuni: kechaga 1 000 000 qo'shildi, bugungi yozuv 300 000 ga tenglandi (jami 1 300 000)",
  /1 ta yozuv qo'shildi, 1 tasi yangilandi/.test(r.result?.note ?? "") && ce.length === 2 && ce[0].d === yIso && eq2(ce[0].amount, 1000000) && eq2(ce[1].amount, 300000) && eq2(custBal(c1), 1300000), { res: r.result, ce });
// Tizimdagi boshqa hujjat (to'lov) hisobga olinadi: bugun 200 000 to'lov bor — qarz baribir Exceldagi 1 300 000 bo'ladi
const cashAcc = q1(`select id from "CashAccount" where "isActive" and type='CASH' order by name limit 1`).id;
r = await dir.action("payments/actions#createPayment", [undefined, fd({ customerId: c1, cashAccountId: cashAcc, amount: "200000", date: tIso })], "/payments");
check("3.4b mijozdan 200 000 to'lov yozildi", r.result?.ok === true, r.result);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mijoz-sana2", sanaHeader, [[custName(1), inn(1), yIso, "1 000 000"], [custName(1), inn(1), tIso, "1 300 000"]], [...OPEN_FIELDS.PARTY, { key: "date", label: "Sana", synonyms: ["sana"] }]), { date: "" });
check("3.4c qayta yuklash: kechagisi o'zgarmadi, bugungisi to'lov hisobiga 500 000 bo'ldi → qarz 1 300 000", /1 tasi yangilandi, 1 tasi o'zgarmadi/.test(r.result?.note ?? "") && eq2(custBal(c1), 1300000), { res: r.result, ce: custEntries(c1), bal: custBal(c1) });

// Kunlik jadval (sana ostida Kirim · Chiqim · Qoldiq, mln so'm, minus — qarz): brauzerdagidek yoyiladi
const serial = (d: Date) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 864e5);
const [d1, d2, d3] = [dayAgo(3), dayAgo(2), dayAgo(1)];
const kunName = `QA Kunlik mijoz ${T}`, zeroName = `QA Nol mijoz ${T}`;
const grid = [
  ["№", "Nomi", serial(d1), "", "", serial(d2), "", "", serial(d3), "", "", serial(dayAgo(-1)), "", ""],
  ["", "", "Kirim", "Chiqim", "Qoldiq", "Kirim", "Chiqim", "Qoldiq", "Kirim", "Chiqim", "Qoldiq", "Kirim", "Chiqim", "Qoldiq"],
  [1, kunName, "", 0, -1.5, "", 0.5, -2, 2, 0, 0, "", 0, 0],
  [2, zeroName, "", 0, 0, "", 0, 0, "", 0, 0, "", 0, 0],
  ["", "Jami", "", 0, -1.5, "", 0.5, -2, 2, 0, 0, "", 0, 0],
];
const gfile = path.join(DIR, "kunlik.xlsx");
const gwb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(gwb, XLSX.utils.aoa_to_sheet([[], ...grid]), "Varaq1");
fs.writeFileSync(gfile, XLSX.write(gwb, { type: "buffer", bookType: "xlsx" }));
const gaoa = trimEmptyRows(XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(fs.readFileSync(gfile), { type: "buffer", raw: true }).Sheets.Varaq1, { header: 1, defval: "", raw: true }));
const flat = unpivotDayGroups(gaoa);
check("3.4d kunlik jadval yoyildi: 2 nom, 3 kun (ertangi sana o'qilmadi), Jami chetlandi", !!flat && flat.parties === 2 && flat.days === 3 && flat.future.length === 1 && !flat.aoa.some((x) => x[0] === "Jami"), flat);
const toRows = (aoa: unknown[][]) => { const hdr = aoa[0].map(String); const taken = new Set<string>(); const map: Record<string, string> = {}; for (const f of OPEN_FIELDS.DEBT) { const g = guessColumn(hdr, f.synonyms, taken); if (g) { map[f.key] = g; taken.add(g); } } return aoa.slice(1).map((r) => Object.fromEntries(OPEN_FIELDS.DEBT.map((f) => [f.key, map[f.key] ? r[hdr.indexOf(map[f.key])] : ""]))); };
r = await importOpen("CUSTOMER", toRows(flat!.aoa), { date: "", unit: "1", sign: "-1", createMissing: "on" });
check("3.4e birlik «so'm» qolgan bo'lsa (hamma summa 2 so'mdan kichik) — xato, hech narsa yozilmadi", /juda kichik/.test(r.result?.error ?? "") && !q1(`select id from "Customer" where name=${lit(kunName)}`), r.result);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-mln-som", partyHeader, [[custName(1), inn(1), "45 000 000", ""]], OPEN_FIELDS.PARTY), { unit: "1000000" });
check("3.4e2 so'mdagi fayl «mln so'm» bilan yuklansa (45 trln) — xato", /juda katta/.test(r.result?.error ?? ""), r.result);
r = await importOpen("CUSTOMER", toRows(flat!.aoa), { date: "", unit: "1000000", sign: "-1", createMissing: "on" });
const kun = q1(`select id from "Customer" where name=${lit(kunName)}`);
ce = kun ? custEntries(kun.id) : [];
check("3.4f kunlik jadval: yangi mijoz ochildi, 3 kunga +1 500 000 / +500 000 / −2 000 000, qarzi 0; nol mijoz ochilmadi",
  /1 ta mijoz: 3 ta yozuv qo'shildi/.test(r.result?.note ?? "") && /qarzi yo'q 1 ta nom ochilmadi/.test(r.result?.note ?? "") && ce.length === 3
  && eq2(ce[0].amount, 1500000) && eq2(ce[1].amount, 500000) && eq2(ce[2].amount, -2000000) && eq2(custBal(kun.id), 0) && !q1(`select id from "Customer" where name=${lit(zeroName)}`), { res: r.result, ce });
check("3.4g izohda Exceldagi kun oxiri qoldig'i va kirim/chiqim", /kun oxiri qarz 2 000 000 so'm · chiqim 500 000 so'm/.test(q1(`select note from "OpeningBalance" where "customerId"=${lit(kun?.id ?? "")} and "cancelledAt" is null and to_char(date,'YYYY-MM-DD')=${lit(localIso(d2))}`)?.note ?? ""), null);
r = await importOpen("CUSTOMER", toRows(flat!.aoa), { date: "", unit: "1000000", sign: "-1", createMissing: "on" });
check("3.4h kunlik jadval qayta yuklandi — dublikat yo'q (3 tasi o'zgarmadi)", /0 ta yozuv qo'shildi, 3 tasi o'zgarmadi/.test(r.result?.note ?? "") && custEntries(kun.id).length === 3, r.result);
// Fayl oralig'idagi eski yozuv (qo'lda 700 000, faylda bu kun yo'q — «harakatsiz») qayta hisoblanadi: oraliq kun ham Exceldagidek
const c3 = q1(`select id, name from "Customer" where inn=${lit(inn(5))}`);
r = await buh.action("settings/boshlangich-qoldiq/actions#createOpeningAction", [undefined, fd({ kind: "CUSTOMER", entityId: c3.id, date: localIso(d2), sign: "1", amount: "700000" })], "/settings/boshlangich-qoldiq");
check("3.4i qo'lda kiritish: bir mijozga boshqa sanaga ham yozuv mumkin", r.result?.ok === true, r.result);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-oraliq", sanaHeader, [[c3.name, inn(5), localIso(d1), "1 000 000"], [c3.name, inn(5), localIso(d3), "1 000 000"]], [...OPEN_FIELDS.PARTY, { key: "date", label: "Sana", synonyms: ["sana"] }]), { date: "" });
ce = custEntries(c3.id);
check("3.4j oraliqdagi eski yozuv olib tashlandi: faqat birinchi kunga 1 000 000, qarz 1 000 000",
  /1 ta yozuv qo'shildi, 1 tasi olib tashlandi, 1 tasi o'zgarmadi/.test(r.result?.note ?? "") && ce.length === 1 && ce[0].d === localIso(d1) && eq2(custBal(c3.id), 1000000), { res: r.result, ce });

const supName = q1(`select name from "Supplier" where name like ${lit(`QA Yetkazuvchi ${T} №1`)}`).name;
r = await importOpen("SUPPLIER", xlsxRows("qoldiq-yetk", partyHeader, [[supName, "", "12 000 000", ""], [`ООО «Янги» ${T}`, "", "-1 500 000,25", ""], ["", "", "0", ""]], OPEN_FIELDS.PARTY), { createMissing: "on" });
check("3.5 yetkazuvchi qoldig'i: bo'sh qator (nom yo'q, 0) — xato", /3-qator/.test(r.result?.error ?? ""), r.result);
r = await importOpen("SUPPLIER", xlsxRows("qoldiq-yetk2", partyHeader, [[supName, "", "12 000 000", ""], [`ООО «Янги» ${T}`, "", "-1 500 000,25", ""]], OPEN_FIELDS.PARTY), { createMissing: "on" });
check("3.6 yetkazuvchi qoldig'i: 2 ta yozildi (manfiy — avansimiz)", /2 ta yetkazuvchi: 2 ta yozuv qo'shildi/.test(r.result?.note ?? "") && /1 ta yangi karta/.test(r.result?.note ?? ""), r.result);

const accs = q(`select id, name, type from "CashAccount" where "isActive" and name not like 'QA %' order by name`);
const cashName = accs.find((a: { type: string }) => a.type === "CASH").name, bankName = accs.find((a: { type: string }) => a.type === "BANK").name;
const accIds = accs.map((a: { id: string }) => lit(a.id)).join(",");
const cashOpenBefore = q1(`select count(*)::int n from "OpeningBalance" where kind='CASH' and "cancelledAt" is null and "cashAccountId" in (${accIds})`).n;
if (cashOpenBefore === 0) {
  r = await importOpen("CASH", xlsxRows("qoldiq-kassa-xato", ["Hisob", "Qoldiq", "Izoh"], [[cashName, "5 000 000", ""], [bankName, "-2 000 000", "overdraft"], ["Yo'q hisob", "1", ""]], OPEN_FIELDS.CASH));
  check("3.7 kassa qoldig'i: overdraftsiz bank manfiy va noma'lum hisob — xato, hech narsa yozilmadi", /2-qator.*manfiy/.test(r.result?.error ?? "") && /3-qator/.test(r.result?.error ?? "") && q1(`select count(*)::int n from "OpeningBalance" where kind='CASH' and "cancelledAt" is null and "cashAccountId" in (${accIds})`).n === 0, r.result);
  r = await importOpen("CASH", xlsxRows("qoldiq-kassa", ["Hisob", "Qoldiq", "Izoh"], [[cashName, "5 000 000", "kassa"], [bankName, "20 000 000,75", "bank"]], OPEN_FIELDS.CASH));
  check("3.8 kassa/bank qoldig'i yozildi", /2 ta boshlang'ich/.test(r.result?.note ?? ""), r.result);
} else console.log("  (kassa qoldig'i oldin kiritilgan — 3.7/3.8 o'tkazildi)");

const stockKey = q1(`select count(*)::int n from "OpeningBalance" where kind='STOCK' and "cancelledAt" is null and "productId"=(select id from "Product" where code='USTUN')`).n;
r = await importOpen("STOCK", xlsxRows("qoldiq-sklad-xato", ["Mahsulot", "Sklad", "Miqdor", "Tannarx"], [["USTUN", "", "12,5", "150 000"], ["YOQ-MAHSULOT", "", "1", ""], ["FBS24", "", "-3", ""], ["FBS24", "Yo'q sklad", "3", ""]], OPEN_FIELDS.STOCK), { warehouseId: "main" });
check("3.9 sklad qoldig'i: noma'lum mahsulot, manfiy miqdor, noma'lum sklad — 3 xato", /3 ta qatorda xato/.test(r.result?.error ?? ""), r.result);
if (stockKey === 0) {
  r = await importOpen("STOCK", xlsxRows("qoldiq-sklad", ["Mahsulot", "Sklad", "Miqdor", "Tannarx"], [["USTUN", "Asosiy sklad", "12,5", "150 000"]], OPEN_FIELDS.STOCK), { warehouseId: "main" });
  check("3.10 sklad qoldig'i 12,5 dona yozildi", /1 ta boshlang'ich/.test(r.result?.note ?? ""), r.result);
}
r = await sotuv.action("settings/boshlangich-qoldiq/actions#importOpeningsAction", ["CUSTOMER", undefined, fd({ rows: "[]", date: today })], "/dashboard");
check("3.11 sotuvchi qoldiq import qila olmaydi (403 yoki yo'naltirish, 500 emas)", r.status !== 500, `${r.status}`);

// ───────── 4. INN tekshiruvi (9 — STIR, 14 — JSHSHIR; bo'sh joy olib tashlanadi) ─────────
console.log("\n4. INN tekshiruvi");
const INN_MSG = "INN 9 yoki 14 raqamdan iborat bo'lishi kerak";
const inn14 = (n: number) => `4${T.replace(/\D/g, "").padEnd(3, "7").slice(0, 3)}${String(n).padStart(10, "0")}`; // 14 xonali
const spaced = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6)}`;
// Import: yomon INN'lar — qator raqami va aniq xabar, hech narsa yozilmaydi
const cBefore = count(`select id from "Customer"`);
r = await importCustomers(buh, xlsxRows("inn-xato", custHeader, [
  [`INN harf ${T}`, "30512345A", "", "", "", ""],
  [`INN chiziq ${T}`, "305-123-456", "", "", "", ""],
  [`INN 10 xona ${T}`, "3051234567", "", "", "", ""],
  [`INN to'g'ri ${T}`, inn(40), "", "", "", ""],
], CUST_FIELDS));
const innErr = r.result?.error ?? "";
check("4.1 import: harf / chiziq / 10 xonali INN — 3 xato, qator raqami va o'zbekcha xabar bilan",
  /3 ta qatorda xato/.test(innErr) && /1-qator.*INN 9 yoki 14 raqamdan iborat bo'lishi kerak/.test(innErr) && /2-qator/.test(innErr) && /3-qator/.test(innErr) && !/4-qator/.test(innErr), innErr);
check("4.2 import: xatoda hech narsa yozilmadi", count(`select id from "Customer"`) === cBefore);
r = await importCustomers(buh, xlsxRows("inn-togri", custHeader, [
  [`INN bo'shliq ${T}`, spaced(inn(41)), "", "", "", ""],
  [`JSHSHIR ${T}`, inn14(42), "", "", "", ""],
  [`INN yo'q ${T}`, "", "", "", "", ""],
], CUST_FIELDS));
check("4.3 import: «305 123 456» ko'rinishi va 14 xonali JSHSHIR qabul qilindi, INN'siz ham bo'ladi", /3 ta yangi mijoz/.test(r.result?.note ?? ""), r.result);
check("4.4 import: INN bo'sh joysiz saqlandi", count(`select id from "Customer" where inn=${lit(inn(41))}`) === 1 && count(`select id from "Customer" where inn=${lit(inn14(42))}`) === 1);
r = await importSuppliers(xlsxRows("yetk-inn", supHeader, [[`Yetk INN harf ${T}`, "abc123456", "", "", ""]], PARTY_FIELDS));
check("4.5 yetkazuvchi importi: harfli INN — xato", (r.result?.error ?? "").includes(INN_MSG), r.result);
r = await importOpen("CUSTOMER", xlsxRows("qoldiq-inn", partyHeader, [[`Qoldiq INN ${T}`, "12345", "1 000", ""]], OPEN_FIELDS.PARTY), { createMissing: "on" });
check("4.6 boshlang'ich qoldiq importi: noto'g'ri INN — xato", (r.result?.error ?? "").includes(INN_MSG), r.result);

// Qo'lda forma: mijoz
const saveCust = (id: string | null, o: Record<string, string>) => buh.action("customers/actions#saveCustomer", [id, undefined, fd({ creditLimit: "0", isActive: "on", ...o })], "/customers/new");
r = await saveCust(null, { name: `Forma INN xato ${T}`, inn: "1234567890" });
check("4.7 mijoz formasi: 10 xonali INN rad etildi", r.result?.error === INN_MSG, r.result ?? r.status);
r = await saveCust(null, { name: `Forma INN ${T}`, inn: ` ${spaced(inn(43))} ` });
const formCust = q1(`select id, inn from "Customer" where name=${lit(`Forma INN ${T}`)}`);
check("4.8 mijoz formasi: «305 123 456» → 305123456 saqlandi", formCust?.inn === inn(43), { status: r.status, res: r.result, formCust });
// Eski (noto'g'ri) INN li karta: INN o'zgarmasa boshqa maydonlarni saqlash to'silmaydi, o'zgarsa — tekshiriladi
const legacyInn = `L${T}`.slice(0, 8);
exec(`update "Customer" set inn=${lit(legacyInn)} where id=${lit(formCust?.id ?? "")}`);
r = await saveCust(formCust?.id, { name: `Forma INN ${T} (tahrir)`, inn: legacyInn });
check("4.9 eski noto'g'ri INN o'zgartirilmasa — tahrir saqlanadi", !r.result?.error && q1(`select name from "Customer" where id=${lit(formCust?.id ?? "")}`)?.name === `Forma INN ${T} (tahrir)`, r.result ?? r.status);
r = await saveCust(formCust?.id, { name: `Forma INN ${T} (tahrir)`, inn: "98765" });
check("4.10 INN noto'g'ri qiymatga o'zgartirilsa — rad etiladi", r.result?.error === INN_MSG, r.result ?? r.status);

// Qo'lda forma: yetkazuvchi
r = await sklad.action("suppliers/actions#createSupplier", [undefined, fd({ name: `Yetk forma xato ${T}`, inn: "30512345б" })], "/suppliers");
check("4.11 yetkazuvchi formasi: kirill harfli INN rad etildi", r.result?.error === INN_MSG, r.result ?? r.status);
r = await sklad.action("suppliers/actions#createSupplier", [undefined, fd({ name: `Yetk forma ${T}`, inn: spaced(inn14(44).slice(0, 9)) + inn14(44).slice(9) })], "/suppliers");
const formSup = q1(`select id, inn from "Supplier" where name=${lit(`Yetk forma ${T}`)}`);
check("4.12 yetkazuvchi formasi: 14 xonali JSHSHIR (bo'sh joyli) saqlandi", r.result?.ok === true && formSup?.inn === inn14(44), { res: r.result, formSup });
r = await sklad.action("suppliers/actions#updateSupplier", [formSup?.id, undefined, fd({ name: `Yetk forma ${T}`, inn: "12 34" })], `/suppliers/${formSup?.id}`);
check("4.13 yetkazuvchi tahriri: noto'g'ri INN rad etildi", r.result?.error === INN_MSG, r.result ?? r.status);

// ───────── 5. Xodimlar: qiymatlarni moslash (lavozim / bo'lim) ─────────
console.log("\n5. Xodimlar importi — qiymatlarni moslash");
const kadr = new Client("kadr");
await kadr.login("test.kadr");
const EMP_FIELDS: ImportField[] = [
  { key: "fullName", label: "F.I.O.", required: true, synonyms: ["сотрудник", "ф.и.о"] },
  { key: "tabelNo", label: "Tabel", synonyms: ["табельный"] },
  { key: "position", label: "Lavozim", synonyms: ["должност"] },
  { key: "subdivision", label: "Bo'lim", synonyms: ["подразделен"] },
];
const formov = `Formovshik ${T}`, svar = `Сварщик ${T}`, brig = "Test brigada (sinov)", brig2 = `Бригада 2 ${T}`;
exec(`insert into "WorkPosition" (id, name, "sortOrder", "updatedAt") values (${lit(`qa_${T}_formov`)}, ${lit(formov)}, 9990, now()) on conflict (name) do nothing`);
exec(`insert into "Brigade" (id, name) select ${lit(`qa_${T}_brig`)}, ${lit(brig)} where not exists (select 1 from "Brigade" where name=${lit(brig)})`);
exec(`update "Brigade" set "isActive"=true where name=${lit(brig)}`);
check("5.1 taxmin: «Формовщик» = «Formovshik», «Бригада 1» = «Brigada-1» (kirill/lotin, belgilarsiz)",
  matchKey("Формовщик") === matchKey("Formovshik") && matchKey("Бригада 1") === matchKey("Brigada-1") && matchKey("Сварщик") !== matchKey("Formovshik"));
const empHeader = ["Сотрудник", "Табельный номер", "Должность", "Подразделение"];
const tab = (n: number) => `Q${T}${n}`;
const empRows = xlsxRows("xodimlar-moslash", empHeader, [
  ["Бригада 1", "", "", ""], // guruh sarlavhasi → mavjud brigadaga moslanadi
  [`QA Formov ${T}`, tab(1), "Формовщик", ""],
  [`QA Svarshik ${T}`, tab(2), svar, ""],
  [brig2, "", "", ""], // moslanmagan sarlavha → yangi bo'lim
  [`QA Ikkinchi ${T}`, tab(3), "Формовщик", ""],
], EMP_FIELDS);
const importEmp = (rows: unknown[], valueMaps: unknown, extra: Record<string, string> = { createPositions: "on" }) =>
  kadr.action("otdel-kadr/actions#importEmployeesFromExcel", [undefined, fd({ rows: JSON.stringify(rows), valueMaps: JSON.stringify(valueMaps), groupRows: "on", updateExisting: "on", ...extra })], "/otdel-kadr/import");
const empCount = () => count(`select id from "Employee" where "tabelNo" like ${lit(`Q${T}%`)}`);

// Moslash maqsadi tizimda yo'q — xato, hech narsa yozilmaydi
r = await importEmp(empRows, { position: { "Формовщик": `Yo'q lavozim ${T}` } });
check("5.2 moslashda yo'q lavozim tanlansa — tushunarli xato", /Moslash uchun tanlangan lavozim ro'yxatda yo'q/.test(r.result?.error ?? ""), r.result ?? r.status);
r = await importEmp(empRows, { subdivision: { "Бригада 1": `Yo'q brigada ${T}` } });
check("5.3 moslashda yo'q bo'lim tanlansa — xato", /bo'lim \/ brigada topilmadi/.test(r.result?.error ?? ""), r.result ?? r.status);
// «yangi lavozim ochish» o'chiq: moslanmagan «Сварщик» — eski xulq (xato)
r = await importEmp(empRows, { position: { "Формовщик": formov } }, {});
check("5.4 createPositions o'chiq — moslanmagan lavozim xato beradi", (r.result?.error ?? "").includes(`Ro'yxatda yo'q lavozim: ${svar}`), r.result ?? r.status);
check("5.5 xatolarda xodim ham, lavozim ham yozilmadi", empCount() === 0 && count(`select id from "WorkPosition" where name=${lit(svar)}`) === 0);

// To'g'ri: Формовщик → mavjud lavozim, «Сварщик …» → yangi nom bilan (moslash yo'q, o'zi qo'shiladi), Бригада 1 → mavjud brigada
r = await importEmp(empRows, { position: { "Формовщик": formov }, subdivision: { "бригада 1": brig } });
const emp = (n: number) => q1(`select position, subdivision from "Employee" where "tabelNo"=${lit(tab(n))}`);
check("5.6 import bajarildi: 3 xodim, yangi lavozim va yangi bo'lim xabarda", /3 ta xodim qo'shildi/.test(r.result?.note ?? "") && r.result.note.includes(`yangi lavozim ochildi: ${svar}`) && r.result.note.includes(`yangi bo'lim / brigada: ${brig2}`), r.result ?? r.status);
check("5.7 «Формовщик» → mavjud «Formovshik» lavozimiga tushdi (ikkala qatorda)", emp(1)?.position === formov && emp(3)?.position === formov, [emp(1), emp(3)]);
check("5.8 moslanmagan «Сварщик» — yangi ishchi lavozim bo'lib ochildi va xodimga yozildi",
  emp(2)?.position === svar && count(`select id from "WorkPosition" where name=${lit(svar)}`) === 1, emp(2));
check("5.9 sarlavha «Бригада 1» → mavjud «Test brigada (sinov)» bo'limi", emp(1)?.subdivision === brig && emp(2)?.subdivision === brig, [emp(1), emp(2)]);
check("5.10 moslanmagan sarlavha — yangi bo'lim nomi o'zicha yozildi", emp(3)?.subdivision === brig2, emp(3));
check("5.11 yangi lavozim AuditLog'da", count(`select id from "AuditLog" where entity='WorkPosition' and action='CREATE' and after->>'name'=${lit(svar)}`) === 1);

// ───────── 6. Tizimga kiradigan lavozimlarga moslash va «+ Yangi lavozim…» ─────────
console.log("\n6. Lavozimni tizimga kiradigan lavozimga moslash");
const mkBase = (v: string) => matchKey(v).replace(/\d+$/, "");
check("6.1 taxmin: «БРИГАДИР 1» → Brigadir (raqam tashlanadi), «КАССИР» → kassir taxallusi",
  mkBase("БРИГАДИР 1") === matchKey("Brigadir") && matchKey("КАССИР") === matchKey("kassir"));
const labPos = `Лаборант QA ${T}`;
r = await kadr.action("otdel-kadr/actions#createPositionInline", [{ name: labPos, loginRole: null }], "/otdel-kadr/import");
check("6.2 «+ Yangi lavozim…»: kadr import sahifasidan lavozim ochdi", r.result?.ok === true && r.result.name === labPos
  && count(`select id from "WorkPosition" where name=${lit(labPos)} and "loginRole" is null`) === 1, r.result ?? r.status);
const lpRows = xlsxRows("xodimlar-login-lavozim", empHeader, [
  [`QA Kassir ${T}`, tab(11), "КАССИР", ""],
  [`QA Brigadir ${T}`, tab(12), "БРИГАДИР 1", ""],
  [`QA Laborant ${T}`, tab(13), "ЛАБОРАНТ", ""],
], EMP_FIELDS);
const usersBefore = count(`select id from "User"`);
const wpBefore = count(`select id from "WorkPosition"`);
r = await importEmp(lpRows, { position: { "КАССИР": "Kassa / bank", "БРИГАДИР 1": "Brigadir", "ЛАБОРАНТ": labPos } });
check("6.3 import: tizimga kiradigan lavozimga moslash qabul qilindi", /3 ta xodim qo'shildi/.test(r.result?.note ?? "") || r.redirect?.includes("qoshildi=3"), r.result ?? r.redirect ?? r.status);
check("6.4 kartalarda lavozim: Kassa / bank, Brigadir, yangi ochilgan lavozim",
  emp(11)?.position === "Kassa / bank" && emp(12)?.position === "Brigadir" && emp(13)?.position === labPos, [emp(11), emp(12), emp(13)]);
check("6.5 import login OCHMADI va yangi lavozim yaratmadi",
  count(`select id from "User"`) === usersBefore && count(`select id from "WorkPosition"`) === wpBefore
  && count(`select id from "Employee" where "tabelNo" in (${lit(tab(11))}, ${lit(tab(12))}, ${lit(tab(13))}) and "userId" is not null`) === 0);
r = await importEmp(xlsxRows("xodimlar-direktor", empHeader, [[`QA Dir ${T}`, tab(14), "Direktor", ""]], EMP_FIELDS), {});
check("6.6 «Direktor» lavozimi importdan berilmaydi", /importdan berilmaydi/.test(r.result?.error ?? "") && !emp(14), r.result ?? r.status);

fs.rmSync(DIR, { recursive: true, force: true });
summary("excel-imports:");
