import { z } from "zod";
import { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { PAY_KEYS, insertEntriesTx, prepareEntries, removeEntriesTx, type EntryInput } from "@/lib/realization-log";
import { notifyShortSales, saleWarnText } from "@/lib/realization-stock";
import { dayField } from "@/lib/logistics-admin";
import { entryNds, withoutNds } from "@/lib/nds";
import { customerNameKey } from "@/lib/customer-name";
import { isConcreteLoad, productNameKey } from "@/lib/product-name";
import { activeBrus } from "@/lib/brigades";
import { dateTime, fmtNum } from "@/lib/format";
import { dropWaybillLedgerTx, syncWaybillLedgerTx } from "@/lib/logistics-entry";
import { defaultWarehouse } from "@/lib/warehouse";
import { bareWaybillNo } from "@/lib/waybill-no";
import { WaybillTransferError, reverseTransferTx, transferLines, writeTransferTx } from "@/lib/waybill-transfer";

/**
 * Logistika → TTN (transport yuk xati), 2026-12-01. «Insof — Sotuv» Google jadvalining «Yuk xati» varag'i o'rnida:
 * sariq kataklar (kimga, ortish/tushirish joyi, mashina, haydovchi, yuk qatorlari) + o'ng tomonda chop etilmaydigan narxlar.
 *
 * Holatlar: DRAFT (qoralama, tahrirlanadi) → «Realizatsiyaga yozish» → POSTED. Yozilganda har yuk qatori — realizatsiyaning
 * qo'lda qatori (`RealizationEntry`, TTN raqami bilan): mijoz debitorkasi, dona mahsulot sklad chiqimi va Hisob varag'ida
 * bitta qator (mashina + haydovchi) shu yerdan o'zi tushadi (`lib/realization-log.ts` → `insertEntriesTx`).
 * Dostavka (`Waybill.delivery`, QQSsiz) birinchi realizatsiya qatoriga yoziladi → Hisob varag'i kirimi va logistika kassasi;
 * perechisleniyeda dostavkaga ham QQS 12%.
 * Reys (Trip) ochilmaydi — «yuklandi / yo'lga chiqdi» bosqichlari yo'q. Zayavka tanlansa faqat to'ldirish va bog'lash uchun,
 * zayavka holati o'zgarmaydi (zayavkaning o'zi realizatsiyaga ikkinchi marta tushmasin).
 * «Tahrirga qaytarish» va «Bekor qilish» realizatsiya qatorlarini o'chiradi (sklad, Hisob varag'i ham qaytadi).
 *
 * «Skladga» turi (`toWarehouseId`): yuk o'z skladimizga boradi — sotuv emas. Zayavka, narx va dostavka yo'q; yozilganda bir skladdan
 * chiqib ikkinchisiga kiradi (`lib/waybill-transfer.ts`), reys Hisob varag'iga kirimsiz tushadi.
 */

export const WAYBILL_STATUS: Record<string, { label: string; tone: "gray" | "green" | "red" }> = {
  DRAFT: { label: "Qoralama", tone: "gray" },
  POSTED: { label: "Realizatsiyada", tone: "green" },
  CANCELLED: { label: "Bekor qilingan", tone: "red" },
};

/** Holat yorlig'i: skladlararo yuk xati «Realizatsiyada» emas. */
export const waybillStatus = (w: { status: string; toWarehouseId: string | null }) =>
  (w.toWarehouseId && w.status === "POSTED" ? { label: "Skladga ko'chirildi", tone: "green" as const } : WAYBILL_STATUS[w.status]!);

export const MAX_LINES = 20;

const text = (max: number) => z.string().trim().max(max, `ko'pi bilan ${max} belgi`).optional().transform((v) => (v ? v.replace(/\s+/g, " ") : null));
const num = z.union([z.string(), z.number()]).transform((v) => {
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
});

export const lineSchema = z.object({
  productName: z.string().trim().max(200).transform((v) => v.replace(/\s+/g, " ")),
  unit: z.string().trim().max(10).optional().transform((v) => v || "dona"),
  qty: num,
  price: num.optional(),
  note: text(200),
});

export const waybillSchema = z.object({
  no: z.string().trim().min(1, "TTN raqamini yozing").max(40).transform(bareWaybillNo),
  date: dayField.refine((d) => d !== null, "Sanani kiriting"),
  orderId: z.string().trim().optional().transform((v) => v || null),
  customerName: z.string().trim().min(2, "«Kimga» ni yozing").max(200).transform((v) => v.replace(/\s+/g, " ")),
  refName: text(200),
  loadPlace: text(60),
  fromWarehouseId: z.string().trim().max(40).optional().transform((v) => v || null),
  toWarehouseId: z.string().trim().max(40).optional().transform((v) => v || null),
  destination: text(200),
  vehicle: text(40),
  driverId: z.string().trim().optional().transform((v) => v || null),
  driverName: text(120),
  payGroup: z.enum(PAY_KEYS, { message: "To'lov turini tanlang" }),
  seller: text(100),
  /** Dostavka (QQSsiz), so'm — bo'sh = 0 */
  delivery: z.union([z.string(), z.number()]).optional().transform((v, ctx) => {
    const t = String(v ?? "").replace(/\s/g, "").replace(",", ".");
    if (!t) return 0;
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000_000) { ctx.addIssue({ code: "custom", message: "Dostavka summasi noto'g'ri", path: ["delivery"] }); return z.NEVER; }
    return Math.round(n * 1000) / 1000;
  }),
  note: text(300),
  clientToken: z.string().trim().max(64).optional().transform((v) => v || null),
  lines: z.string().transform((s, ctx) => {
    let raw: unknown;
    try { raw = JSON.parse(s || "[]"); } catch { ctx.addIssue({ code: "custom", message: "Yuk qatorlari o'qilmadi" }); return z.NEVER; }
    const arr = z.array(lineSchema).safeParse(raw);
    if (!arr.success) { ctx.addIssue({ code: "custom", message: "Yuk qatorlari noto'g'ri" }); return z.NEVER; }
    const rows = arr.data.filter((l) => l.productName || (Number.isFinite(l.qty) && l.qty > 0));
    for (const [n, l] of rows.entries()) {
      if (!l.productName) { ctx.addIssue({ code: "custom", message: `${n + 1}-qator: yuk nomini yozing` }); return z.NEVER; }
      if (!Number.isFinite(l.qty) || l.qty <= 0) { ctx.addIssue({ code: "custom", message: `${n + 1}-qator: miqdorni kiriting` }); return z.NEVER; }
      if (l.price !== undefined && (!Number.isFinite(l.price) || l.price < 0)) { ctx.addIssue({ code: "custom", message: `${n + 1}-qator: narx noto'g'ri` }); return z.NEVER; }
    }
    if (!rows.length) { ctx.addIssue({ code: "custom", message: "Kamida bitta yuk qatorini to'ldiring" }); return z.NEVER; }
    if (rows.length > MAX_LINES) { ctx.addIssue({ code: "custom", message: `Ko'pi bilan ${MAX_LINES} qator` }); return z.NEVER; }
    return rows;
  }),
});
export type WaybillInput = z.infer<typeof waybillSchema>;

