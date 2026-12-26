// Takror mijozlar va bog'lanmagan to'lovlar (2026-12-26): birlashtirishda barcha bog'lanish (CRM ham) ko'chadi va jami qarz
// o'zgarmaydi; bitta telefon bilan ikkinchi karta ochilmaydi (direktor — sabab bilan); realizatsiya va kassa nom ichidagi
// telefon bo'yicha bog'lanadi; mijozsiz «Savdo» kirimi rad; «Bog'lanmagan to'lovlar» oynasi va bog'lash.
// Ishga tushirish (server ishlab turgan, .next build bor papkada):
//   QA_BASE=http://localhost:3210 QA_DATABASE_URL=postgresql://…/insof_test_x DATABASE_URL=$QA_DATABASE_URL npx tsx scripts/qa/mijoz-takror.mts
import { readFileSync } from "node:fs";
// @ts-expect-error — .mjs yordamchilari (tipsiz)
import { Client, fd, check, eq2, summary } from "./client.mjs";

const url = process.env.DATABASE_URL ?? "";
if (!/\/insof_test[^/]*$/.test(url.split("?")[0]) || /insof_test_golden/.test(url)) { console.error("DATABASE_URL test bazasi emas"); process.exit(2); }

const { db } = await import("../../src/lib/db");
const { mergeCustomers } = await import("../../src/lib/customer-merge");
const { saveCustomerLib } = await import("../../src/lib/customer-admin");
const { customerBalance } = await import("../../src/lib/receivables");
const { createCashEntry, updateCashEntry, cashEntrySig } = await import("../../src/lib/cash-entry");
const { linkUnlinkedPayment, unlinkedPayments, UNLINKED_WHERE } = await import("../../src/lib/unlinked-payments");
const { findPayer, loadPartyIndex } = await import("../../src/lib/counterparty-link");

const T = Date.now().toString(36).slice(-6);
let seq = Date.now() % 9_000_000;
/** Bazada yo'q yangi raqam: +998 90 XXX XX XX */
const num = () => { seq = (seq + 7919) % 9_000_000; return `90${String(1_000_000 + seq)}`; };
const pretty = (n: string) => `${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5, 7)} ${n.slice(7)}`;
const bal = async (id: string) => (await customerBalance(id)).balance;
const sale = await db.user.findFirstOrThrow({ where: { login: "test.sotuv" } });
const buhU = await db.user.findFirstOrThrow({ where: { login: "test.buh" } });
const dirU = await db.user.findFirstOrThrow({ where: { login: "test.direktor" } });
const kassa = await db.cashAccount.findFirstOrThrow({ where: { type: "CASH", isActive: true }, orderBy: { name: "asc" } });
const day = new Date(new Date().toISOString().slice(0, 10));
const input = (name: string, phone: string | null) => ({ name, phone, inn: null, address: null, contactPerson: null, creditLimit: 0, isActive: true });

