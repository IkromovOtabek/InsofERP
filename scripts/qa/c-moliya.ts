/**
 * QA (C) — Moliyaviy hisobotlar (`lib/fin-report`): kategoriya daraxti va eski nomlar, kassa yozuvining manba / sub manba /
 * loyiha / kredit bog'lanishi, PNL (hisoblangan), pul oqimi (DDS) va balans, kredit qoldig'i, asosiy vosita amortizatsiyasi.
 * Server kerak emas — kutubxona to'g'ridan chaqiriladi. Faqat lokal insof_test… bazasi (c-lib tekshiradi).
 * Boshqa ma'lumotga bog'liq bo'lmasin deb hamma tekshiruv O'ZGARISH (delta) bo'yicha: 2020-yil mart oyiga o'z hisobimiz bilan
 * yozamiz va hisobotni yozishdan oldin va keyin solishtiramiz.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_c npx tsx scripts/qa/c-moliya.ts
 */
import { check, section, done } from "./c-lib";
import { db } from "@/lib/db";
import { cashEntrySig, createCashEntry, updateCashEntry } from "@/lib/cash-entry";
import { importCashEntries } from "@/lib/cash-import";
import { categoryOptions, loadCategories, makeResolver, resetCategoryCache } from "@/lib/fin-report/categories";
import { pnlDrill, pnlRange, pnlReport, pnlSum } from "@/lib/fin-report/pnl";
import { DEPRECIATION_LINE } from "@/lib/fin-report/sheet-lines";
import { loadRevenue } from "@/lib/bi/core";
import { dividendDrill, dividendKey, dividendReport } from "@/lib/fin-report/dividend";
import { ddsReport } from "@/lib/fin-report/dds";
import { balanceReport } from "@/lib/fin-report/balance";
import { loanBalances } from "@/lib/fin-report/loans";
import { activeAssets, assetStateAt, depreciationIn } from "@/lib/fin-report/assets";
import type { FinRow } from "@/lib/fin-report/rows";
import { customerDebtSheet, debtAgeReport, parseDebtDay, supplierDebtSheet } from "@/lib/fin-report/debts";
import { avtoReport } from "@/lib/fin-report/avto";
import { finishedReport, monthBounds, rawBalance } from "@/lib/fin-report/sklad";
import { cashCalendar } from "@/lib/fin-report/calendar";
import { monthKeyOf } from "@/lib/fin-report/period";

const M = "2020-03", N = "2020-04";
const val = (rows: FinRow[], key: string, i = 0) => rows.find((r) => r.key === key)?.values[i] ?? 0;
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