type Result = { ok: true; id: string; warn?: string } | { error: string };

const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** «751», «№751», «ТТН-751» — bitta raqam. */
const noKey = (v: string | null | undefined) => (v ?? "").replace(/^.*-0*(?=\d)/, "").toLowerCase().replace(/[^0-9a-zа-яё]/g, "").replace(/^0+(?=\d)/, "");

/**
 * Keyingi TTN raqami: oxirgi yozilgan faol yuk xatining raqamidan keyingisi (1021 yozilgan bo'lsa — 1022). Qog'oz blankalar
 * ketma-ket ketadi, shuning uchun «eng katta» emas, «oxirgi» olinadi (eski xato raqam ketma-ketlikni buzmasin). Band bo'lsa — keyingisi.
 * Raqamni foydalanuvchi formada o'zgartira oladi.
 */
export async function nextWaybillNo(): Promise<string> {
  const rows = await db.waybill.findMany({ where: { status: { not: "CANCELLED" } }, select: { no: true }, orderBy: { createdAt: "desc" }, take: 500 });
  const last = rows.map((r) => Number(r.no.replace(/\D/g, "")) || 0).find((n) => n > 0) ?? 0;
  const taken = new Set(rows.map((r) => noKey(r.no)));
  let n = last + 1;
  while (taken.has(String(n))) n++;
  return String(n);
}

