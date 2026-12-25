/**
 * QA (C) — Skladlararo TTN (`lib/waybill-transfer.ts`) va sotuvda sklad tanlash.
 *  1) TTN «Skladga»: sotuv yozilmaydi, manbadan chiqadi, qabul skladiga kiradi, reys Hisob varag'iga kirimsiz tushadi;
 *  2) rad holatlari: yetmasa, beton, bir xil sklad, ro'yxatda yo'q nom, qabul skladida sotilib ketgani qaytarilmaydi;
 *  3) «Tahrirga qaytarish» va «Bekor qilish»: qoldiq qaytadi, haydovchi haqi yo'qolmaydi;
 *  4) sotuv TTN'i tanlangan skladdan chiqadi, tanlanmasa — faqat asosiydan;
 *  5) Hovli: sklad bo'yicha kirim/chiqim, barchasi birga — ko'chirish ko'rinmaydi.
 * Server kerak emas. Faqat lokal insof_test… bazasi (c-lib tekshiradi).
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_c npx tsx scripts/qa/c-ttn-sklad.ts
 */
import { check, section, done } from "./c-lib";
import { db } from "@/lib/db";
import { addProductStockLines } from "@/lib/product-stock";
import { ownerTurnover } from "@/lib/brigade-products";
import { deleteYardMove, yardMoves } from "@/lib/yard-moves";
import { postWaybill, saveWaybill, unpostWaybill, waybillSchema } from "@/lib/waybill";