async function main() {
  const tag = Date.now() % 1_000_000;
  resetCategoryCache();
  const user = await db.user.findFirst({ select: { id: true } }) ?? await db.user.create({ data: { login: `qa.moliya.${tag}`, passwordHash: "x", fullName: "QA Moliya", role: "ACCOUNTING" } });
  const U = user.id;

  section("1. Kategoriya daraxti va eski nomlar");
  const nodes = await loadCategories();
  const resolve = makeResolver(nodes);
  check("migratsiya kategoriyalari bor (manba + sub manba)", nodes.length >= 30 && nodes.some((n) => n.parentId), nodes.length);
  const y = resolve("Yoqilg'i");
  check("«Yoqilg'i» (eski nom) → Transport / Yoqilg'i", y?.top.name === "Transport" && y.sub?.name === "Yoqilg'i", y);
  const a = resolve("Avans");
  check("«Avans» → Ish haqi / Oylik va avans (alias)", a?.top.name === "Ish haqi" && a.sub?.name === "Oylik va avans", a);
  check("«Boshlang'ich qoldiq» kirimi → Ta'sischi kiritmasi (moliyaviy oqim)", resolve("Boshlang'ich qoldiq")?.top.flow === "FINANCING");
  check("apostrof turlari farq qilmaydi («Yoqilgʻi»)", resolve("Yoqilgʻi")?.top.name === "Transport");
  check("noma'lum nom → topilmaydi", resolve(`QA noma'lum ${tag}`) === null);
  check("Kredit foizi — PNL «INTEREST», kredit so'raydi, foiz qismi", (() => { const k = resolve("Kredit foizi"); return k?.top.pnlLine === "INTEREST" && k.top.needs === "LOAN" && k.top.loanPart === "INTEREST"; })());
  check("Asosiy vosita xaridi — investitsion, PNL'ga kirmaydi", (() => { const k = resolve("Asosiy vosita xaridi"); return k?.top.flow === "INVESTING" && k.top.pnlLine === "NONE"; })());

  // ── Yozishdan oldingi holat (delta uchun) ──
  const months = [M, N];
  const [pnl0, dds0, bal0] = await Promise.all([pnlReport(months), ddsReport(months), balanceReport(months)]);

  section("2. Kassa yozuvlari: manba, sub manba, loyiha, kredit");
  const acc = await db.cashAccount.create({ data: { name: `QA Moliya ${tag}`, type: "CASH" } });
  await db.cashTransaction.create({ data: { type: "OPENING", date: new Date(2020, 1, 15), cashAccountId: acc.id, amount: 5_000_000, category: "Boshlang'ich qoldiq", createdById: U } });
  const loan = await db.loan.create({ data: { kind: "BANK", name: `QA kredit ${tag}`, counterparty: "QA bank", openingBalance: 5_000_000, openingDate: new Date(2020, 0, 1), createdById: U } });
  const project = await db.project.create({ data: { name: `QA loyiha ${tag}`, createdById: U } });
  const d = (day: number) => new Date(2020, 2, day, 12);
  const base = { cashAccountId: acc.id };

  const inc = await createCashEntry({ ...base, type: "INCOME", date: d(5), amount: 200_000, category: "Boshqa tushum" }, U);
  check("kirim «Boshqa tushum» yozildi", !!inc.id, inc.error);
  const fuel = await createCashEntry({ ...base, type: "EXPENSE", date: d(6), amount: 50_000, category: "Yoqilg'i" }, U);
  const fuelRow = fuel.id ? await db.cashTransaction.findUnique({ where: { id: fuel.id } }) : null;
  check("eski nom bilan chiqim → manba «Transport», sub manba «Yoqilg'i» bo'lib saqlandi", fuelRow?.category === "Transport" && fuelRow.subCategory === "Yoqilg'i", fuel.error ?? fuelRow);
  const bad1 = await createCashEntry({ ...base, type: "INCOME", date: d(6), amount: 10_000, category: "Transport" }, U);
  check("chiqim kategoriyasi kirimga — rad etildi", !!bad1.error, bad1);
  const bad2 = await createCashEntry({ ...base, type: "EXPENSE", date: d(6), amount: 10_000, category: "Transport", subCategory: "Elektr" }, U);
  check("boshqa manbaning sub manbasi — rad etildi", !!bad2.error, bad2);
  const prin = await createCashEntry({ ...base, type: "EXPENSE", date: d(7), amount: 300_000, category: "Kredit — asosiy qarz", loanId: loan.id }, U);
  const prinRow = prin.id ? await db.cashTransaction.findUnique({ where: { id: prin.id } }) : null;
  check("kredit asosiy qarzi: loanId + PRINCIPAL", prinRow?.loanId === loan.id && prinRow.loanPart === "PRINCIPAL", prin.error ?? prinRow);
  const intr = await createCashEntry({ ...base, type: "EXPENSE", date: d(8), amount: 40_000, category: "Kredit foizi", loanId: loan.id }, U);
  const intrRow = intr.id ? await db.cashTransaction.findUnique({ where: { id: intr.id } }) : null;
  check("kredit foizi: INTEREST", intrRow?.loanPart === "INTEREST", intr.error ?? intrRow);
  const proj = await createCashEntry({ ...base, type: "EXPENSE", date: d(9), amount: 70_000, category: "Loyihalar", projectId: project.id }, U);
  check("loyiha chiqimi projectId bilan", !!proj.id && (await db.cashTransaction.findUnique({ where: { id: proj.id } }))?.projectId === project.id, proj.error);
  // Divident: uch narsa shart (kimniki, kimga, izoh); berilgan 130 000, qaytgan 30 000 — sof 100 000
  const divTop = await db.cashCategory.findUniqueOrThrow({ where: { name: "Divident" } });
  const divSub = `QA Divident ${tag}`;
  await db.cashCategory.create({ data: { name: divSub, type: divTop.type, parentId: divTop.id, flow: divTop.flow, pnlLine: divTop.pnlLine } });
  resetCategoryCache();
  const dv = { ...base, date: d(10), category: "Divident", subCategory: divSub, counterparty: "QA egasi", note: "QA shaxsiy" };
  const noSub = await createCashEntry({ ...dv, type: "EXPENSE", amount: 1_000, subCategory: null }, U);
  const noWho = await createCashEntry({ ...dv, type: "EXPENSE", amount: 1_000, counterparty: " " }, U);
  const noNote = await createCashEntry({ ...dv, type: "INCOME", amount: 1_000, note: null }, U);
  check("divident: sub manbasiz, «Kimga»siz yoki izohsiz — rad etildi", !!noSub.error && /Kimga/.test(noWho.error ?? "") && /izoh/.test(noNote.error ?? ""), [noSub, noWho, noNote]);
  const div = await createCashEntry({ ...dv, type: "EXPENSE", amount: 130_000 }, U);
  check("divident yozildi", !!div.id, div.error);
  const divBack = await createCashEntry({ ...dv, type: "INCOME", amount: 30_000, note: "QA qaytdi" }, U);
  check("qaytgan divident — kirim bo'lib shu manbaga yozildi", !!divBack.id, divBack.error);
  // Tahrirda ham shu qoida; Excel importi — yangi qatorda majburiy, jurnalda bor eski qator faylni rad etmaydi
  const divRowDb = await db.cashTransaction.findUniqueOrThrow({ where: { id: div.id! } });
  const upd = await updateCashEntry(div.id!, { date: divRowDb.date, cashAccountId: acc.id, amount: 130_000, category: "Divident", subCategory: divSub, counterparty: "", note: "QA shaxsiy", sig: cashEntrySig(divRowDb) }, U);
  check("divident tahriri «Kimga»siz — rad etildi", /Kimga/.test(upd.error ?? ""), upd);
  const imp = (r: Record<string, string>) => importCashEntries([{ date: "10.03.2020", manba: "Divident", sub: divSub, ...r } as never], { defaultAccountId: acc.id, maps: {} as never }, U);
  const i1 = await imp({ exp: "7000", note: "QA import" }), i2 = await imp({ exp: "130000" }), i3 = await imp({ inc: "30000" });
  check("import: yangi divident «Kimga»siz rad etildi, jurnalda bor qatorlar (chiqim ham, kirim ham) o'tkazib yuborildi", "error" in i1 && /Kimga/.test(i1.error) && [i2, i3].every((x) => !("error" in x) && x.skipped === 1), [i1, i2, i3]);
  const optIn = (await categoryOptions("INCOME")).find((c) => c.name === "Divident");
  check("kirim ro'yxatida «Divident» bor (majburiy maydon belgisi bilan)", !!optIn?.dividend && optIn.subs.includes(divSub), optIn);
  const fa = await createCashEntry({ ...base, type: "EXPENSE", date: d(11), amount: 1_200_000, category: "Asosiy vosita xaridi" }, U);
  check("asosiy vosita xaridi yozildi", !!fa.id, fa.error);
  const asset = await db.fixedAsset.create({ data: { name: `QA stanok ${tag}`, group: "Uskuna va jihozlar", acquiredAt: d(11), cost: 1_200_000, lifeMonths: 12, cashTxId: fa.id, createdById: U } });

  section("3. Asosiy vosita va kredit");
  const ast = (await activeAssets()).find((x) => x.id === asset.id)!;
  check("amortizatsiya olingan oyda 0, keyingi oydan 100 000", depreciationIn(ast, M) === 0 && depreciationIn(ast, N) === 100_000 && depreciationIn(ast, "2021-03") === 100_000 && depreciationIn(ast, "2021-04") === 0);
  check("qoldiq qiymat: mart 1 200 000, aprel 1 100 000, muddat oxirida 0", assetStateAt(ast, M).net === 1_200_000 && assetStateAt(ast, N).net === 1_100_000 && assetStateAt(ast, "2021-03").net === 0);
  const lb = (await loanBalances(new Date(2020, 3, 1))).find((l) => l.id === loan.id);
  check("kredit qoldig'i 5 000 000 − 300 000 = 4 700 000, foiz qoldiqqa ta'sir qilmaydi", lb?.balance === 4_700_000 && lb.interestPaid === 40_000, lb);

  section("4. PNL (hisoblangan) — o'zgarish");
  const pnl1 = await pnlReport(months);
  const dp = (k: string, i = 0) => val(pnl1.rows, k, i) - val(pnl0.rows, k, i);
  check("boshqa tushum +200 000", near(dp("other-income"), 200_000), dp("other-income"));
  check("ishlab chiqarish xarajati −50 000 (Transport)", near(dp("prod"), -50_000), dp("prod"));
  check("kredit foizi −40 000; asosiy qarz PNL'ga kirmadi", near(dp("interest"), -40_000), dp("interest"));
  check("loyihalar −70 000 (zavod foydasidan keyin)", near(dp("projects"), -70_000) && near(dp("net"), 200_000 - 50_000 - 40_000), [dp("projects"), dp("net")]);
  check("divident −100 000; asosiy vosita xaridi PNL'ga kirmadi", near(dp("dividend"), -100_000) && near(dp("retained"), 200_000 - 50_000 - 40_000 - 70_000 - 100_000), [dp("dividend"), dp("retained")]);
  const divRow = pnl1.rows.find((r) => r.key === `dividend:${divSub}`);
  check("divident egasi bo'yicha ichki qator: −100 000 (qaytgani ayirilgan); boshqa tushumga qo'shilmadi", divRow?.values[0] === -100_000 && divRow.kind === "sub", divRow);
  const rep = await dividendReport(months);
  const repRow = rep.months.find((m) => m.month === M)?.rows.find((r) => r.name === divSub);
  check("divident hisoboti: berilgan 130 000, qaytgan 30 000, sof 100 000", repRow?.given === 130_000 && repRow.returned === 30_000 && repRow.net === 100_000, repRow);
  const dg = await dividendDrill(months, dividendKey("net", divSub), 0), dBack = await dividendDrill(months, dividendKey("returned", divSub), null);
  check("divident manba paneli: sof — 2 yozuv 100 000, qaytgan — 1 yozuv 30 000", dg?.items.length === 2 && dg.value === 100_000 && dBack?.items.length === 1 && dBack.value === 30_000, [dg, dBack]);
  const pd = await pnlDrill(months, "accrual", `dividend:${divSub}`, 0);
  check("PNL divident qatori manbasi ham −100 000", near(pd?.value ?? 0, -100_000), pd);
  check("aprelda amortizatsiya −100 000", near(dp("prod", 1), -100_000), dp("prod", 1));
  check("«Manbasi aniqlanmagan» o'zgarmadi", near(dp("unknown"), 0), dp("unknown"));
  const projRow = pnl1.rows.find((r) => r.key === `PROJECT:QA loyiha ${tag}`);
  check("loyiha nomi bilan alohida qator", projRow?.values[0] === -70_000, projRow);

  section("5. Pul oqimi (DDS) — o'zgarish");
  const dds1 = await ddsReport(months);
  const dd = (k: string) => val(dds1.rows, k) - val(dds0.rows, k);
  check("joriy oqim +150 000 (kirim 200 000 − yoqilg'i 50 000)", near(dd("OPERATING:net"), 150_000), dd("OPERATING:net"));
  check("moliyaviy oqim −440 000 (kredit 300 000 + foiz 40 000 + divident 100 000)", near(dd("FINANCING:net"), -440_000), dd("FINANCING:net"));
  check("investitsion oqim −1 270 000 (vosita + loyiha)", near(dd("INVESTING:net"), -1_270_000), dd("INVESTING:net"));
  check("sof oqim −1 560 000", near(dd("net"), -1_560_000), dd("net"));
  const openRow = dds1.accountRows.find((r) => r.key === `acc:${acc.id}:open`), closeRow = dds1.accountRows.find((r) => r.key === `acc:${acc.id}:close`);
  check("hisob: boshlang'ich 5 000 000 → yakuniy 3 440 000", openRow?.values[0] === 5_000_000 && closeRow?.values[0] === 3_440_000, [openRow?.values, closeRow?.values]);
  check("tekshiruv qatori 0", dds1.check.every((v) => v === 0), dds1.check);

  section("6. Balans — o'zgarish");
  const bal1 = await balanceReport(months);
  // Balansda birinchi ustun — davr boshi (01.03), keyin oy oxirlari: mart = 1, aprel = 2
  const db_ = (k: string, i = 1) => val(bal1.rows, k, i) - val(bal0.rows, k, i);
  check("asosiy vositalar: mart +1 200 000, aprel +1 100 000", near(db_("fixed"), 1_200_000) && near(db_("fixed", 2), 1_100_000) && near(db_("fixed", 0), 0), [db_("fixed", 0), db_("fixed"), db_("fixed", 2)]);
  check("bank kreditlari +4 700 000", near(db_("liab:bank"), 4_700_000), db_("liab:bank"));
  check("pul +3 440 000 (yangi hisob)", near(db_("cash"), 3_440_000), db_("cash"));
  check("aktiv = passiv", bal1.rows.find((r) => r.key === "a:total")!.values.every((v, i) => near(v ?? 0, bal1.rows.find((r) => r.key === "p:total")!.values[i] ?? 0)));
  const diff0 = bal0.capitalRows.find((r) => r.key === "cap:diff")!.values, diff1 = bal1.capitalRows.find((r) => r.key === "cap:diff")!.values;
  // Mart: kapital −60 000 (= PNL natijasi). Kredit va hisob fevraldagi boshlang'ich qoldiq — fevral oxiri kapitaliga kiradi
  check("kapital tekshiruvi: martda yozuvlarimiz farq qo'shmadi", near((diff1[1] ?? 0) - (diff0[1] ?? 0), 0), [diff0, diff1]);
  check("balans ustunlari: 01.03.2020, 31.03.2020, 30.04.2020", bal1.labels.join(",") === "01.03.2020,31.03.2020,30.04.2020", bal1.labels);
  check("PNL: jadval atamalari (Xodimlar maoshlari, Amortizatsiya…) nol bo'lsa ham turadi", ["prod:Xodimlar maoshlari", "prod:Amortizatsiya (bino, uskuna, mashinalar eskirishi)", "admin:Kurs farqi", "comm:Xayriya"].every((k) => pnl1.rows.some((r) => r.key === k)));
  check("PNL: yoqilg'i «Avtotransport» qatorida", near((pnl1.rows.find((r) => r.key === "prod:Avtotransport")?.values[0] ?? 0) - (pnl0.rows.find((r) => r.key === "prod:Avtotransport")?.values[0] ?? 0), -50_000));
  check("DDS: kredit «Kridit va kridit foizi», divident «Divident» qatorida", near(val(dds1.rows, "FINANCING:Kridit va kridit foizi") - val(dds0.rows, "FINANCING:Kridit va kridit foizi"), -340_000) && near(val(dds1.rows, "FINANCING:Divident") - val(dds0.rows, "FINANCING:Divident"), -100_000));

  section("Retseptdan tashqari material sarfi (hisoblangan PNL)");
  // 2020-05: boshqa yozuvlarga tegmaydigan oy. Kirim 10 × 1 000, berildi 4, brigadadan qaytdi 1, inventarizatsiya ortig'i 2 (sarf emas);
  // kirimga bog'langan «Yoqilg'i» to'lovi 10 000 — hisoblangan PNL'ga kirmasligi kerak (xarajat skladdan chiqqanda)
  const O = "2020-05", od = (day: number) => new Date(2020, 4, day, 12);
  const wh = await db.warehouse.findFirst({ select: { id: true } }) ?? await db.warehouse.create({ data: { name: `QA sklad ${tag}` } });
  const mat = await db.material.create({ data: { code: `QA-SARF-${tag}`, name: `QA elektrod ${tag}`, unit: "kg" } });
  const [pnlA, balA] = await Promise.all([pnlReport([O]), balanceReport([O])]);
  const mv = (type: "RECEIPT" | "ISSUE" | "BRIGADE_RETURN" | "ADJUSTMENT", qty: number, day: number) =>
    db.stockMove.create({ data: { type, warehouseId: wh.id, materialId: mat.id, qty, unitCost: 1_000, date: od(day), createdById: U } });
  await mv("RECEIPT", 10, 2); await mv("ISSUE", -4, 3); await mv("BRIGADE_RETURN", 1, 4); await mv("ADJUSTMENT", 2, 5);
  await db.cashTransaction.create({ data: { type: "EXPENSE", date: od(2), cashAccountId: acc.id, amount: 10_000, category: "Transport", subCategory: "Yoqilg'i", refType: "GoodsReceipt", refId: `qa-${tag}`, createdById: U } });
  const [pnlB, balB] = await Promise.all([pnlReport([O]), balanceReport([O])]);
  const dq = (k: string) => val(pnlB.rows, k) - val(pnlA.rows, k);
  check("sklad sarfi −3 000 (berildi 4 − qaytdi 1; kirim va ortiqcha sarf emas)", near(dq("prod:Sklad sarfi: boshqa materiallar"), -3_000), dq("prod:Sklad sarfi: boshqa materiallar"));
  check("kirimga bog'langan to'lov hisoblangan PNL'ga kirmadi (faqat sklad sarfi)", near(dq("prod"), -3_000) && near(dq("prod:Avtotransport"), 0), [dq("prod"), dq("prod:Avtotransport")]);
  const pnlCash = await pnlReport([O], "cash");
  check("pul asosida — kassadagi to'lov o'z qatorida, sklad sarfi yo'q", !pnlCash.rows.some((r) => r.key.startsWith("prod:Sklad sarfi")));
  const capA = balA.capitalRows.find((r) => r.key === "cap:diff")!.values, capB = balB.capitalRows.find((r) => r.key === "cap:diff")!.values;
  // Sklad +9 000 (10 − 4 + 1 + 2), pul −10 000, foyda −3 000 → farq faqat inventarizatsiya ortig'i +2 000 (u PNL'ga kirmaydi:
  // musbat tuzatish boshlang'ich qoldiq ham bo'lishi mumkin — kapital); kirim to'lovi ham, sarf ham farq qo'shmadi
  check("balans: kapital farqi faqat inventarizatsiya ortig'i (+2 000)", near((capB[1] ?? 0) - (capA[1] ?? 0), 2_000), [capA, capB]);

  section("Logistika moli (avto zapchast, moy, yoqilg'i): xarajati kassadan, skladdan berilgani xarajat emas");
  // 2020-10: boshqa yozuvlarga tegmaydigan oy. Kirim: 5 filtr × 1 200 = 6 000 (avto zapchast) va 4 × 1 000 = 4 000 (zavodniki)
  const X = "2020-10", xd = (day: number) => new Date(2020, 9, day, 12);
  const auto = await db.material.create({ data: { code: `QA-AVTO-${tag}`, name: `QA filtr ${tag}`, unit: "dona", category: "AVTO_ZAPCHAST" } });
  const supX = await db.supplier.create({ data: { name: `QA avto ta'minotchi ${tag}` } });
  const recX = await db.goodsReceipt.create({ data: { docNo: `QA-AZ-${tag}`, date: xd(2), supplierId: supX.id, warehouseId: wh.id, items: { create: [{ materialId: auto.id, qty: 5, price: 1_200 }, { materialId: mat.id, qty: 4, price: 1_000 }] } } });
  const [pnlX0] = await Promise.all([pnlReport([X])]);
  await db.stockMove.create({ data: { type: "ISSUE", warehouseId: wh.id, materialId: auto.id, qty: -2, unitCost: 1_200, date: xd(3), createdById: U } });
  const pnlX1 = await pnlReport([X]);
  check("avto zapchast skladdan berildi — PNL o'zgarmadi", near(val(pnlX1.rows, "prod") - val(pnlX0.rows, "prod"), 0) && !pnlX1.rows.some((r) => r.key.startsWith("prod:Sklad sarfi") && (r.values[0] ?? 0) !== 0), val(pnlX1.rows, "prod") - val(pnlX0.rows, "prod"));
  await db.cashTransaction.create({ data: { type: "EXPENSE", date: xd(4), cashAccountId: acc.id, amount: 10_000, category: "Transport", subCategory: "Zapchast", refType: "GoodsReceipt", refId: recX.id, createdById: U } });
  const pnlX2 = await pnlReport([X]), dx = (k: string) => val(pnlX2.rows, k) - val(pnlX1.rows, k);
  check("kirimga bog'langan 10 000 to'lovning avto zapchast ulushi (60 %) — Avtotransport −6 000, qolgani sklad qoldig'i", near(dx("prod:Avtotransport"), -6_000) && near(dx("prod"), -6_000), [dx("prod:Avtotransport"), dx("prod")]);

  section("Sotib oluvchi pulini qaytarish (PNL qatori CUSTOMER_REFUND)");
  // 2020-09: boshqa yozuvlarga tegmaydigan oy. Qaytarilgan 80 000 — xarajat emas, Daromaddan ayiriladi
  const R = "2020-09";
  await db.cashCategory.create({ data: { name: `QA qaytarish ${tag}`, type: "EXPENSE", flow: "OPERATING", pnlLine: "CUSTOMER_REFUND", sort: 500 } });
  resetCategoryCache();
  const [pnlR0, pnlRc0] = await Promise.all([pnlReport([R]), pnlReport([R], "cash")]);
  await db.cashTransaction.create({ data: { type: "EXPENSE", date: new Date(2020, 8, 10, 12), cashAccountId: acc.id, amount: 80_000, category: `QA qaytarish ${tag}`, createdById: U } });
  const [pnlR1, pnlRc1] = await Promise.all([pnlReport([R]), pnlReport([R], "cash")]);
  const dr = (k: string) => val(pnlR1.rows, k) - val(pnlR0.rows, k), drc = (k: string) => val(pnlRc1.rows, k) - val(pnlRc0.rows, k);
  check("qaytarish qatori −80 000, Daromad −80 000", near(dr("refund"), -80_000) && near(dr("income"), -80_000), [dr("refund"), dr("income")]);
  check("xarajat qatorlariga tushmadi, operatsion foyda −80 000", ["prod", "admin", "comm", "unknown"].every((k) => near(dr(k), 0)) && near(dr("operating"), -80_000), ["prod", "admin", "comm", "unknown", "operating"].map(dr));
  check("pul asosida ham Daromaddan ayirildi", near(drc("refund"), -80_000) && near(drc("income"), -80_000), [drc("refund"), drc("income")]);

  section("Ish haqi: vedomost to'lovi o'z oyiga (ikki marta sanalmaydi)");
  // 2020-06 yakuniy vedomost tasdiqlangan (1 000 000), puli 2020-07-05 da to'landi; 2020-08 da faqat avans (300 000), yakuniy yo'q
  const pr = (month: string, kind: "FINAL" | "ADVANCE", status: "APPROVED" | "PAID", gross: number) =>
    db.payrollRun.create({ data: { docNo: `QA-IH-${tag}-${month}-${kind}`, month, kind, status, gross, net: gross, createdById: U } });
  const [pnlP0] = await Promise.all([pnlReport(["2020-06", "2020-07", "2020-08"])]);
  const runJun = await pr("2020-06", "FINAL", "APPROVED", 1_000_000);
  const runAug = await pr("2020-08", "ADVANCE", "PAID", 300_000);
  const payTx = (runId: string, date: Date, amount: number) => db.cashTransaction.create({ data: { type: "EXPENSE", date, cashAccountId: acc.id, amount, category: "Ish haqi", refType: "Payroll", refId: runId, createdById: U } });
  await payTx(runJun.id, new Date(2020, 6, 5, 12), 1_000_000);
  await payTx(runAug.id, new Date(2020, 7, 15, 12), 300_000);
  const pnlP1 = await pnlReport(["2020-06", "2020-07", "2020-08"]);
  const dpp = (k: string, i: number) => val(pnlP1.rows, k, i) - val(pnlP0.rows, k, i);
  check("iyun: vedomost hisoblangani −1 000 000", near(dpp("prod", 0), -1_000_000), dpp("prod", 0));
  check("iyul: iyun maoshining to'lovi PNL'ga qayta kirmadi", near(dpp("prod", 1), 0), dpp("prod", 1));
  check("avgust: yakuniy yo'q — to'langan avans −300 000 va izoh", near(dpp("prod", 2), -300_000) && pnlP1.notes.some((t) => t.includes("08.2020")), [dpp("prod", 2), pnlP1.notes]);
  const pnlJul = await pnlReport(["2020-07"]);
  check("faqat iyul hisoboti ham iyun to'lovini olmaydi", !pnlJul.notes.some((t) => t.includes("07.2020")));

  section("Ta'minotchi qarzi: kalendar = Balans ta'rifi");
  // Boshlang'ich qarz 1 000 000, unga bog'lanmagan to'lov 400 000 → kalendarda 600 000 (oldin 1 000 000 qolardi)
  const supQ = await db.supplier.create({ data: { name: `QA ta'minotchi ${tag}` } });
  await db.openingBalance.create({ data: { kind: "SUPPLIER", supplierId: supQ.id, date: new Date(Date.now() - 86_400_000), amount: 1_000_000, createdById: U } });
  await db.cashTransaction.create({ data: { type: "EXPENSE", date: new Date(), cashAccountId: acc.id, amount: 400_000, category: "Xomashyo", supplierId: supQ.id, createdById: U } });
  const calS = await cashCalendar();
  const due = calS.suppliers.find((x) => x.supplierId === supQ.id);
  check("kalendar: bog'lanmagan to'lov eng eski qarzni yopdi — 600 000", near(due?.debt ?? 0, 600_000), due);

  section("Qarz varaqlari (Tahlil → Mijozlar)");
  const today = parseDebtDay();
  const [age, cust, cash, bank, sup] = await Promise.all([debtAgeReport(today), customerDebtSheet(today), customerDebtSheet(today, "CASH"), customerDebtSheet(today, "BANK"), supplierDebtSheet(today)]);
  check("qarz yoshi: oraliqlar yig'indisi = jami qarz", near(age.buckets.reduce((a, b) => a + b, 0), age.total), [age.buckets, age.total]);
  check("qarz yoshi jami = xaridorlar varag'idagi bugungi qarz", near(age.total, cust.total.now.debt), [age.total, cust.total.now.debt]);
  check("qarz yoshi: 60 kundan eski ≤ 30 kundan eski ≤ jami", age.over60 <= age.over30 + 0.01 && age.over30 <= age.total + 0.01);
  check("Mijoz turi: naqd + perechisleniye = hammasi", cash.rows.length + bank.rows.length === cust.rows.length && near(cash.total.now.debt + bank.total.now.debt, cust.total.now.debt));
  check("xaridorlar: sukut davri — boshidan", cust.allTime && sup.allTime);
  check("xaridorlar: davr boshi + sotib olgan − to'lagan = davr oxiri", cust.rows.every((r) => near((r.open.debt - r.open.advance) + r.sold - r.paid, r.now.debt - r.now.advance)));
  const custMonth = await customerDebtSheet(today, null, new Date(today.getFullYear(), today.getMonth(), 1));
  check("xaridorlar (shu oy): davr oxiri boshidan hisobdagi bilan bir xil", near(custMonth.total.now.debt, cust.total.now.debt) && near(custMonth.total.now.advance, cust.total.now.advance), [custMonth.total.now, cust.total.now]);
  check("ta'minotchilar: o'zgarish = bugungi sof − oy boshidagi sof", sup.rows.every((r) => near(r.change, (r.now.debt - r.now.advance) - (r.open.debt - r.open.advance))));
  check("kelajak sanasi bugunga tushadi", parseDebtDay("2999-01-01").getTime() === today.getTime());

  section("Oylik varaqlar: Avtotransport, Xom-ashyo, Tayyor mahsulot");
  const cur = monthKeyOf(new Date());
  const [avto, raw, fin] = await Promise.all([avtoReport(monthBounds(cur).from, monthBounds(cur).to), rawBalance(cur), finishedReport(cur)]);
  check("avto: jami reys = mashinalar yig'indisi = kunlar yig'indisi", avto.total.trips === avto.rows.reduce((a, r) => a + r.trips, 0) && avto.total.trips === avto.days.reduce((a, d) => a + d.trips, 0), [avto.total.trips, avto.days.length]);
  check("avto: jami xarajat = yoqilg'i + ish haqi + remont + boshqa", avto.rows.every((r) => near(r.total, r.fuelSum + r.pay + r.repair + r.other)) && avto.rows.every((r) => near(r.profit, r.revenue - r.total)));
  check("avto: farq = kassa − mexanik", avto.rows.every((r) => near(r.cashDiff, r.cash - r.mechanic)));
  check("xom-ashyo: haqiqiy sarf = oy boshi + kirim − oy oxiri, farq = sarf − norma", raw.rows.every((r) => Math.abs(r.fact - (r.open + r.received - r.close)) < 0.01 && Math.abs(r.diff - (r.fact - r.norm)) < 0.01));
  check("xom-ashyo: guruh jami = qatorlar yig'indisi", raw.groups.every((g) => !g.total || Math.abs(g.total.fact - g.rows.reduce((a, r) => a + r.fact, 0)) < 0.01));
  check("tayyor mahsulot: oy oxiri = boshi + ishlab chiqarildi + boshqa kirim − jami chiqim", fin.rows.every((r) => Math.abs(r.close - (r.open + r.produced + r.otherIn - r.out)) < 0.01 && Math.abs(r.out - (r.defect + r.shipped + r.otherOut)) < 0.01));

  section("PNL: realizatsiya — nom bo'yicha bog'lash, retseptsizga taxminiy tannarx, qisqa davr");
  // 2019-05 — boshqa testlar yozmaydigan oy. A — retseptli (100 kg × 1 000 = 100 000 / m³), B — retseptsiz
  const RM = "2019-05", rd = (day: number) => new Date(2019, 4, day, 12);
  const [pr0, rg0] = await Promise.all([pnlReport([RM]), pnlRange(rd(1), rd(16))]);
  const whR = await db.warehouse.findFirst({ select: { id: true } }) ?? await db.warehouse.create({ data: { name: `QA sklad ${tag}` } });
  const semR = await db.material.create({ data: { code: `QAPS${tag}`, name: `QA PNL sement ${tag}`, unit: "kg" } });
  await db.stockMove.create({ data: { warehouseId: whR.id, createdById: U, date: rd(1), type: "RECEIPT", materialId: semR.id, qty: 1_000, unitCost: 1_000 } });
  const pA = await db.product.create({ data: { code: `QAPA${tag}`, name: `QA PNL Beton A ${tag}`, unit: "m3", price: 500_000 } });
  const pB = await db.product.create({ data: { code: `QAPB${tag}`, name: `QA PNL Beton B ${tag}`, unit: "m3", price: 500_000 } });
  await db.recipe.create({ data: { productId: pA.id, items: { create: [{ materialId: semR.id, qtyPerM3: 100 }] } } });
  const rz = { payGroup: "CASH", customerName: `QA PNL mijoz ${tag}`, groupName: "Beton", unit: "m3", createdById: U };
  // A — katalogga bog'lanmagan, nomi boshqa registrda va ortiqcha bo'sh joy bilan; B — bog'langan, retsepti yo'q
  await db.realizationEntry.create({ data: { ...rz, date: rd(10), productName: `  qa pnl  beton a ${tag}`, qty: 10, price: 400_000 } });
  await db.realizationEntry.create({ data: { ...rz, date: rd(20), productId: pB.id, productName: pB.name, qty: 5, price: 400_000 } });
  const revR = await loadRevenue(rd(1), new Date(2019, 5, 1));
  const rA = revR.find((r) => r.product === pA.name), rB = revR.find((r) => r.productId === pB.id);
  check("bog'lanmagan qator nomi bo'yicha katalog mahsulotiga ulandi, tannarx retseptdan (10 × 100 000)", rA?.productId === pA.id && rA.costKnown && near(rA.cost, 1_000_000), rA);
  check("retseptsiz qatorga taxminiy tannarx: shu oy m³ ulushi 1 000 000 / 4 000 000 → 2 000 000 × 25%", rB?.costKnown === false && near(rB.estCost ?? -1, 500_000), rB);
  const pr1 = await pnlReport([RM]);
  const dRz = (k: Parameters<typeof pnlSum>[1]) => pnlSum(pr1.parts, k) - pnlSum(pr0.parts, k);
  check("PNL tannarx +1 500 000 (shundan taxminiy 500 000), tannarxsiz tushum yo'q", near(dRz("cogs"), 1_500_000) && near(dRz("cogsEst"), 500_000) && near(dRz("uncosted"), 0), [dRz("cogs"), dRz("cogsEst"), dRz("uncosted")]);
  check("PNL yalpi foyda +4 500 000 (6 000 000 − 1 500 000), «shundan taxminiy» qatori bor", near(dRz("gross"), 4_500_000) && val(pr1.rows, "cogs-est") <= -500_000 + 0.01, [dRz("gross"), val(pr1.rows, "cogs-est")]);
  check("PNL qatorlari va `parts` bir xil: yalpi foyda", near(val(pr1.rows, "gross"), pnlSum(pr1.parts, "gross")));
  const rg1 = await pnlRange(rd(1), rd(16));
  check("qisqa davr (1–15 may): faqat A sotuvi — tannarx +1 000 000, taxmin yo'q", near(pnlSum(rg1.parts, "cogs") - pnlSum(rg0.parts, "cogs"), 1_000_000) && near(pnlSum(rg1.parts, "cogsEst") - pnlSum(rg0.parts, "cogsEst"), 0));
  const depKey = `prod:${DEPRECIATION_LINE}`;
  const [aprM, aprH] = await Promise.all([pnlReport([N]), pnlRange(new Date(2020, 3, 1), new Date(2020, 3, 16))]);
  check("qisqa davrda amortizatsiya kunlarga bo'linadi: aprelning 15/30 kuni → yarmi", val(aprM.rows, depKey) !== 0 && near(val(aprH.rows, depKey), val(aprM.rows, depKey) / 2), [val(aprM.rows, depKey), val(aprH.rows, depKey)]);

  done();
}

main().catch((e) => { console.error(e); process.exit(1); });