/** Shu raqamli boshqa faol yuk xati yoki reys bormi. */
async function noTaken(tx: Prisma.TransactionClient, no: string, exceptId: string | null): Promise<string | null> {
  const k = noKey(no);
  if (!k) return null;
  const same = await tx.waybill.findMany({ where: { status: { not: "CANCELLED" }, ...(exceptId ? { id: { not: exceptId } } : {}), no: { contains: k, mode: "insensitive" } }, select: { no: true } });
  if (same.some((w) => noKey(w.no) === k)) return `TTN №${no} allaqachon yozilgan`;
  const trips = await tx.trip.findMany({ where: { status: { not: "CANCELLED" }, ttn: { contains: k, mode: "insensitive" } }, select: { ttn: true, createdAt: true, vehicle: { select: { plate: true } } } });
  const t = trips.find((x) => noKey(x.ttn) === k);
  return t ? `TTN №${no} reysda bor (${dateTime(t.createdAt)} · ${t.vehicle.plate})` : null;
}

const headerData = (d: WaybillInput) => ({
  no: d.no, date: d.date!, orderId: d.orderId, customerName: d.customerName, refName: d.refName, loadPlace: d.loadPlace,
  fromWarehouseId: d.fromWarehouseId, toWarehouseId: d.toWarehouseId, destination: d.destination, vehicle: d.vehicle, driverId: d.driverId, driverName: d.driverName, payGroup: d.payGroup, seller: d.seller, delivery: d.delivery, note: d.note,
});
const lineData = (d: WaybillInput) => d.lines.map((l, i) => ({ pos: i + 1, productName: l.productName, unit: l.unit, qty: r3(l.qty), price: r3(l.price ?? 0), note: l.note }));

async function checkLoadPlace(place: string | null, lines: { productName: string; groupName?: string | null }[]) {
  if (!lines.some((l) => isConcreteLoad(l.productName, l.groupName))) return null;
  const brus = await activeBrus();
  if (!brus.length) return "«Komanda va brigadalar»da faol BRU yo‘q";
  return brus.some((b) => b.name === place) ? null : "Beton uchun «Ortish joyi»dan faol BRUni tanlang";
}

/** Yangi yuk xati yoki qoralamani saqlash. Yozilgan (POSTED) yuk xati avval «Tahrirga qaytarish» bilan ochiladi. */
export async function saveWaybill(id: string | null, input: WaybillInput, userId: string): Promise<Result> {
  let d = input;
  if (d.date!.getTime() > Date.now() + 86_400_000) return { error: "Sana kelajakda bo'lmasin" };
  // Yangi yuk xati faqat zayavka asosida (2026-12-14): qoldiq va realizatsiya zayavkaga bog'lansin. Eski zayavkasiz qoralamalar tahrirlanaveradi
  if (!id && !d.orderId && !d.toWarehouseId) return { error: "Zayavkani tanlang" };
  if (d.fromWarehouseId || d.toWarehouseId) {
    const ids = [d.fromWarehouseId, d.toWarehouseId].filter((x): x is string => !!x);
    const whs = await db.warehouse.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true } });
    if (whs.length !== new Set(ids).size) return { error: "Sklad topilmadi yoki yopilgan" };
    if (d.toWarehouseId) {
      const from = d.fromWarehouseId ?? (await defaultWarehouse())?.id ?? null;
      if (from === d.toWarehouseId) return { error: "Yuk chiqadigan va boradigan sklad bir xil — boshqasini tanlang" };
      // Sotuv emas: zayavka, narx va dostavka yozilmaydi — «Kimga» da skladning nomi turadi
      const name = whs.find((w) => w.id === d.toWarehouseId)!.name;
      d = { ...d, fromWarehouseId: from, orderId: null, customerName: name, refName: null, delivery: 0, lines: d.lines.map((l) => ({ ...l, price: 0 })) };
      try { await transferLines(d.lines); } catch (e) { if (e instanceof WaybillTransferError) return { error: e.message }; throw e; }
    }
  }
  if (d.orderId && !(await db.order.findFirst({ where: { id: d.orderId, kind: "SALE" }, select: { id: true } }))) return { error: "Zayavka topilmadi" };
  if (!id && d.clientToken) {
    const dup = await db.waybill.findUnique({ where: { clientToken: d.clientToken }, select: { id: true } });
    if (dup) return { ok: true, id: dup.id };
  }
  const loadError = d.toWarehouseId ? null : await checkLoadPlace(d.loadPlace, d.lines);
  if (loadError) return { error: loadError };
  try {
    return await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"waybill-no"}))`;
      const busy = await noTaken(tx, d.no, id);
      if (busy) return { error: busy };
      if (!id) {
        const w = await tx.waybill.create({ data: { ...headerData(d), clientToken: d.clientToken, createdById: userId, lines: { create: lineData(d) } }, include: { lines: true } });
        await audit(tx, userId, "CREATE", "Waybill", w.id, undefined, w);
        return { ok: true, id: w.id } as const;
      }
      const before = await tx.waybill.findUnique({ where: { id }, include: { lines: true } });
      if (!before) return { error: "Yuk xati topilmadi" };
      if (before.status !== "DRAFT") return { error: "Realizatsiyaga yozilgan yuk xati — avval «Tahrirga qaytarish»" };
      const u = await tx.waybill.updateMany({ where: { id, status: "DRAFT", updatedAt: before.updatedAt }, data: headerData(d) });
      if (u.count !== 1) return { error: "Yuk xati shu payt o'zgardi — sahifani yangilang" };
      // Skladga yozilgan yuk xati sotuvga aylandi — eski reys qatori yopiladi, yangisi realizatsiyadan ochiladi
      if (before.toWarehouseId && !d.toWarehouseId) await dropWaybillLedgerTx(tx, id, `TTN №${before.no} sotuvga o'zgartirildi`, userId);
      await tx.waybillLine.deleteMany({ where: { waybillId: id } });
      await tx.waybillLine.createMany({ data: lineData(d).map((l) => ({ ...l, waybillId: id })) });
      const after = await tx.waybill.findUnique({ where: { id }, include: { lines: true } });
      await audit(tx, userId, "UPDATE", "Waybill", id, before, after);
      return { ok: true, id } as const;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && d.clientToken) {
      const dup = await db.waybill.findUnique({ where: { clientToken: d.clientToken }, select: { id: true } });
      if (dup) return { ok: true, id: dup.id };
    }
    throw e;
  }
}