console.log("\n── Birlashtirish: hamma bog'lanish ko'chadi");
// Customer'ga bog'langan har model birlashtirish kodida bo'lsin: yangi jadval qo'shilib, bu yerda unutilsa test yiqiladi
const schema = readFileSync("prisma/schema.prisma", "utf8"), code = readFileSync("src/lib/customer-merge.ts", "utf8");
const linked = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].filter((m) => m[1] !== "Customer" && /^\s+\w+\s+Customer\??\s+@relation\(.*fields:/m.test(m[2]!)).map((m) => m[1]!);
const missing = linked.filter((m) => !new RegExp(`tx\\.${m[0]!.toLowerCase()}${m.slice(1)}\\.`).test(code));
check(`T1 sxemadagi ${linked.length} ta bog'lanish birlashtirish kodida bor`, linked.length >= 20 && !missing.length, missing);

const pA = num(), pB = num(), pX = num();
const src = await db.customer.create({ data: { name: `QA Takror ${T} (${pretty(pA)})`, phone: `+998${pA}`, phoneNorm: `+998${pA}`, crmAt: new Date(), region: "QA viloyat", crmNote: "eski karta izohi" } });
const tgt = await db.customer.create({ data: { name: `QA Asosiy ${T}`, phone: `+998${pB}`, phoneNorm: `+998${pB}` } });
const stage = await db.crmStage.findFirst({ select: { id: true, pipelineId: true } });
const opt = await db.crmOption.findFirst({ select: { id: true } });
await db.crmNote.create({ data: { customerId: src.id, userId: sale.id, text: "QA izoh" } });
await db.crmTask.create({ data: { customerId: src.id, text: "QA vazifa", dueAt: new Date(), assigneeId: sale.id, createdById: sale.id } });
await db.crmCall.create({ data: { uuid: `qa-${T}`, direction: "IN", startedAt: new Date(), customerId: src.id } });
await db.customerPhone.create({ data: { customerId: src.id, name: "Prorab", phone: `+998${pX}`, phoneNorm: `+998${pX}` } });
await db.plannedFlow.create({ data: { date: day, type: "INCOME", amount: 1000, counterparty: src.name, customerId: src.id, createdById: buhU.id } });
if (stage) await db.crmDeal.create({ data: { customerId: src.id, pipelineId: stage.pipelineId, stageId: stage.id, name: "QA sdelka" } });
// Ikkala kartada bir xil teg — ko'chirishda to'qnashmasin
if (opt) await db.crmClientTag.createMany({ data: [{ customerId: src.id, optionId: opt.id }, { customerId: tgt.id, optionId: opt.id }] });
const inc = (customerId: string, amount: number) => createCashEntry({ type: "INCOME", date: day, cashAccountId: kassa.id, amount, category: "Savdo", customerId }, buhU.id);
const p1 = await inc(src.id, 300_000), p2 = await inc(tgt.id, 200_000);
const before = (await bal(src.id)) + (await bal(tgt.id));
const txBefore = await db.cashTransaction.findUniqueOrThrow({ where: { id: p1.id! } });
const m = await mergeCustomers(src.id, tgt.id, "QA takror karta", dirU.id);
const left = await Promise.all([db.crmNote.count({ where: { customerId: src.id } }), db.crmTask.count({ where: { customerId: src.id } }), db.crmCall.count({ where: { customerId: src.id } }), db.crmDeal.count({ where: { customerId: src.id } }), db.customerPhone.count({ where: { customerId: src.id } }), db.crmClientTag.count({ where: { customerId: src.id } }), db.plannedFlow.count({ where: { customerId: src.id } }), db.cashTransaction.count({ where: { customerId: src.id } })]);
check("T2 birlashdi, eski kartada hech narsa qolmadi", m.ok && !p2.error && left.every((n) => n === 0), [m, left]);
check("T3 jami qarz oldin = keyin", eq2(before, -500_000) && eq2((await bal(src.id)) + (await bal(tgt.id)), before) && eq2(await bal(tgt.id), before), before);
const txAfter = await db.cashTransaction.findUniqueOrThrow({ where: { id: p1.id! } });
check("T4 to'lov sanasi, summasi va hisobi o'zgarmadi", +txAfter.date === +txBefore.date && eq2(Number(txAfter.amount), 300_000) && txAfter.cashAccountId === txBefore.cashAccountId && txAfter.customerId === tgt.id);
const t2 = await db.customer.findUniqueOrThrow({ where: { id: tgt.id }, include: { extraPhones: true, crmTasks: true, crmNotes: true, crmCalls: true, crmTags: true } });
check("T5 CRM ma'lumoti asosiy kartada: izoh, vazifa, qo'ng'iroq, teg bitta", t2.crmTasks.length === 1 && t2.crmNotes.length === 1 && t2.crmCalls.length === 1 && t2.crmTags.length === (opt ? 1 : 0) && !!t2.crmAt && t2.region === "QA viloyat", t2);
check("T6 eski telefon va prorab raqami saqlandi, eski nom — boshqa nomlarida", [pA, pX].every((n) => t2.extraPhones.some((e) => e.phoneNorm === `+998${n}`)) && t2.aliases.includes(src.name), [t2.extraPhones.map((e) => e.phoneNorm), t2.aliases]);

console.log("\n── Bitta telefon — bitta karta");
const sotuvchi = { userId: sale.id, role: "SALES" as const }, direktor = { userId: dirU.id, role: "DIRECTOR" as const };
let r = await saveCustomerLib(null, input(`QA Boshqa ${T}`, "12345"), sotuvchi, null);
check("T7 yaroqsiz telefon rad", !r.ok && /\+998/.test(r.error), r);
r = await saveCustomerLib(null, input(`QA Boshqa ${T}`, pB), sotuvchi, null, "sababi bor");
check("T8 band telefon: sotuvchi sabab yozsa ham rad, egasi aytiladi", !r.ok && r.error.includes(tgt.name) && !r.phoneTaken, r);
r = await saveCustomerLib(null, input(`QA Boshqa ${T}`, pA), sotuvchi, null);
check("T9 birlashtirilgan eski raqam ham band", !r.ok && r.error.includes(tgt.name), r);
r = await saveCustomerLib(null, input(`QA Nomda ${T} (${pretty(pB)})`, null), sotuvchi, null);
check("T10 raqam nom ichida yozilsa ham rad", !r.ok && r.error.includes(tgt.name), r);
r = await saveCustomerLib(null, input(`QA Istisno ${T}`, pB), direktor, null);
check("T11 direktorga ham sababsiz rad, sabab so'raladi", !r.ok && r.phoneTaken === true, r);
r = await saveCustomerLib(null, input(`QA Istisno ${T}`, pB), direktor, null, "Aka-uka, bitta telefon");
const ex = r.ok ? await db.auditLog.count({ where: { entity: "CustomerPhoneException", entityId: r.id } }) : 0;
check("T12 direktor sabab bilan ochadi, sabab AuditLog'da", r.ok && ex === 1, [r, ex]);
const pC = num();
const [x, y] = await Promise.all([saveCustomerLib(null, input(`QA Poyga 1 ${T}`, pC), sotuvchi, null), saveCustomerLib(null, input(`QA Poyga 2 ${T}`, pC), sotuvchi, null)]);
check("T13 bir vaqtda bitta raqam bilan ikki karta — faqat bittasi", [x, y].filter((z) => z.ok).length === 1, [x, y]);

console.log("\n── Telefon bo'yicha bog'lash");
const pD = num();
const d1 = await db.customer.create({ data: { name: `QA Yangiobod ${T}`, phone: `+998${pD}`, phoneNorm: `+998${pD}`, aliases: ["Yangiobod"] } });
const idx = await loadPartyIndex();
check("T14 nomi boshqa, telefoni mos → topildi", findPayer(idx, `Boshqacha nom (${pretty(pD)})`)?.id === d1.id);
check("T15 faqat hudud nomi — bog'lanmaydi", !findPayer(idx, "Yangiobod"), findPayer(idx, "Yangiobod"));
check("T16 ikki kartadagi raqam — noaniq", !findPayer(idx, `Kimdir (${pretty(pB)})`));
check("T17 nomi bir mijoz, telefoni boshqasi — bog'lanmaydi", findPayer(await loadPartyIndex(), `${pretty(pD)} ${pretty(pC)}`) === null);
const logist = new Client(), buh = new Client(), kass = new Client();
await Promise.all([logist.login("test.logistika"), buh.login("test.buh"), kass.login("test.kassa")]);
const cntBefore = await db.customer.count();
const re = await logist.action("sales/realizatsiya/actions#createRealizationAction", [undefined, fd({ clientToken: crypto.randomUUID(), date: day.toISOString().slice(0, 10), payGroup: "CASH", customerName: `Yangiobod QA (${pretty(pD)})`, productName: `QA Beton ${T}`, unit: "m3", qty: "1", price: "100000" })], "/sales/realizatsiya");
check("T18 realizatsiya: nomdagi telefon egasiga yozildi, yangi karta ochilmadi", re.result?.ok === true && (await db.customer.count()) === cntBefore && (await db.realizationEntry.count({ where: { customerId: d1.id } })) === 1, re.result);

console.log("\n── «Savdo» kirimi va «Bog'lanmagan to'lovlar»");
const sav = (o: object) => createCashEntry({ type: "INCOME", date: day, cashAccountId: kassa.id, amount: 55_000, category: "Savdo", counterparty: `Kimdir ${T}`, ...o }, buhU.id);
let c = await sav({});
check("T19 mijozsiz rad", /mijozsiz saqlanmaydi/.test(c.error ?? ""), c);
c = await sav({ customerUnknown: true });
check("T20 «Mijozi aniqlanmagan» izohsiz rad", /izoh/i.test(c.error ?? ""), c);
c = await sav({ counterparty: `Kimdir (${pretty(pD)})` });
check("T21 Kimdan'dagi telefon bo'yicha o'zi bog'landi", !!c.id && (await db.cashTransaction.findUniqueOrThrow({ where: { id: c.id } })).customerId === d1.id, c);
const u = await sav({ customerUnknown: true, note: "kimligi so'ralmoqda" });
check("T22 izoh bilan saqlandi, ro'yxatda turibdi", !!u.id && (await unlinkedPayments()).some((z) => z.id === u.id), u);
const pl = await sav({ counterparty: `Yangiobod ${num()}`, customerUnknown: true, note: "hudud nomi, notanish raqam" });
check("T22b hudud nomi + notanish telefon: hech kim taklif qilinmaydi", !!pl.id && (await unlinkedPayments()).find((z) => z.id === pl.id)?.hint === null, pl);
const cur = await db.cashTransaction.findUniqueOrThrow({ where: { id: c.id! } });
const upd = await updateCashEntry(cur.id, { type: "INCOME", date: cur.date, cashAccountId: cur.cashAccountId, amount: 55_000, category: "Savdo", subCategory: null, counterparty: `Kimdir ${T}`, note: null, customerId: null, sig: cashEntrySig(cur) }, buhU.id);
check("T23 tahrirda mijozni olib tashlab bo'lmaydi", /mijozsiz saqlanmaydi/.test(upd.error ?? ""), upd);
const page = await buh.get("/payments/boglanmagan");
check("T24 oyna ochiladi, to'lov ko'rinadi", page.status === 200 && page.text.includes(`Kimdir ${T}`), page.status);
const lk = (cl: typeof buh, id: string, customerId: string) => cl.action("payments/actions#linkUnlinkedAction", [id, undefined, fd({ customerId })], "/payments/boglanmagan");
let a = await lk(kass, u.id!, d1.id);
check("T25 kassir bog'lay olmaydi (cashflow.edit)", !a.result?.ok && (await db.cashTransaction.findUniqueOrThrow({ where: { id: u.id! } })).customerId === null, a.result);
const b0 = await bal(d1.id);
a = await lk(buh, u.id!, d1.id);
const after = await db.cashTransaction.findUniqueOrThrow({ where: { id: u.id! } });
check("T26 buxgalter bog'ladi: qarz kamaydi, summa/sana/nom o'zgarmadi", a.result?.ok === true && after.customerId === d1.id && eq2(await bal(d1.id), b0 - 55_000) && eq2(Number(after.amount), 55_000) && after.counterparty === `Kimdir ${T}`, a.result);
check("T27 qayta bog'lash rad", !!(await linkUnlinkedPayment(u.id!, tgt.id, buhU.id)).error && (await db.cashTransaction.count({ where: { ...UNLINKED_WHERE, id: u.id! } })) === 0);

await db.$disconnect();
summary();