async function main() {
  const tag = Date.now() % 1_000_000;
  const U = (await db.user.findFirst({ where: { role: "DIRECTOR" }, select: { id: true } })
    ?? await db.user.create({ data: { login: `qa.ts.${tag}`, passwordHash: "x", fullName: "QA Direktor", role: "DIRECTOR" } })).id;
  await db.warehouse.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
  const M = await db.warehouse.create({ data: { name: `QA asosiy ${tag}`, isDefault: true } });
  const G = await db.warehouse.create({ data: { name: `QA zavod ${tag}` } });
  const P = await db.product.create({ data: { code: `QATS${tag}`, name: `QA Plita TS ${tag}`, unit: "dona", price: 100_000 } });
  const beton = await db.product.create({ data: { code: `QATB${tag}`, name: `QA Beton TS ${tag}`, unit: "m3", price: 500_000 } });
  const A = await db.brigade.create({ data: { name: `QA TS-brigada ${tag}` } });
  const car = await db.vehicle.create({ data: { plate: `01T${String(tag).padStart(6, "0").slice(-3)}SK`, type: "MIXER" } });
  await addProductStockLines({ warehouseId: M.id, lines: [{ productId: P.id, qty: 4 }, { productId: P.id, qty: 10, brigadeId: A.id }] }, { userId: U, role: "DIRECTOR" });

  const bal = async (warehouseId: string, owner?: string | null) => Number((await db.stockMove.aggregate({ where: { warehouseId, productId: P.id, ...(owner === undefined ? {} : { ownerBrigadeId: owner }) }, _sum: { qty: true } }))._sum.qty ?? 0);
  const today = new Date(); const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const parse = (o: Record<string, unknown>) => waybillSchema.parse({
    no: "", date, orderId: "", customerName: "", refName: "", loadPlace: "", destination: "", vehicle: car.plate, driverId: "", driverName: "", payGroup: "BANK", seller: "", delivery: "", note: "", ...o,
    lines: JSON.stringify(o.lines ?? [{ productName: P.name, unit: "dona", qty: "6", price: "0", note: "" }]),
  });
  const save = (o: Record<string, unknown>, id: string | null = null) => saveWaybill(id, parse(o), U);
  const idOf = (r: unknown) => (r as { id?: string }).id ?? "";
  const line = (qty: number, name = P.name, unit = "dona") => [{ productName: name, unit, qty: String(qty), price: "150000", note: "" }];
  const sklad = { no: `QT${tag}`, customerName: "sklad", fromWarehouseId: M.id, toWarehouseId: G.id, delivery: "200000", lines: line(6) };

  section("1. Rad holatlari");
  let r: unknown = await save({ ...sklad, toWarehouseId: M.id });
  check("bir xil sklad — rad", "error" in (r as object), r);
  r = await save({ ...sklad, lines: line(2, beton.name, "m3") });
  check("beton skladga ko'chirilmaydi", /beton/.test((r as { error?: string }).error ?? ""), r);
  r = await save({ ...sklad, lines: line(1, `Yo'q nom ${tag}`) });
  check("ro'yxatda yo'q nom — rad", /ro'yxatida yo'q/.test((r as { error?: string }).error ?? ""), r);
  r = await save({ ...sklad, no: `QX${tag}`, lines: line(99) });
  const big = idOf(r);
  r = await postWaybill(big, U);
  check("yetmasa — rad, hech narsa yozilmaydi", /yetarli emas/.test((r as { error?: string }).error ?? "") && (await bal(M.id)) === 14 && (await bal(G.id)) === 0 && (await db.waybill.findUnique({ where: { id: big } }))?.status === "DRAFT", r);

  section("2. Skladga ko'chirish");
  const entries0 = await db.realizationEntry.count();
  r = await save(sklad);
  const id = idOf(r);
  let w = await db.waybill.findUnique({ where: { id }, include: { lines: true } });
  check("«Kimga» — sklad nomi, zayavka, narx va dostavka yo'q", !!w && w.customerName === G.name && !w.orderId && Number(w.delivery) === 0 && Number(w.lines[0]!.price) === 0, w ?? r);
  r = await postWaybill(id, U);
  check("manba 14 → 8, zavod 0 → 6", "ok" in (r as object) && (await bal(M.id)) === 8 && (await bal(G.id)) === 6, r);
  check("avval umumiy hovli (4), keyin brigada (2); zavodda — umumiy hovlida", (await bal(M.id, null)) === 0 && (await bal(M.id, A.id)) === 8 && (await bal(G.id, null)) === 6);
  check("realizatsiyaga hech narsa yozilmadi", (await db.realizationEntry.count()) === entries0);
  let le = await db.logisticsEntry.findUnique({ where: { waybillId: id } });
  check("reys Hisob varag'ida: mashina bor, kirim yo'q", le?.vehicleId === car.id && le.revenue === null && le.trips === 1 && /^Sklad: /.test(le.note), le);
  r = await postWaybill(id, U);
  check("ikkinchi marta bosilsa takror ko'chirilmaydi", (await bal(G.id)) === 6 && (await bal(M.id)) === 8 && (await db.logisticsEntry.count({ where: { waybillId: id } })) === 1, r);

  section("3. Hovli");
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate()), to = new Date(from.getTime() + 86_400_000);
  const cell = async (wh?: string) => { const row = (await ownerTurnover({ from, to }, wh)).rows.find((x) => x.productId === P.id); return row?.total ?? null; };
  const [all, m, g] = [await cell(), await cell(M.id), await cell(G.id)];
  const json = { all, m, g };
  check("zavod: kirim 6, chiqim 0, qoldiq 6", g?.in === 6 && g.out === 0 && g.close === 6, json);
  // Umumiy hovliga qo'lda qo'shilgan 4 dona — ishlab chiqarish emas (Hovli qoidasi): Kirim 10, tuzatish chiqimni 4 ga kamaytiradi
  check("asosiy: kirim 10, chiqim 6 − 4, qoldiq 8", m?.in === 10 && m.out === 2 && m.close === 8, json);
  check("barcha skladlar: ko'chirish ko'rinmaydi (kirim 10, chiqim −4, qoldiq 14)", all?.in === 10 && all.out === -4 && all.close === 14, json);
  const mv = await yardMoves({ productId: P.id, owner: "*", dir: "in", from, to, warehouseId: G.id });
  check("zavod kirimi oynasida TTN havolasi", JSON.stringify(mv).includes(`/logistika/ttn/${id}`), mv);
  const mvAll = await yardMoves({ productId: P.id, owner: "*", dir: "out", from, to });
  check("barcha skladlar chiqimida ko'chirish yo'q", !JSON.stringify(mvAll).includes(id), mvAll);
  const one = await db.stockMove.findFirst({ where: { refId: id }, select: { id: true } });
  r = await deleteYardMove(one!.id, { userId: U, role: "DIRECTOR" } as never).catch((e: Error) => ({ error: e.message }));
  check("Hovlidan bitta tomonini o'chirib bo'lmaydi", "error" in (r as object) && (await bal(G.id)) === 6, r);

  section("4. Sotuvda sklad tanlash");
  const cust = await db.customer.create({ data: { name: `QA mijoz TS ${tag}` } });
  const order = await db.order.create({ data: { orderNo: `QA-TS-${tag}`, customerId: cust.id, status: "CONFIRMED", deliveryDate: today, deliveryAddress: "QA", createdById: U, items: { create: [{ productId: P.id, qtyM3: 30, price: 150_000 }] } } });
  const sale = { no: `QS${tag}`, orderId: order.id, customerName: cust.name, fromWarehouseId: G.id, lines: line(5) };
  r = await save(sale);
  const sid = idOf(r);
  r = await postWaybill(sid, U);
  check("zavoddan sotildi: zavod 6 → 1, asosiy tegilmadi", "ok" in (r as object) && (await bal(G.id)) === 1 && (await bal(M.id)) === 8, r);
  r = await unpostWaybill(id, "", U, false);
  check("zavodda sotilib ketgan — ko'chirish qaytarilmaydi", "error" in (r as object) && (await bal(G.id)) === 1 && (await bal(M.id)) === 8, r);
  await unpostWaybill(sid, "", U, false);
  check("sotuv qaytarildi: zavodga qaytdi", (await bal(G.id)) === 6 && (await bal(M.id)) === 8);
  await save({ ...sale, fromWarehouseId: "", lines: line(9) }, sid);
  r = await postWaybill(sid, U);
  check("sklad tanlanmasa — asosiydan (yetmasa ham zavoddan olinmaydi)", "ok" in (r as object) && (await bal(M.id)) === -1 && (await bal(G.id)) === 6, { r, m: await bal(M.id), g: await bal(G.id) });
  await unpostWaybill(sid, "QA bekor", U, true);

  section("5. Tahrirga qaytarish va bekor qilish");
  await db.logisticsEntry.update({ where: { waybillId: id }, data: { km: 40, payAmount: 100_000 } });
  r = await unpostWaybill(id, "", U, false);
  le = await db.logisticsEntry.findUnique({ where: { waybillId: id } });
  check("qoldiq qaytdi (omborlari bilan), haq va km joyida", "ok" in (r as object) && (await bal(M.id, null)) === 4 && (await bal(M.id, A.id)) === 10 && (await bal(G.id)) === 0 && Number(le?.payAmount) === 100_000 && Number(le?.km) === 40, { r, le });
  await save({ ...sklad, lines: line(3) }, id);
  r = await postWaybill(id, U);
  le = await db.logisticsEntry.findUnique({ where: { waybillId: id } });
  check("3 dona bilan qayta yozildi: reys o'sha qator, haq joyida", "ok" in (r as object) && (await bal(G.id)) === 3 && (await bal(M.id)) === 11 && Number(le?.payAmount) === 100_000 && /3/.test(le?.cargo ?? ""), { r, le });
  const leId = le!.id;
  r = await unpostWaybill(id, "QA bekor", U, true);
  check("bekor: qoldiq qaytdi, reys qatori bekor", "ok" in (r as object) && (await bal(G.id)) === 0 && (await bal(M.id)) === 14 && !!(await db.logisticsEntry.findUnique({ where: { id: leId } }))?.cancelledAt, r);
  w = await db.waybill.findUnique({ where: { id }, include: { lines: true } });
  check("yuk xati holati — bekor", w?.status === "CANCELLED");

  section("6. Haqi tasdiqlangan reys");
  r = await save({ ...sklad, no: `QP${tag}` });
  const pid = idOf(r);
  await postWaybill(pid, U);
  const pe = await db.logisticsEntry.update({ where: { waybillId: pid }, data: { payAmount: 100_000, payApprovedAt: new Date() } });
  await unpostWaybill(pid, "QA bekor", U, true);
  const kept = await db.logisticsEntry.findUnique({ where: { id: pe.id } });
  check("tasdiqlangan haq bekor qilinmaydi, bog'lanish uziladi", !!kept && !kept.cancelledAt && kept.waybillId === null && Number(kept.payAmount) === 100_000, kept);

  done();
}

main().catch((e) => { console.error(e); process.exit(1); });