/**
 * «Realizatsiyaga yozish»: har yuk qatori — realizatsiya qatori (TTN raqami, mashina, ortish/tushirish joyi bilan), birinchi
 * qatordan Hisob varag'iga bitta qator (haydovchi shu yerdan). Holat shartli (DRAFT → POSTED) — ikki marta bosilsa ikki marta yozilmaydi.
 */
export async function postWaybill(id: string, userId: string): Promise<Result> {
  const w = await db.waybill.findUnique({ where: { id }, include: { lines: { orderBy: { pos: "asc" } } } });
  if (!w) return { error: "Yuk xati topilmadi" };
  if (w.status === "POSTED") return { ok: true, id };
  if (w.status !== "DRAFT") return { error: "Bekor qilingan yuk xati" };
  if (!w.lines.length) return { error: "Yuk qatorlari yo'q" };
  if (w.toWarehouseId) return postTransfer(w, userId);
  // Dostavka butun yuk xatiga bitta — birinchi qatorga yoziladi (Hisob varag'ida TTN bo'yicha yig'iladi, ikki marta sanalmaydi)
  const inputs: EntryInput[] = w.lines.map((l, n) => ({
    date: w.date, payGroup: w.payGroup as EntryInput["payGroup"], seller: w.seller, customerName: w.customerName, productName: l.productName,
    groupName: null, unit: l.unit, ttn: w.no, vehicle: w.vehicle, qty: Number(l.qty), price: Number(l.price), delivery: n === 0 ? Number(w.delivery) : 0,
    loadPlace: w.loadPlace, destination: w.destination, note: [l.note, w.note].filter(Boolean).join(" · ") || null, refName: w.refName, clientToken: null,
    warehouseId: w.fromWarehouseId,
  }));
  const prep = await prepareEntries(inputs);
  if ("error" in prep) return { error: prep.error };
  const loadError = await checkLoadPlace(w.loadPlace, prep.rows);
  if (loadError) return { error: loadError };
  const r = await db.$transaction(async (tx) => {
    const u = await tx.waybill.updateMany({ where: { id, status: "DRAFT", updatedAt: w.updatedAt }, data: { status: "POSTED", postedAt: new Date(), postedById: userId } });
    if (u.count !== 1) return null;
    const { ids, syncs } = await insertEntriesTx(tx, prep.rows, w.lines.map((l) => `wb:${l.id}`), userId);
    for (const [n, l] of w.lines.entries()) await tx.waybillLine.update({ where: { id: l.id }, data: { realizationEntryId: ids[n] } });
    // Hisob varag'idagi qator: haydovchi va butun yuk (bir mashina — bir reys)
    const cargo = w.lines.map((l) => `${l.productName} · ${fmtNum(Number(l.qty), 3)} ${l.unit === "m3" ? "m³" : l.unit}`).join("; ").slice(0, 120);
    await tx.logisticsEntry.updateMany({ where: { realizationEntryId: ids[0], cancelledAt: null }, data: { cargo, ...(w.driverId ? { driverId: w.driverId } : {}) } });
    await audit(tx, userId, "STATUS_CHANGE", "Waybill", id, { status: "DRAFT" }, { status: "POSTED", realizationEntryIds: ids });
    return syncs;
  });
  if (!r) return { error: "Yuk xati shu payt o'zgardi — sahifani yangilang" };
  notifyShortSales(r, userId);
  return { ok: true, id, warn: saleWarnText(r) };
}

/** «Skladga ko'chirish»: bir skladdan chiqim, ikkinchisiga kirim va Hisob varag'iga reys. Holat shartli — ikki marta yozilmaydi. */
async function postTransfer(w: Prisma.WaybillGetPayload<{ include: { lines: true } }>, userId: string): Promise<Result> {
  const whs = await db.warehouse.findMany({ where: { id: { in: [w.fromWarehouseId, w.toWarehouseId].filter((x): x is string => !!x) }, isActive: true }, select: { id: true, name: true } });
  const from = whs.find((x) => x.id === w.fromWarehouseId), to = whs.find((x) => x.id === w.toWarehouseId);
  if (!from || !to || from.id === to.id) return { error: "Yuk chiqadigan yoki boradigan sklad topilmadi" };
  try {
    const lines = await transferLines(w.lines.map((l) => ({ productName: l.productName, qty: Number(l.qty) })));
    const ok = await db.$transaction(async (tx) => {
      const u = await tx.waybill.updateMany({ where: { id: w.id, status: "DRAFT", updatedAt: w.updatedAt }, data: { status: "POSTED", postedAt: new Date(), postedById: userId } });
      if (u.count !== 1) return false;
      await writeTransferTx(tx, { id: w.id, no: w.no, date: w.date, from, to }, lines, userId);
      const cargo = lines.map((l) => `${l.name} · ${fmtNum(l.qty, 3)} ${l.unit}`).join("; ");
      await syncWaybillLedgerTx(tx, { id: w.id, no: w.no, date: w.date, vehicle: w.vehicle, driverId: w.driverId, loadPlace: w.loadPlace, destination: w.destination, cargo, from: from.name, to: to.name }, userId);
      await audit(tx, userId, "STATUS_CHANGE", "Waybill", w.id, { status: "DRAFT" }, { status: "POSTED", transfer: { from: from.id, to: to.id } });
      return true;
    });
    return ok ? { ok: true, id: w.id } : { error: "Yuk xati shu payt o'zgardi — sahifani yangilang" };
  } catch (e) {
    if (e instanceof WaybillTransferError) return { error: e.message };
    throw e;
  }
}

/** Yozilgan yuk xatini qaytarish: realizatsiya qatorlari o'chadi; `cancel` — bekor, aks holda qoralamaga (tahrir uchun). */
export async function unpostWaybill(id: string, reason: string, userId: string, cancel: boolean): Promise<Result> {
  const why = reason.trim().slice(0, 300);
  if (cancel && why.length < 3) return { error: "Bekor qilish sababini yozing" };
  const w = await db.waybill.findUnique({ where: { id }, include: { lines: true } });
  if (!w) return { error: "Yuk xati topilmadi" };
  if (w.status === "CANCELLED") return { error: "Allaqachon bekor qilingan" };
  if (!cancel && w.status === "DRAFT") return { ok: true, id };
  const undo = async (tx: Prisma.TransactionClient) => {
    const now = new Date();
    const data = cancel
      ? { status: "CANCELLED" as const, cancelledAt: now, cancelledById: userId, cancelReason: why }
      : { status: "DRAFT" as const, postedAt: null, postedById: null };
    const u = await tx.waybill.updateMany({ where: { id, status: w.status, updatedAt: w.updatedAt }, data });
    if (u.count !== 1) return false;
    if (w.toWarehouseId) {
      if (w.status === "POSTED") await reverseTransferTx(tx, w, userId);
      // Tahrirga qaytarilganda reys qatori qoladi (km va haq yo'qolmasin) — qayta yozilganda yangilanadi
      if (cancel) await dropWaybillLedgerTx(tx, id, `TTN №${w.no} bekor: ${why}`, userId);
    }
    const ids = w.lines.map((l) => l.realizationEntryId).filter((x): x is string => !!x);
    await removeEntriesTx(tx, ids, cancel ? `TTN №${w.no} bekor: ${why}` : `TTN №${w.no} tahrirga qaytarildi`, userId);
    await tx.waybillLine.updateMany({ where: { waybillId: id }, data: { realizationEntryId: null } });
    await audit(tx, userId, "STATUS_CHANGE", "Waybill", id, { status: w.status }, { status: data.status, reason: why || undefined, removedEntries: ids });
    return true;
  };
  let ok: boolean;
  try { ok = await db.$transaction(undo); } catch (e) { if (e instanceof WaybillTransferError) return { error: e.message }; throw e; }
  return ok ? { ok: true, id } : { error: "Yuk xati shu payt o'zgardi — sahifani yangilang" };
}

/** Yuk xati summalari (o'ng panel va ro'yxat): QQS realizatsiya qoidasi bilan — faqat perechisleniyeda 12%. */
export function waybillTotals(payGroup: string, lines: { qty: number; price: number }[], delivery = 0) {
  const rows = lines.map((l) => {
    const sum = r3(l.qty * l.price);
    const vat = entryNds(payGroup, l.qty, l.price, 0).goods;
    return { sum, vat, total: r3(sum + vat) };
  });
  const t = rows.reduce((a, r) => ({ sum: a.sum + r.sum, vat: a.vat + r.vat, total: a.total + r.total }), { sum: 0, vat: 0, total: 0 });
  const dVat = entryNds(payGroup, 0, 0, delivery).delivery;
  return { rows, sum: r3(t.sum + delivery), vat: r3(t.vat + dVat), total: r3(t.total + delivery + dVat) };
}

/**
 * TTN formasi uchun: shu xaridorning har mahsulotga oxirgi narxi (QQS'siz) — avval realizatsiya qatorlaridan (TTN, qo'lda,
 * Excel), keyin zayavkalardan. Kalit — mahsulot nom kaliti (`productNameKey`), formada yozilgan nom bilan solishtiriladi.
 */
export async function lastPricesFor(customerName: string): Promise<Record<string, { price: number; date: string }>> {
  const key = customerNameKey(customerName);
  if (!key) return {};
  const customers = await db.customer.findMany({ where: { isInternal: false }, select: { id: true, name: true, aliases: true } });
  const ids = customers.filter((c) => customerNameKey(c.name) === key || c.aliases.some((a) => customerNameKey(a) === key)).map((c) => c.id);
  const out: Record<string, { price: number; date: string }> = {};
  const put = (name: string, price: number, date: Date) => {
    const k = productNameKey(name);
    if (k && price > 0 && (!out[k] || out[k]!.date < date.toISOString())) out[k] = { price, date: date.toISOString() };
  };
  const [entries, orders] = await Promise.all([
    db.realizationEntry.findMany({
      where: { cancelledAt: null, OR: [...(ids.length ? [{ customerId: { in: ids } }] : []), { customerName: { equals: customerName.trim(), mode: "insensitive" } }] },
      orderBy: { date: "desc" }, take: 200, select: { productName: true, price: true, date: true },
    }),
    ids.length ? db.order.findMany({
      where: { customerId: { in: ids }, kind: "SALE", status: { not: "CANCELLED" } }, orderBy: { deliveryDate: "desc" }, take: 40,
      select: { deliveryDate: true, items: { select: { price: true, nds: true, product: { select: { name: true } } } } },
    }) : [],
  ]);
  for (const e of entries) put(e.productName, Number(e.price), e.date);
  for (const o of orders) for (const i of o.items) put(i.product.name, i.nds ? withoutNds(Number(i.price)) : Number(i.price), o.deliveryDate);
  return out;
}

/**
 * Zayavkaga bog'langan TTN'lar (yuk xatlari) bo'yicha Realizatsiyada yozilgan dostavka (QQS'siz). Zayavkada dostavka yozilmagan,
 * lekin Realizatsiya oynasida kiritilgan bo'lsa — zayavka oynasida ko'rsatish uchun (zayavkaning o'ziga yozilmaydi: sotuv va
 * debitorka Realizatsiya reestridan, ikki marta sanalmasin).
 */
export async function orderRealizationDelivery(orderId: string): Promise<{ total: number; ttns: string[] }> {
  const ws = await db.waybill.findMany({ where: { orderId, status: "POSTED" }, select: { lines: { select: { realizationEntryId: true } } } });
  const ids = ws.flatMap((w) => w.lines.flatMap((l) => (l.realizationEntryId ? [l.realizationEntryId] : [])));
  if (!ids.length) return { total: 0, ttns: [] };
  const rows = await db.realizationEntry.findMany({ where: { id: { in: ids }, cancelledAt: null, delivery: { gt: 0 } }, select: { delivery: true, ttn: true } });
  const total = Math.round(rows.reduce((s, r) => s + Number(r.delivery), 0) * 100) / 100;
  const ttns = [...new Set(rows.map((r) => r.ttn?.trim()).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { total, ttns };
}

/**
 * Zayavka qatorlarining TTN'lardan keyingi qoldig'i: qator miqdori − shu zayavkaga bog'langan (bekor qilinmagan) yuk xatlaridagi
 * shu mahsulot miqdori. Bir mahsulot bir necha qatorda bo'lsa — yozilgani qatorlarga tartib bo'yicha taqsimlanadi.
 * `excludeWaybillId` — tahrirdagi yuk xatining o'z qatorlari hisobga olinmasin; `postedOnly` — qoralamalarsiz. Natija: orderId → qator indeksi bo'yicha qoldiq.
 */
export async function ttnOrderRest(
  orders: { id: string; items: { productName: string; qty: number }[] }[], opts?: { excludeWaybillId?: string | null; postedOnly?: boolean },
): Promise<Map<string, number[]>> {
  const ids = orders.map((o) => o.id);
  const lines = ids.length ? await db.waybillLine.findMany({
    where: { waybill: { orderId: { in: ids }, status: opts?.postedOnly ? "POSTED" : { not: "CANCELLED" }, ...(opts?.excludeWaybillId ? { id: { not: opts.excludeWaybillId } } : {}) } },
    select: { productName: true, qty: true, waybill: { select: { orderId: true } } },
  }) : [];
  const used = new Map<string, number>();
  for (const l of lines) {
    const k = `${l.waybill.orderId}|${productNameKey(l.productName)}`;
    used.set(k, (used.get(k) ?? 0) + Number(l.qty));
  }
  const out = new Map<string, number[]>();
  for (const o of orders) {
    out.set(o.id, o.items.map((i) => {
      const k = `${o.id}|${productNameKey(i.productName)}`;
      const pool = used.get(k) ?? 0;
      const take = Math.min(pool, i.qty);
      used.set(k, pool - take);
      return Math.round((i.qty - take) * 1000) / 1000;
    }));
  }
  return out;
}

/** TTN formasidagi «Zayavka» ro'yxatidan zayavkalarni olib tashlash (holat o'zgarmaydi, faqat `ttnDoneAt`). */
export async function markOrdersTtnDone(ids: string[], userId: string): Promise<{ count: number }> {
  const list = [...new Set(ids.map((x) => String(x).trim()).filter(Boolean))].slice(0, 500);
  if (!list.length) return { count: 0 };
  return db.$transaction(async (tx) => {
    const open = await tx.order.findMany({ where: { id: { in: list }, ttnDoneAt: null }, select: { id: true } });
    const now = new Date();
    const r = await tx.order.updateMany({ where: { id: { in: open.map((o) => o.id) }, ttnDoneAt: null }, data: { ttnDoneAt: now } });
    for (const o of open) await audit(tx, userId, "UPDATE", "Order", o.id, { ttnDoneAt: null }, { ttnDoneAt: now, by: "ttn" });
    return { count: r.count };
  });
}
