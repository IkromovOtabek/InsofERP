import { db } from "@/lib/db";
import type { Prisma, TripIssueKind } from "@/generated/prisma";
import { audit } from "@/lib/audit";
import { nextNo } from "@/lib/numbering";
import { haversineMeters } from "@/lib/geo";
import { notifyAfter, notifyEmployees, notifyRoles, notifyUsers } from "@/lib/notify";
import { randomBytes } from "node:crypto";
import { dateTime } from "@/lib/format";
import { soleUnit, unitLabel } from "@/lib/unit";
import { ISSUE_KIND, logisticsSettings, VEHICLE_ISSUE_KINDS } from "@/lib/logistics";
import { lockStock, STOCK_EPS } from "@/lib/stock-lock";
import { driverPositionNames } from "@/lib/positions";
import { defaultWarehouse, pickProductWarehouse } from "@/lib/warehouse";
import { brigadeNames, ownerLabel, takeFromOwners, type Owner } from "@/lib/brigade-products";
import { autoBatchForTrip } from "@/lib/production-batch";
import { prepayShortError } from "@/lib/payments";
import { decodePolyline, summarizeTrack } from "@/lib/trip-track";
import { saveEcoTrackSummarySafe, saveTripSummarySafe, tripStats } from "@/lib/trip-summary";
import { snapshotTripPay } from "@/lib/driver-trip-pay";
import { ecoEnabled, normalizePhone } from "@/lib/eco/client";
import { ecoLabel } from "@/lib/eco/labels";
import { cancelBatchTx, isStornoError, reverseMoves } from "@/lib/storno";
import { releaseRealizationForTrip, resyncRealizationByTtn } from "@/lib/realization-stock";
import { syncOrderDelivery } from "@/lib/logistics-finance";

/**
 * Reys (nakladnoy) holat o'tishlari — yagona joy. Server action'lar (logist tugma bosganda) ham,
 * Insof ECO webhook'i (haydovchi ilovada bosganda) ham shu funksiyalarni chaqiradi.
 * Sessiya/ruxsat tekshiruvi va revalidate — chaqiruvchida.
 */
export type TripResult = { changed: boolean; error?: string; orderId: string };

/** Bosqichlarning o'zbekcha nomi — veb ham, ilova ham shu ro'yxatdan oladi. */
export const TRIP_STEP: Record<string, string> = {
  PLANNED: "Rejalashtirildi", LOADED: "Yuklandi", ON_ROAD: "Yo'lga chiqdi", DELIVERED: "Yetkazildi", CANCELLED: "Bekor qilindi",
};
export type TripStep = { id: string; status: string; label: string; by: string; at: Date };

/**
 * Reys bosqichlari tarixi: qaysi holat, qachon va KIM tomonidan belgilangani.
 *
 * Manba — audit jurnali: holat o'zgarishi allaqachon shu yerga yoziladi (yuqoridagi
 * `audit(...)` chaqiruvlari), ya'ni haydovchi ilovadan bosgani ham, logist vebdan
 * bosgani ham, ECO webhook'i keltirgani ham bir xil joyda. Alohida ustun qo'shish
 * o'sha ma'lumotni ikkinchi marta saqlash bo'lardi.
 */
export async function tripSteps(id: string): Promise<TripStep[]> {
  const log = await db.auditLog.findMany({
    where: { entity: "Trip", entityId: id, action: { in: ["CREATE", "STATUS_CHANGE"] } },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { fullName: true } } },
  });
  return log.map((l) => {
    // CREATE — reys ochilgan payt: holat o'shanda PLANNED bo'ladi
    const status = l.action === "CREATE" ? "PLANNED" : String((l.after as { status?: string } | null)?.status ?? "");
    return { id: l.id, status, label: TRIP_STEP[status] ?? status, by: l.user.fullName, at: l.createdAt };
  });
}

/**
 * Holat o'tishi bir vaqtda ikki joydan kelishi mumkin (haydovchi ilovasi, logist tugmasi,
 * ECO webhook'i, qayta yuborilgan so'rov). Shuning uchun o'tish tranzaksiya ichida shartli
 * `updateMany` bilan qilinadi: holat allaqachon o'zgargan bo'lsa (count = 0) — hech narsa
 * yozilmaydi, sklad harakati ikki marta tushmaydi.
 */
class AlreadyChanged extends Error {}
async function once<T>(fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); } catch (e) { if (e instanceof AlreadyChanged) return null; throw e; }
}
function claimed(r: { count: number }) { if (r.count !== 1) throw new AlreadyChanged(); }

const tripWithOrder = (id: string) => db.trip.findUniqueOrThrow({
  where: { id },
  include: { vehicle: { select: { type: true } }, order: { include: { customer: { select: { name: true } }, items: { include: { product: { select: { unit: true, name: true } } } }, trips: true } } },
});

// ───────────────────────── Reysning mahsulot qatori ─────────────────────────

/**
 * Reys zayavkaning qaysi mahsulot qatorini tashiydi.
 *
 * Reysda `productId` bo'lsa — shu mahsulot qatorlari (bir turdagi bir nechta mahsulotli zayavkada dispetcher
 * «Yangi reys»da tanlaydi). Bo'lmasa (eski reyslar, mobil forma) qator texnika turidan aniqlanadi: beton (m³) faqat
 * mikserda, dona mahsulot (plita, blok) faqat mikser bo'lmagan texnikada ketadi. Ilgari doim
 * `items[0]` olinardi — aralash zayavkada blok tashigan yuk mashina skladdan BETON chiqarib yuborardi.
 * Mahsulot tanlanmagan va bir guruhda bir nechta mahsulot bo'lsa qatorni aniqlab bo'lmaydi — reys ochilmaydi.
 */
export type TripLine = { productId: string; unit: string; name: string | null; qty: number };
type LineItem = { productId: string; qtyM3: unknown; product: { unit: string; name?: string | null } };

export function tripLine(items: LineItem[], vehicleType: string, productId?: string | null): TripLine | { error: string } {
  if (items.length === 0) return { error: "Zayavkada mahsulot yo'q" };
  const ids = new Set(items.map((i) => i.productId));
  const pick = (list: LineItem[]): TripLine | { error: string } => {
    const pids = new Set(list.map((i) => i.productId));
    if (pids.size !== 1) return { error: "Zayavkada bir xil turdagi bir nechta mahsulot bor — reys qaysi mahsulotni olishini tanlang" };
    const first = list[0]!;
    return { productId: first.productId, unit: first.product.unit, name: first.product.name ?? null, qty: list.reduce((s, i) => s + Number(i.qtyM3), 0) };
  };
  if (ids.size === 1) return pick(items);
  // Tanlangan mahsulot texnikaga mos bo'lsa (beton — mikser, dona — boshqa texnika); tahrirda texnika turi
  // almashtirilsa eski mahsulot tashlanadi va qator yangi texnika turidan aniqlanadi
  const own = productId ? items.filter((i) => i.productId === productId) : [];
  if (own.length && (own[0]!.product.unit === "m3") === (vehicleType === "MIXER")) return pick(own);
  const concrete = items.filter((i) => i.product.unit === "m3");
  const piece = items.filter((i) => i.product.unit !== "m3");
  if (vehicleType === "MIXER") return concrete.length ? pick(concrete) : { error: "Zayavkada beton yo'q — mikser dona mahsulot tashimaydi" };
  return piece.length ? pick(piece) : { error: "Beton faqat mikserda tashiladi" };
}

/** Qoldiq yetmaganda tranzaksiyani to'xtatish uchun (xabar foydalanuvchiga boradi). */
class StockShort extends Error {}

const fq = (n: number) => String(Math.round(n * 1000) / 1000);

/** Yuklashda yozilgan avtomatik zames izohi — yuklash bekor qilinganda zames shu bo'yicha topiladi (`revertTripLoad`). */
const autoBatchNote = (deliveryNoteNo: string) => `Avtomatik: reys ${deliveryNoteNo} yuklandi`;

/**
 * Beton (m³) ishlab chiqarishdan o'tmaydi — RBU uni mikserga yuklash paytida quyadi. Shuning uchun hech bir skladda
 * yetarli tayyor beton bo'lmasa, asosiy skladda yetmagan hajmga zames avtomatik yoziladi (retsept bo'yicha xomashyo
 * sarfi + tayyor beton kirimi) va jo'natish o'sha skladdan bo'ladi. Retsept yoki xomashyo yetmasa — yuklanmaydi.
 */
async function pourConcrete(tx: Prisma.TransactionClient, t: { id: string; orderId: string; deliveryNoteNo: string }, line: TripLine, qty: number, userId: string) {
  const main = await defaultWarehouse(tx);
  if (!main) throw new StockShort("Faol sklad yo'q — sklad ochilmagan");
  const have = await tx.stockMove.aggregate({ where: { productId: line.productId, warehouseId: main.id }, _sum: { qty: true } });
  const need = Math.round((qty - Math.max(0, Number(have._sum.qty ?? 0))) * 1000) / 1000;
  const b = await autoBatchForTrip(tx, { orderId: t.orderId, productId: line.productId, warehouseId: main.id, qtyM3: need, note: autoBatchNote(t.deliveryNoteNo) }, userId);
  if ("error" in b) throw new StockShort(`${line.name ?? "Beton"} ${fq(need)} m³ ga zames avtomatik yozilmadi: ${b.error}`);
  return { ...main, balance: qty };
}

/**
 * PLANNED → LOADED: tayyor mahsulot skladdan chiqadi (SHIPMENT) — qoldiq sklad qulfi ostida tekshiriladi.
 * Qoldiq va chiqim BITTA skladda: avval asosiy sklad, unda yetmasa — qoldig'i yetadigan boshqa faol sklad
 * (`pickProductWarehouse`). Ilgari qoldiq barcha skladlar bo'yicha tekshirilib, chiqim tasodifiy skladdan yozilardi.
 * Beton yetmasa — yuklash paytida zames yoziladi (`pourConcrete`).
 * Naqd to'lovli zayavkaning bosh to'lovi kelmagan bo'lsa — yuklanmaydi.
 */
export async function tripLoaded(id: string, userId: string, note?: string): Promise<TripResult> {
  const t = await tripWithOrder(id);
  if (t.status !== "PLANNED") return { changed: false, orderId: t.orderId, error: t.status === "CANCELLED" ? "Reys bekor qilingan" : undefined };
  const line = tripLine(t.order.items, t.vehicle.type, t.productId);
  if ("error" in line) return { changed: false, orderId: t.orderId, error: line.error };
  const qty = Number(t.qtyM3);
  try {
    const ok = await once(() => db.$transaction(async (tx) => {
      // Ikki reys bir vaqtda yuklansa ikkalasi eski qoldiqni ko'rib o'tib ketmasin — sklad qulfi
      await lockStock(tx);
      // Reys «pulsiz chiqarish» ruxsati bilan ochilgan bo'lsa (`unpaidReason`) — yuklashda to'lov qayta so'ralmaydi
      const unpaid = t.unpaidReason ? null : await prepayShortError(tx, t.orderId);
      if (unpaid) throw new StockShort(unpaid);
      // Miqdor va texnika ham shart: reys tranzaksiyadan tashqarida o'qilgan — shu orada tahrirlangan bo'lsa (`updatePlannedTrip`),
      // skladdan eski miqdor / eski turdagi mahsulot chiqib ketmasin
      const c = await tx.trip.updateMany({ where: { id, status: "PLANNED", qtyM3: t.qtyM3, vehicleId: t.vehicleId, productId: t.productId }, data: { status: "LOADED", loadedAt: new Date() } });
      if (c.count !== 1) {
        const now = await tx.trip.findUnique({ where: { id }, select: { status: true } });
        if (now?.status === "PLANNED") throw new StockShort("Reys shu payt tahrirlandi (miqdor yoki texnika o'zgardi) — sahifani yangilab, qayta yuklang");
        claimed(c);
      }
      // Shu TTN bilan avval kiritilgan reestr qatori skladdan chiqargan bo'lsa — qaytadi (mahsulotni reys chiqardi).
      // Qoldiq tekshiruvidan OLDIN: aks holda qator chiqargan mahsulot reysga «yetmaydi» (qator 10 → qoldiq 0 → reys rad)
      await releaseRealizationForTrip(tx, id, userId);
      let wh = await pickProductWarehouse(tx, line.productId, qty);
      if ("short" in wh && !wh.none && line.unit === "m3") wh = await pourConcrete(tx, t, line, qty, userId);
      if ("short" in wh) {
        if (wh.none) throw new StockShort("Faol sklad yo'q — sklad ochilmagan");
        const u = unitLabel(line.unit);
        throw new StockShort(`Skladda ${line.name ?? "mahsulot"} faqat ${fq(Math.max(0, wh.total))} ${u}${wh.detail ? ` (${wh.detail})` : ""} — ${fq(qty)} ${u} bitta skladdan yuklab bo'lmaydi. Avval ishlab chiqarilgani (zames / brigada) qayd qilinsin`);
      }
      await writeShipment(tx, { tripId: id, orderId: t.orderId, warehouseId: wh.id, line, qty, note, userId });
      await audit(tx, userId, "STATUS_CHANGE", "Trip", id, { status: "PLANNED" }, { status: "LOADED", note });
      return true;
    }));
    return { changed: !!ok, orderId: t.orderId };
  } catch (e) {
    if (e instanceof StockShort) return { changed: false, orderId: t.orderId, error: e.message };
    throw e;
  }
}

/**
 * Jo'natish (SHIPMENT) yozuvi. Beton — bitta qator. Dona mahsulot brigada omborlaridan yechiladi (`lib/brigade-products.ts`):
 * avval zayavkada «Brigadadan olish» bilan tanlangan brigada, keyin shu zayavka qatorini ishlagan brigadalar, keyin umumiy hovli,
 * keyin qoldig'i ko'p brigada — har ombor alohida qator.
 */
async function writeShipment(
  tx: Prisma.TransactionClient,
  p: { tripId: string; orderId: string; warehouseId: string; line: TripLine; qty: number; note?: string; userId: string },
) {
  const base = { type: "SHIPMENT" as const, warehouseId: p.warehouseId, productId: p.line.productId, refType: "Trip", refId: p.tripId, createdById: p.userId };
  if (p.line.unit === "m3") {
    await tx.stockMove.create({ data: { ...base, qty: -p.qty, note: p.note } });
    return;
  }
  // Tartib: zayavkada «Brigadadan olish» bilan tanlangan brigada ombori → shu qatorni ishlagan brigadalar → umumiy hovli → qolganlar
  const [sources, tasks] = await Promise.all([
    tx.orderItem.findMany({ where: { orderId: p.orderId, productId: p.line.productId, stockBrigadeId: { not: null } }, orderBy: { id: "asc" }, select: { stockBrigadeId: true } }),
    tx.brigadeTask.findMany({
      where: { orderId: p.orderId, orderItem: { productId: p.line.productId }, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "asc" }, select: { brigadeId: true },
    }),
  ]);
  const prefer = [...new Set([...sources.map((x) => x.stockBrigadeId!), ...tasks.map((x) => x.brigadeId)])];
  const parts = await takeFromOwners(tx, { warehouseId: p.warehouseId, productId: p.line.productId, qty: p.qty, prefer });
  const names = parts.some((x) => x.owner) ? await brigadeNames(tx) : new Map<string, string>();
  for (const part of parts) {
    const from = `${ownerLabel(names, part.owner)}dan`;
    await tx.stockMove.create({ data: { ...base, ownerBrigadeId: part.owner, qty: -part.qty, note: p.note ? `${p.note} · ${from}` : from } });
  }
}

/** LOADED → ON_ROAD. PLANNED bo'lsa avval yuklanadi (ECO'dan "yo'lda" kelganda). */
export async function tripOnRoad(id: string, userId: string, note?: string): Promise<TripResult> {
  let t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (t.status === "PLANNED") {
    // Yuklash rad etilsa (qoldiq yetmaydi) — yo'lga ham chiqarilmaydi, sabab chaqiruvchiga qaytadi
    const l = await tripLoaded(id, userId, note);
    if (l.error) return l;
    t = await db.trip.findUniqueOrThrow({ where: { id } });
  }
  if (t.status !== "LOADED") return { changed: false, orderId: t.orderId };
  const ok = await once(() => db.$transaction(async (tx) => {
    claimed(await tx.trip.updateMany({ where: { id, status: "LOADED" }, data: { status: "ON_ROAD", departedAt: new Date() } }));
    await audit(tx, userId, "STATUS_CHANGE", "Trip", id, { status: "LOADED" }, { status: "ON_ROAD", note });
    return true;
  }));
  return { changed: !!ok, orderId: t.orderId };
}

/**
 * Yetkazib berish miqdorlari (TZ "Yetkazib berish moduli"): yuklangan = `qtyM3`,
 * qabul qilingan va qaytarilgan — obyektda aniqlanadi. Berilmasa qabul = yuklangan.
 */
/** `drumTurns`, `workHours` — haydovchi reysni yakunlaganda kiritadi (tabel va gaz normasi, `lib/driver-trip-pay.ts`). */
export type DeliveryQty = { acceptedQty?: number | null; returnedQty?: number | null; comment?: string | null; drumTurns?: number | null; workHours?: number | null };

function checkQty(loaded: number, q?: DeliveryQty): string | null {
  if (!q) return null;
  const a = q.acceptedQty, r = q.returnedQty;
  if (a != null && (a < 0 || a > loaded + 0.001)) return `Qabul qilingan miqdor 0 … ${loaded} oralig'ida bo'lsin`;
  if (r != null && (r < 0 || r > loaded + 0.001)) return `Qaytarilgan miqdor 0 … ${loaded} oralig'ida bo'lsin`;
  if (q.drumTurns != null && (q.drumTurns < 0 || q.drumTurns > 500 || !Number.isInteger(q.drumTurns))) return "Mikser aylantirish soni 0 … 500 butun son bo'lsin";
  if (q.workHours != null && (q.workHours < 0 || q.workHours > 24)) return "Ishlagan soat 0 … 24 oralig'ida bo'lsin";
  if (a != null && r != null && a + r > loaded + 0.001) return `Qabul (${a}) + qaytgan (${r}) yuklangandan (${loaded}) ko'p`;
  return null;
}

/**
 * Qaytgan dona mahsulot (plita, blok) skladga qaytadi. Beton qaytmaydi — u chiqindi,
 * shuning uchun faqat miqdor sifatida yoziladi (hisobotda "qaytarilgan").
 */
async function returnToStock(tx: Prisma.TransactionClient, tripId: string, line: TripLine | { error: string }, returned: number, userId: string) {
  // Manfiy — yopishda qaytgan miqdor kamaytirildi (5 → 2): ortiqcha kirim qilingan 3 dona skladdan qaytariladi
  if (!Number.isFinite(returned) || Math.abs(returned) < 0.0005) return;
  if ("error" in line || line.unit === "m3") return;
  // Qaytgan mahsulot qaysi skladdan yuklangan bo'lsa — o'sha skladga (bo'lmasa asosiy skladga). Yuklash bekor qilinib
  // qayta yuklangan reysda teskari (musbat) qator ham bor — oxirgi haqiqiy chiqim olinadi
  const shipped = await tx.stockMove.findFirst({ where: { refType: "Trip", refId: tripId, type: "SHIPMENT", qty: { lt: 0 } }, orderBy: { createdAt: "desc" }, select: { warehouseId: true } });
  const whId = shipped?.warehouseId ?? (await defaultWarehouse(tx))?.id;
  if (!whId) throw new Error("Faol sklad yo'q — qaytgan mahsulotni kirim qilib bo'lmaydi");
  const note = returned > 0 ? "Obyektdan qaytdi" : "Qaytgan miqdor tuzatildi (yopishda)";
  for (const part of await returnOwners(tx, tripId, returned)) {
    await tx.stockMove.create({ data: { type: "ADJUSTMENT", warehouseId: whId, productId: line.productId, ownerBrigadeId: part.owner, qty: part.qty, refType: "Trip", refId: tripId, note, createdById: userId } });
  }
}

/**
 * Qaytgan mahsulot qaysi brigada omboriga: reys qaysi omborlardan yuklangan bo'lsa — o'shalarga, yuklash tartibida
 * (har biriga ko'pi bilan undan sof chiqqan miqdor). Manfiy (qaytgan kamaytirildi) — avval qaytarilgan omborlardan, oxiridan.
 * Reys omborlarsiz yuklangan bo'lsa (eski reys) — umumiy hovli.
 */
async function returnOwners(tx: Prisma.TransactionClient, tripId: string, returned: number): Promise<{ owner: Owner; qty: number }[]> {
  const moves = await tx.stockMove.findMany({ where: { refType: "Trip", refId: tripId, productId: { not: null } }, orderBy: { createdAt: "asc" }, select: { type: true, ownerBrigadeId: true, qty: true } });
  const order: Owner[] = [];
  const net = new Map<Owner, number>(); // ombordan sof chiqqani (yuklangan − qaytgan)
  const back = new Map<Owner, number>(); // shu reys bo'yicha omborga qaytgani
  for (const m of moves) {
    const o = m.ownerBrigadeId, q = Number(m.qty);
    if (m.type === "SHIPMENT" && !order.includes(o)) order.push(o);
    net.set(o, (net.get(o) ?? 0) - q);
    if (m.type === "ADJUSTMENT") back.set(o, (back.get(o) ?? 0) + q);
  }
  if (!order.length) return [{ owner: null, qty: returned }];
  const parts: { owner: Owner; qty: number }[] = [];
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  let left = Math.abs(returned);
  const list = returned > 0 ? order : [...order].reverse();
  for (const o of list) {
    if (left < 0.0005) break;
    const room = returned > 0 ? net.get(o) ?? 0 : back.get(o) ?? 0;
    if (room < 0.0005) continue;
    const q = r3(Math.min(left, room));
    parts.push({ owner: o, qty: returned > 0 ? q : -q });
    left = r3(left - q);
  }
  if (left >= 0.0005) parts.push({ owner: order[0]!, qty: returned > 0 ? left : -left });
  return parts;
}

/** Tizim o'zi yozadigan shubha belgisi — dispetcher ko'rib hal qilmaguncha reys yopilmaydi. */
async function flagTrip(tripId: string, userId: string, note: string, source: "DRIVER" | "LOGISTICS" = "LOGISTICS") {
  await reportTripIssue(tripId, userId, { kind: "OTHER", note, source }).catch(() => undefined);
}

/**
 * "Shubhali tez yetkazish": yuklashdan topshirishgacha o'tgan vaqt yuk olingan joy → obyekt
 * to'g'ri chiziq masofasini o'rtacha tezlikda (`avgSpeedKmh`) bosib o'tishdan ham qisqa bo'lsa,
 * mashina obyektga bormagan bo'lishi mumkin. To'g'ri chiziq yo'ldan doim qisqa — shuning uchun
 * bu chegara haydovchi foydasiga, soxta "Yetkazdim"ni ushlaydi.
 */
async function checkFastDelivery(id: string, userId: string) {
  const t = await db.trip.findUnique({ where: { id }, select: { loadedAt: true, deliveredAt: true, pickupLat: true, pickupLng: true, order: { select: { lat: true, lng: true } } } });
  if (!t?.loadedAt || !t.deliveredAt || t.order.lat == null || t.order.lng == null) return;
  const s = await logisticsSettings();
  const from = t.pickupLat != null && t.pickupLng != null ? { lat: t.pickupLat, lng: t.pickupLng } : s.plant;
  if (!from) return;
  const km = haversineMeters(from.lat, from.lng, t.order.lat, t.order.lng) / 1000;
  if (km < 2) return; // zavod yonidagi obyekt — vaqt bo'yicha xulosa chiqarib bo'lmaydi
  const minMin = (km / s.avgSpeedKmh) * 60;
  const tookMin = (t.deliveredAt.getTime() - t.loadedAt.getTime()) / 60000;
  if (tookMin < minMin) {
    await flagTrip(id, userId, `Shubhali tez yetkazish: obyektgacha ~${km.toFixed(1)} km (to'g'ri chiziq), yuklashdan topshirishgacha ${Math.max(0, Math.round(tookMin))} daq — ${s.avgSpeedKmh} km/soat tezlikda kamida ${Math.round(minMin)} daq kerak. Tekshiring`);
  }
}

/** → DELIVERED. Zayavkaning hamma hajmi yetkazilgan bo'lsa — zayavka DELIVERED. */
export async function tripDelivered(id: string, userId: string, receiverName: string, note?: string, q?: DeliveryQty): Promise<TripResult> {
  let t = await tripWithOrder(id);
  if (t.status === "PLANNED") {
    const l = await tripLoaded(id, userId, note);
    if (l.error) return l;
    t = await tripWithOrder(id);
  }
  if (!["LOADED", "ON_ROAD"].includes(t.status)) return { changed: false, orderId: t.orderId, error: t.status === "DELIVERED" ? undefined : "Holat mos emas" };
  const bad = checkQty(Number(t.qtyM3), q);
  if (bad) return { changed: false, orderId: t.orderId, error: bad };

  const total = t.order.items.reduce((s, i) => s + Number(i.qtyM3), 0);
  const now = new Date();
  const delivered = await once(() => db.$transaction(async (tx) => {
    // Zayavka qatori qulflanadi: oxirgi ikki reys bir vaqtda yetkazilsa ham yig'indini biri to'liq ko'radi
    await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${t.orderId} FOR UPDATE`;
    claimed(await tx.trip.updateMany({
      where: { id, status: { in: ["LOADED", "ON_ROAD"] } },
      data: {
        status: "DELIVERED", deliveredAt: now, receiverName,
        // Yo'l bosqichlari o'tkazib yuborilgan bo'lsa (logist bir bosishda yopdi) — bo'sh qoladi, uydirilmaydi
        ...(q?.acceptedQty != null ? { acceptedQty: q.acceptedQty } : {}),
        ...(q?.returnedQty != null ? { returnedQty: q.returnedQty } : {}),
        ...(q?.comment ? { deliveryComment: q.comment } : {}),
        ...(q?.drumTurns != null ? { drumTurns: q.drumTurns } : {}),
        ...(q?.workHours != null ? { workHours: q.workHours } : {}),
      },
    }));
    const doneTrips = await tx.trip.findMany({ where: { orderId: t.orderId, status: "DELIVERED" }, select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true } });
    const d = doneTrips.reduce((s, x) => s + tripCoveredQty(x), 0);
    if (d >= total - 0.001) {
      // Schyotlari allaqachon to'liq to'langan (masalan avans bilan) zayavka darhol yopiladi —
      // to'lov oqimi faqat DELIVERED holatini yopadi, keyin to'lov kelmasa u abadiy "Yetkazildi"da qolardi
      const inv = await tx.invoice.findMany({ where: { orderId: t.orderId, status: { not: "CANCELLED" } }, select: { status: true } });
      const paid = inv.length > 0 && inv.every((i) => i.status === "PAID");
      await tx.order.update({ where: { id: t.orderId }, data: { status: paid ? "CLOSED" : "DELIVERED" } });
    }
    await returnToStock(tx, id, tripLine(t.order.items, t.vehicle.type, t.productId), q?.returnedQty ?? 0, userId);
    await audit(tx, userId, "STATUS_CHANGE", "Trip", id, { status: t.status }, { status: "DELIVERED", receiverName, note, ...q });
    return d;
  }));
  if (delivered === null) return { changed: false, orderId: t.orderId };
  // Dastavka ulushi — logistika hisobiga kirim (`lib/logistics-finance.ts`)
  await syncOrderDelivery(t.orderId, userId);
  await checkFastDelivery(id, userId);
  // Reys yakuni (km, vaqt, iz). Kech kelgan bufer nuqtalari bo'lsa `recordTrack` qayta hisoblaydi
  await saveTripSummarySafe(id);
  // ECO ilovasi orqali yurgan reys — iz ECO'da: km shundan (ERP'ning o'z izi bo'lmasa)
  await saveEcoTrackSummarySafe(id);
  // Haydovchi tabeli: km, kutish, tarif bo'yicha taklif + dispetcherga «narx belgilanmagan» xabari
  await snapshotTripPay(id).catch((e) => console.error("[trip-pay] snapshot", id, e));

  // Zayavkani kiritgan sotuvchi mijozga javob beradi; logistika keyingi reysni rejalashtiradi
  const done = delivered >= total - 0.001;
  notifyAfter(async () => {
    await notifyUsers([t.order.createdById], {
      type: done ? "ORDER_DELIVERED" : "TRIP_DELIVERED",
      title: done ? `Zayavka yopildi — ${t.order.customer.name}` : `Reys yetkazildi — ${dateTime(now)}`,
      body: done ? `Qabul qildi: ${receiverName}` : `${t.order.customer.name} · qabul qildi: ${receiverName}`,
      link: { key: done ? "orders" : "trips", id: done ? t.orderId : id },
    });
    await notifyRoles(["LOGISTICS"], {
      type: "TRIP_DELIVERED",
      title: `Reys yetkazildi — ${dateTime(now)}`,
      body: `${t.order.customer.name} · qabul qildi: ${receiverName}`,
      link: { key: "trips", id },
      channel: "oddiy",
    }, { except: userId });
    // To'liq yetkazildi, schyot yo'q — buxgalteriya yozmasa zayavka hech qachon yopilmaydi
    if (done) {
      const invoiced = await db.invoice.count({ where: { orderId: t.orderId, status: { not: "CANCELLED" } } });
      if (invoiced === 0) {
        await notifyRoles(["ACCOUNTING"], {
          type: "ORDER_DELIVERED",
          title: `Yetkazildi, schyot kerak — ${t.order.customer.name}`,
          body: `Zayavka to'liq yetkazildi · qabul qildi: ${receiverName}`,
          link: { key: "orders", id: t.orderId },
        }, { except: userId });
      }
    }
  });
  return { changed: true, orderId: t.orderId };
}

/**
 * Vaqtincha (2026-12-01): veb «Yangi reys» bosilgach reys darhol yuklandi → yetkazildi → yopildi bo'ladi —
 * yo'l bosqichlari (yo'lga chiqdi, obyektga keldi…) hozircha yuritilmaydi. O'chirish uchun `false` qiling.
 * Sklad chiqimi, zayavka holati, dastavka va tabel oddiy yetkazishdagi kabi yoziladi.
 */
export const TRIP_AUTO_COMPLETE = true;

/** Reysni bir yo'la yetkazib yopadi; yuklanmasa (qoldiq yetmasa, bosh to'lov yo'q…) — sababi, reys rejada qoladi. */
export async function autoCompleteTrip(id: string, userId: string, note = "Avtomatik: reys ochilganda yetkazildi"): Promise<string | null> {
  const d = await tripDelivered(id, userId, "—", note);
  if (d.error) return d.error;
  const c = await tripClosed(id, userId);
  return c.error ?? null;
}

/**
 * Yukni olgan joyi — "Yuklandi" bosqichida logist belgilaydi.
 *
 * Nega alohida: mikser betonni doim zavoddan olmaydi (ikkinchi maydon, boshqa sklad,
 * pudratchi tuguni). Nuqta haydovchi ilovasida marshrutning boshlanishi bo'lib xizmat
 * qiladi va nakladnoyda "qayerdan chiqdi" savoliga javob bo'ladi.
 */
export async function tripPickup(
  id: string,
  userId: string,
  pickup: { address: string; lat?: number | null; lng?: number | null },
): Promise<TripResult> {
  const address = pickup.address.trim();
  if (!address) return { changed: false, orderId: "", error: "Yuk olingan joy manzilini yozing" };
  const t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (t.status === "CANCELLED") return { changed: false, orderId: t.orderId, error: "Reys bekor qilingan" };
  const data = { pickupAddress: address, pickupLat: pickup.lat ?? null, pickupLng: pickup.lng ?? null };
  await db.trip.update({ where: { id }, data });
  await audit(db, userId, "UPDATE", "Trip", id, { pickupAddress: t.pickupAddress, pickupLat: t.pickupLat, pickupLng: t.pickupLng }, data);
  return { changed: true, orderId: t.orderId };
}

// ───────────────────────── Yo'l bosqichlari (TZ) ─────────────────────────

/** ON_ROAD ichida: obyektga yetib keldi. LOADED bo'lsa avval yo'lga chiqariladi. */
export async function tripArrived(id: string, userId: string, note?: string): Promise<TripResult> {
  let t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (t.status === "PLANNED" || t.status === "LOADED") { await tripOnRoad(id, userId, note); t = await db.trip.findUniqueOrThrow({ where: { id } }); }
  if (t.status !== "ON_ROAD") return { changed: false, orderId: t.orderId, error: "Reys yo'lda emas" };
  if (t.arrivedAt) return { changed: false, orderId: t.orderId };
  const r = await db.trip.updateMany({ where: { id, status: "ON_ROAD", arrivedAt: null }, data: { arrivedAt: new Date() } });
  if (!r.count) return { changed: false, orderId: t.orderId };
  await audit(db, userId, "UPDATE", "Trip", id, { phase: "ON_ROAD" }, { phase: "ARRIVED", note });
  return { changed: true, orderId: t.orderId };
}

/** ON_ROAD ichida: yuk tushirish boshlandi (yetib kelgani belgilanmagan bo'lsa — shu payt). */
export async function tripUnloading(id: string, userId: string, note?: string): Promise<TripResult> {
  let t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (!t.arrivedAt) { await tripArrived(id, userId, note); t = await db.trip.findUniqueOrThrow({ where: { id } }); }
  if (t.status !== "ON_ROAD") return { changed: false, orderId: t.orderId, error: "Reys yo'lda emas" };
  if (t.unloadingAt) return { changed: false, orderId: t.orderId };
  const r = await db.trip.updateMany({ where: { id, status: "ON_ROAD", unloadingAt: null }, data: { unloadingAt: new Date() } });
  if (!r.count) return { changed: false, orderId: t.orderId };
  await audit(db, userId, "UPDATE", "Trip", id, { phase: "ARRIVED" }, { phase: "UNLOADING", note });
  return { changed: true, orderId: t.orderId };
}

/** Yetkazilgan reysdan keyin mashina zavodga qaytdi — aylanish vaqti yopiladi, mashina bo'shaydi. */
export async function tripReturned(id: string, userId: string, note?: string): Promise<TripResult> {
  const t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (t.status !== "DELIVERED") return { changed: false, orderId: t.orderId, error: "Avval yetkazildi deb belgilang" };
  if (t.returnedAt) return { changed: false, orderId: t.orderId };
  const r = await db.trip.updateMany({ where: { id, status: "DELIVERED", returnedAt: null }, data: { returnedAt: new Date() } });
  if (!r.count) return { changed: false, orderId: t.orderId };
  await audit(db, userId, "UPDATE", "Trip", id, { returnedAt: null }, { returnedAt: new Date(), note });
  return { changed: true, orderId: t.orderId };
}

/**
 * Reysni yopish — TZ oxirgi qadami: qabul tasdiqlandi, miqdorlar aniqlandi.
 * Ochiq muammo bo'lsa yopilmaydi: avval hal qilinadi (aks holda e'tiroz "yo'qolib" qoladi).
 */
export async function tripClosed(id: string, userId: string, q?: DeliveryQty): Promise<TripResult & { warning?: string }> {
  const t = await db.trip.findUniqueOrThrow({
    where: { id },
    include: { vehicle: { select: { type: true } }, order: { include: { customer: { select: { name: true } }, items: { include: { product: { select: { unit: true, name: true } } } } } }, issues: { where: { resolvedAt: null }, select: { id: true } } },
  });
  if (t.status !== "DELIVERED") return { changed: false, orderId: t.orderId, error: "Faqat yetkazilgan reys yopiladi" };
  if (t.closedAt) return { changed: false, orderId: t.orderId };
  if (t.issues.length) return { changed: false, orderId: t.orderId, error: `Ochiq muammo bor (${t.issues.length}) — avval hal qiling` };
  const bad = checkQty(Number(t.qtyM3), q);
  if (bad) return { changed: false, orderId: t.orderId, error: bad };
  // Qaytgan miqdor yetkazishda allaqachon skladga yozilgan bo'lishi mumkin — faqat farqi
  const extraReturn = q?.returnedQty != null ? q.returnedQty - Number(t.returnedQty ?? 0) : 0;
  const ok = await once(() => db.$transaction(async (tx) => {
    claimed(await tx.trip.updateMany({
      where: { id, status: "DELIVERED", closedAt: null },
      data: {
        closedAt: new Date(), closedById: userId,
        acceptedQty: q?.acceptedQty ?? t.acceptedQty ?? t.qtyM3,
        ...(q?.returnedQty != null ? { returnedQty: q.returnedQty } : {}),
        ...(q?.comment ? { deliveryComment: q.comment } : {}),
      },
    }));
    await returnToStock(tx, id, tripLine(t.order.items, t.vehicle.type, t.productId), extraReturn, userId);
    await audit(tx, userId, "UPDATE", "Trip", id, { closedAt: null }, { closedAt: new Date(), ...q });

    // Yopishda qabul/qaytgan miqdor o'zgargan bo'lishi mumkin — zayavka qamrovi qayta hisoblanadi
    // (tripDelivered dagi kabi). To'liq qoplanmasa zayavka yana reys ochiladigan holatga qaytadi.
    await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${t.orderId} FOR UPDATE`;
    const o = await tx.order.findUniqueOrThrow({ where: { id: t.orderId }, select: { status: true, items: { select: { qtyM3: true } }, trips: { select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true } } } });
    const total = o.items.reduce((s, i) => s + Number(i.qtyM3), 0);
    const covered = o.trips.reduce((s, x) => s + tripCoveredQty(x), 0);
    if (covered < total - 0.001) {
      const left = r3(total - covered);
      if (o.status === "DELIVERED") {
        // Brigada topshirig'i bor bo'lsa — ishlab chiqarishda, bo'lmasa — tasdiqlangan
        const tasks = await tx.brigadeTask.count({ where: { orderItem: { orderId: t.orderId }, status: { not: "CANCELLED" } } });
        const back = tasks > 0 ? "IN_PRODUCTION" : "CONFIRMED";
        await tx.order.update({ where: { id: t.orderId }, data: { status: back } });
        await audit(tx, userId, "STATUS_CHANGE", "Order", t.orderId, { status: "DELIVERED" }, { status: back, reason: `Reys ${t.deliveryNoteNo} yopilganda qabul kamaydi — ${left} yetkazilmagan` });
        return { warning: `Zayavka to'liq yetkazilmagan (${left} qoldi) — zayavka qayta ochildi, yangi reys ochish mumkin` };
      }
      if (o.status === "CLOSED") return { warning: `Diqqat: zayavka yopilgan, lekin ${left} yetkazilmagan bo'lib chiqdi — sotuv/moliya bilan hal qiling` };
    }
    return { warning: undefined };
  }));
  // Yopilganda yakun yangilanadi — yetkazilgandan keyin kelgan nuqtalar ham kirsin
  if (ok) await saveTripSummarySafe(id);
  if (ok?.warning && ok.warning.startsWith("Diqqat")) {
    const w = ok.warning;
    notifyAfter(() => notifyRoles(["SALES", "ACCOUNTING"], { type: "TRIP_DELIVERED", title: `${t.order.customer.name}: zayavka qabuli kamaydi`, body: w, link: { key: "orders", id: t.orderId } }, { except: userId }));
  }
  return { changed: !!ok, orderId: t.orderId, warning: ok?.warning };
}

// ───────────────────────── Muammo ─────────────────────────

export async function reportTripIssue(
  tripId: string, userId: string,
  input: { kind: TripIssueKind; note?: string | null; source?: "DRIVER" | "LOGISTICS" | "ECO" },
): Promise<{ id: string }> {
  const t = await db.trip.findUniqueOrThrow({ where: { id: tripId }, include: { driver: true, vehicle: true } });
  if (t.status === "CANCELLED") throw new Error("Reys bekor qilingan");
  const note = input.note?.trim() || null;
  const issue = await db.tripIssue.create({ data: { tripId, kind: input.kind, note, source: input.source ?? "LOGISTICS", createdById: userId } });
  await audit(db, userId, "CREATE", "TripIssue", issue.id, undefined, issue);
  // Dispetcher darhol bilishi kerak — mashina yo'lda turib qolgan bo'lishi mumkin
  // Transport muammosi (buzilish, avariya) — dispetcher hal qiladi (`VEHICLE_ISSUE_KINDS`)
  notifyAfter(() => notifyRoles(VEHICLE_ISSUE_KINDS.includes(input.kind) ? ["LOGISTICS", "DISPATCHER"] : ["LOGISTICS"], {
    type: "TRIP_ISSUE",
    title: `Muammo — ${t.vehicle.plate}: ${ISSUE_KIND[input.kind]}`,
    body: `${t.driver.fullName} · reys ${dateTime(t.createdAt)}${note ? ` · ${note}` : ""}`,
    link: { key: "trips", id: tripId },
  }, { except: userId }));
  return { id: issue.id };
}

export async function resolveTripIssue(issueId: string, userId: string, resolution: string): Promise<{ tripId: string }> {
  const r = resolution.trim();
  if (!r) throw new Error("Qanday hal qilinganini yozing");
  const i = await db.tripIssue.findUniqueOrThrow({ where: { id: issueId } });
  if (i.resolvedAt) return { tripId: i.tripId };
  await db.tripIssue.update({ where: { id: issueId }, data: { resolvedAt: new Date(), resolvedById: userId, resolution: r } });
  await audit(db, userId, "UPDATE", "TripIssue", issueId, { resolvedAt: null }, { resolvedAt: new Date(), resolution: r });
  return { tripId: i.tripId };
}

/** PLANNED → CANCELLED. */
export async function tripCancelled(id: string, userId: string, note?: string): Promise<TripResult> {
  const t = await db.trip.findUniqueOrThrow({ where: { id } });
  if (t.status !== "PLANNED") return { changed: false, orderId: t.orderId, error: "Faqat rejalashtirilgan reys bekor qilinadi" };
  // Shu payt boshqa joydan "Yuklandi" bosilgan bo'lsa bekor qilinmaydi (sklad chiqimi yozilgan bo'ladi)
  const r = await db.trip.updateMany({ where: { id, status: "PLANNED" }, data: { status: "CANCELLED" } });
  if (!r.count) return { changed: false, orderId: t.orderId, error: "Faqat rejalashtirilgan reys bekor qilinadi" };
  await audit(db, userId, "STATUS_CHANGE", "Trip", id, { status: "PLANNED" }, { status: "CANCELLED", note });
  // Reys kamaydi — yetkazilganlarning dastavka ulushi qayta hisoblanadi
  await syncOrderDelivery(t.orderId, userId);
  // Haydovchi zavodga yo'lga chiqib qolmasin (ECO haydovchisiga status ECO orqali ketadi).
  // Havolasiz: bekor qilingan reys chaqiruvchida bazadan o'chiriladi (`lib/purge-cancelled.ts`)
  notifyAfter(() => notifyEmployees([t.driverId], {
    type: "TRIP_CANCELLED", title: `Reys bekor qilindi — ${dateTime(t.createdAt)}`, body: note ? `Sabab: ${note}` : "Dispetcher reysni bekor qildi",
  }));
  return { changed: true, orderId: t.orderId };
}

// ───────────────────────── Yo'l izi (GPS) ─────────────────────────

export type TrackPoint = { lat: number; lng: number; at: Date };

/**
 * Reysning bosib o'tgan yo'li — vaqt bo'yicha tartiblangan nuqtalar.
 *
 * Bu faqat ZAVOD haydovchilarining izi (ular ERP logini bilan kiradi). Tashqi pudratchi
 * haydovchilar Insof ECO ilovasidan yuradi va ularning izi ECO'da qoladi — xarita
 * ikkala manbani qo'shib ko'rsatadi (`lib/eco/client.ts`).
 */
export async function tripTrack(tripId: string): Promise<TrackLinePoint[]> {
  const pts = await db.tripPosition.findMany({ where: { tripId }, orderBy: { at: "asc" }, select: { lat: true, lng: true, at: true } });
  if (pts.length) return pts;
  // Nuqtalar 90 kundan keyin o'chiriladi (`lib/gps-watch.ts`) — xaritaga saqlangan soddalashtirilgan iz.
  // Uning nuqtalari vaqtsiz: soxta vaqt qo'yilmaydi (hammasiga bir xil vaqt — masofa/tezlik hisobini buzardi),
  // statistika esa yakun ustunlaridan olinadi (`tripStats`)
  const t = await db.trip.findUnique({ where: { id: tripId }, select: { trackLine: true } });
  return decodePolyline(t?.trackLine).map((p) => ({ ...p, at: null }));
}

/** Xaritadagi iz nuqtasi: xom nuqta (vaqti bor) yoki yakundagi soddalashtirilgan izdan (vaqti yo'q). */
export type TrackLinePoint = { lat: number; lng: number; at: Date | null };

/** Bitta reys bo'yicha iz xulosasi — oxirgi joylashuv va bosib o'tilgan yo'l. */
export type TripTrackStat = { last: TrackPoint; meters: number; points: number; minutes: number };

/**
 * Nuqtalar ketma-ketligidan yo'l va harakat vaqti — Insof ECO bilan bir xil algoritm (`lib/trip-track.ts`):
 * 15 m dan kichik siljish (titrash) va 180 km/soat dan tez sakrash tashlanadi, 4 km/soat dan sekin
 * oraliq va 5 daqiqadan uzun tanaffus harakat vaqtiga kirmaydi.
 *
 * Bitta joyda: ilovadagi raqam ham, vebdagi raqam ham shu yerdan chiqadi
 * (`lib/live.ts` ham shuni chaqiradi) — ikki joyda ikki xil hisoblansa ajralib ketardi.
 */
export function trackStats(points: TrackPoint[]): { meters: number; movingMs: number } {
  const s = summarizeTrack(points);
  return { meters: s.meters, movingMs: s.movingSec * 1000 };
}

/**
 * Bir nechta reysning oxirgi nuqtasi VA yurilgan masofasi.
 *
 * Yopilgan reys — saqlangan yakundan; ochiq reys — keshlangan hisobdan (`lib/trip-summary.ts`),
 * ya'ni xarita har 12 s da so'raganda butun iz qayta o'qilmaydi. Xaritadagi ro'yxat ham, reys
 * kartochkasi ham, haydovchining o'z ekrani ham bir xil raqamni ko'rsatadi.
 */
export async function tripTrackStats(tripIds: string[]): Promise<Map<string, TripTrackStat>> {
  const stats = await tripStats(tripIds);
  const out = new Map<string, TripTrackStat>();
  for (const [id, s] of stats) {
    if (!s.last) continue;
    out.set(id, { last: { lat: s.last.lat, lng: s.last.lng, at: s.last.at }, meters: s.meters, points: s.points, minutes: s.minutes });
  }
  return out;
}

/** `12437` → `12.4 km`, `840` → `840 m`. Ro'yxatda ham, kartochkada ham bir xil ko'rinsin. */
export const distanceLabel = (meters: number) => (meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`);

// ───────────────────────── Obyektga yetib kelish ─────────────────────────

/**
 * "Yetkazdim" shu radius ichida ochiladi.
 *
 * Nega kerak: nakladnoy yo'lda turib yopilsa, hujjatdagi yetkazilgan vaqt ham, obyektdagi
 * qabul qilgan kishi ham haqiqatga to'g'ri kelmaydi. 1 km — obyekt hovlisiga kirishdan
 * oldingi masofa: mashina yetib kelgan, lekin GPS xatosi tugmani bloklab qo'ymaydi.
 */
export const ARRIVE_RADIUS_M = 1000;

/**
 * Joylashuv shuncha vaqtdan eski bo'lsa "hozir shu yerda" deb bo'lmaydi.
 * Ilova nuqtalarni 30 soniyada bir yuboradi, aloqasiz joyda buferda saqlaydi —
 * shuning uchun bir necha daqiqalik kechikish odatiy hol, 15 daqiqalik esa emas.
 */
const FIX_MAX_AGE_MS = 15 * 60_000;
/** Obyekt radiusida kamida shuncha nuqta va birinchisidan oxirgisigacha shuncha vaqt bo'lsin. */
const ARRIVE_MIN_POINTS = 2;
const ARRIVE_MIN_DWELL_MS = 60_000;

/**
 * Mashina obyektga yetib keldimi — "Yetkazdim" tugmasi shu javobga qarab ochiladi.
 *
 * Masofa to'g'ri chiziq bo'yicha (yo'l bo'yicha emas): "obyektdan 1 km narida" degani
 * fizik yaqinlik, u OSRM ishlayotgan-ishlamaganiga bog'liq bo'lmasligi kerak.
 *
 * Zayavkada koordinata bo'lmasa tekshiradigan narsa yo'q — tugma ochiq qoladi
 * (aks holda nuqtasi qo'yilmagan eski zayavkalarning reysi yopilmay qolardi).
 */
export type TripArrival = {
  destination: { lat: number; lng: number } | null;
  last: (TrackPoint & { ageMs: number }) | null;
  /** Obyektgacha to'g'ri chiziq, metr. Koordinata yoki joylashuv bo'lmasa — null. */
  remainingM: number | null;
  near: boolean;
  /**
   * Joylashuv umuman yo'q yoki eskirgan — masofani bilib bo'lmaydi.
   * Bosqichni haydovchidan boshqa hech kim belgilamaydi, shuning uchun bunday holatda
   * tugma yopilmaydi: haydovchi belgilaydi, reysga esa "GPS'siz belgilandi" degan muammo
   * yoziladi — dispetcher ko'rib, hal qilmaguncha reys yopilmaydi.
   */
  unknown: boolean;
  /** `near` false bo'lsa — haydovchiga ko'rsatiladigan sabab. */
  reason: string | null;
};

export async function tripArrival(tripId: string): Promise<TripArrival> {
  const t = await db.trip.findUnique({ where: { id: tripId }, select: { order: { select: { lat: true, lng: true } } } });
  const dest = t?.order.lat != null && t.order.lng != null ? { lat: t.order.lat, lng: t.order.lng } : null;
  if (!dest) return { destination: null, last: null, remainingM: null, near: true, unknown: false, reason: null };

  // Kelajak sanali nuqtalar (eski ilova yoki soxta so'rov) hisobga olinmaydi — `recordTrack` endi ularni kesadi
  const p = await db.tripPosition.findFirst({ where: { tripId, at: { lte: new Date(Date.now() + 2 * 60_000) } }, orderBy: { at: "desc" }, select: { lat: true, lng: true, at: true } });
  if (!p) return { destination: dest, last: null, remainingM: null, near: false, unknown: true, reason: "Joylashuv aniqlanmadi — GPS yoqilganini tekshiring. Belgilasangiz dispetcherga muammo sifatida tushadi" };

  const ageMs = Date.now() - p.at.getTime();
  const last = { lat: p.lat, lng: p.lng, at: p.at, ageMs };
  if (ageMs > FIX_MAX_AGE_MS) {
    return { destination: dest, last, remainingM: null, near: false, unknown: true, reason: "Joylashuv eskirgan — GPS yoqilganini tekshiring. Belgilasangiz dispetcherga muammo sifatida tushadi" };
  }
  const remainingM = Math.round(haversineMeters(p.lat, p.lng, dest.lat, dest.lng));
  if (remainingM > ARRIVE_RADIUS_M) {
    return { destination: dest, last, remainingM, near: false, unknown: false, reason: `Obyektgacha ${distanceLabel(remainingM)} — 1 km qolganda ochiladi` };
  }
  // Bitta nuqta soxta bo'lishi mumkin (GPS "mock" ilovasi bir zumda obyektga "ko'chiradi").
  // Shuning uchun radius ichida kamida 2 ta nuqta va ular orasida ≥ 60 s bo'lishi talab qilinadi:
  // haqiqiy mashina obyekt hududida baribir bir necha daqiqa turadi.
  const recent = await db.tripPosition.findMany({
    where: { tripId, at: { lte: p.at, gte: new Date(p.at.getTime() - FIX_MAX_AGE_MS) } },
    orderBy: { at: "desc" }, take: 60, select: { lat: true, lng: true, at: true },
  });
  let earliest = p.at, inside = 0;
  for (const x of recent) {
    if (haversineMeters(x.lat, x.lng, dest.lat, dest.lng) > ARRIVE_RADIUS_M) break; // radiusdan tashqari — ketma-ketlik uzildi
    inside++; earliest = x.at;
  }
  if (inside < ARRIVE_MIN_POINTS || p.at.getTime() - earliest.getTime() < ARRIVE_MIN_DWELL_MS) {
    return { destination: dest, last, remainingM, near: false, unknown: false, reason: "Obyekt hududida GPS tasdig'i kutilmoqda — taxminan 1 daqiqadan keyin qayta urinib ko'ring" };
  }
  return { destination: dest, last, remainingM, near: true, unknown: false, reason: null };
}


// ───────────────────────── Tayyorlik: nima jo'natish mumkin ─────────────────────────

/**
 * Reys faqat brigada tayyorlab bergan miqdorga ochiladi.
 *
 * Nega: zayavkada 20 dona bo'lsa-yu brigada 10 tasini tayyorlagan bo'lsa, haydovchiga
 * 10 ta beriladi; qolgan 10 tasi hali sexda — nakladnoyga yozib bo'lmaydi. Ilgari qoldiq
 * "zayavka − jo'natilgan" edi va hali chiqmagan mahsulotga reys ochilib ketardi.
 *
 * Qator tayyorligi: brigada topshirig'i bo'lsa — brigadir tasdiqlagan `doneQty`;
 * topshiriqsiz dona mahsulot — hali 0; «Brigadadan olish» qatori (brigada omborida tayyor) — to'liq. Beton (m³) ishlab chiqarishga tushmaydi: RBU mikserga
 * yuklash paytida quyadi, shuning uchun beton qatori zames kutmasdan to'liq tayyor hisoblanadi.
 */
export type OrderReadiness = {
  /** Zayavkadagi jami miqdor */ total: number;
  /** Ishlab chiqarilgani (brigada tasdiqlagan yoki zames) — jamidan oshmaydi */ ready: number;
  /** Bekor qilinmagan reyslarga yozilgani */ shipped: number;
  /** Hozir reysga berish mumkin: tayyor − jo'natilgan */ available: number;
  /** Hali sexda: jami − tayyor */ inProduction: number;
  /** Birorta qatorga brigada tayinlanganmi */ hasTasks: boolean;
  /** Zayavka birligi ("m3", "dona"…); aralash bo'lsa null */ unit: string | null;
};

/** `orderReadiness` uchun kerakli include — veb forma, mobil forma va `createTrip` bir xil yuklaydi. */
export const READINESS_INCLUDE = {
  items: { include: { product: { select: { unit: true, name: true } }, tasks: { select: { doneQty: true, status: true } } } },
  trips: { select: { status: true, qtyM3: true, acceptedQty: true, returnedQty: true } },
} as const;

/**
 * Reys zayavkaning qancha qismini yopadi: yetkazilgan bo'lsa — mijoz qabul qilgani (qaytarilgani ayirilib),
 * yo'lda/rejada bo'lsa — yuklangan hajm. Ilgari yuk to'liq qaytarilsa ham zayavka "Yetkazildi" bo'lib,
 * o'rniga yangi reys ochib bo'lmay qolardi.
 */
export function tripCoveredQty(t: { status: string; qtyM3: unknown; acceptedQty?: unknown; returnedQty?: unknown }): number {
  if (t.status === "CANCELLED") return 0;
  const loaded = Number(t.qtyM3);
  if (t.status !== "DELIVERED") return loaded;
  if (t.acceptedQty != null) return Math.min(loaded, Number(t.acceptedQty));
  return Math.max(0, loaded - Number(t.returnedQty ?? 0));
}

type ReadinessOrder = {
  items: { productId: string; qtyM3: unknown; product: { unit: string }; tasks: { doneQty: unknown; status: string }[]; /** «Brigadadan olish» */ stockBrigadeId?: string | null }[];
  trips: { status: string; qtyM3: unknown; acceptedQty?: unknown; returnedQty?: unknown }[];
};

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Qatorning tayyor miqdori (qator miqdoridan oshmaydi). */
function itemReady(i: ReadinessOrder["items"][number]): number {
  // Beton zayavkasi to'g'ridan-to'g'ri logistikaga: zames va brigadasiz butun miqdori reysga ochiq
  if (i.product.unit === "m3") return Number(i.qtyM3);
  // «Brigadadan olish»: mahsulot brigada omborida tayyor — topshiriqsiz butun miqdori reysga ochiq.
  // Omborda yetmasa yuklash (`tripLoaded`) sklad qoldig'ini tekshirib rad etadi
  if (i.stockBrigadeId) return Number(i.qtyM3);
  // Qator bir nechta brigadaga bo'lingan bo'lishi mumkin; bekor qilingan topshiriq tayyor hisoblanmaydi (avvalgidek)
  const r = i.tasks.reduce((s, t) => s + (t.status === "CANCELLED" ? 0 : Number(t.doneQty)), 0);
  return Math.min(Number(i.qtyM3), r);
}

export function orderReadiness(o: ReadinessOrder): OrderReadiness {
  let total = 0, ready = 0;
  for (const i of o.items) {
    total += Number(i.qtyM3);
    ready += itemReady(i);
  }
  const hasTasks = o.items.some((i) => i.tasks.length > 0);
  const shipped = o.trips.reduce((s, t) => s + tripCoveredQty(t), 0);
  const unit = soleUnit(o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 as number })));
  return { total: r3(total), ready: r3(ready), shipped: r3(shipped), available: r3(Math.max(0, ready - shipped)), inProduction: r3(Math.max(0, total - ready)), hasTasks, unit };
}

/** Zayavka qatori "Yangi reys" jamlanmasi uchun: mahsulot bo'yicha jami / tayyor / jo'natilgan / reysga mumkin. */
export type OrderLine = { productId: string; name: string; unit: string; qty: number; ready: number; shipped: number; available: number; inProduction: number; mixer: boolean };

/** Jo'natilgan miqdor hovuzidan qatorga `max` gacha oladi. */
function draw<K>(pool: Map<K, number>, k: K, max: number): number {
  const have = pool.get(k) ?? 0;
  const x = Math.max(0, Math.min(max, have));
  pool.set(k, have - x);
  return x;
}

/**
 * Zayavka qatorlari bo'yicha holat. Mahsulotli reys (`Trip.productId`) o'sha mahsulot qatorlariga yoziladi;
 * mahsulotsiz (eski) reys qator turiga texnika turidan bo'linadi (aralash zayavka: mikser — beton, yuk mashina — dona).
 * Bir mahsulot yoki bir turdagi bir nechta qatorda navbat bilan taqsimlanadi.
 */
export function orderLines(o: Omit<ReadinessOrder, "items" | "trips"> & {
  items: (ReadinessOrder["items"][number] & { product: { unit: string; name: string } })[];
  trips: (ReadinessOrder["trips"][number] & { vehicle: { type: string }; productId?: string | null })[];
}): OrderLine[] {
  const classMixed = new Set(o.items.map((i) => i.product.unit === "m3")).size > 1;
  const soleClass = o.items[0]?.product.unit === "m3";
  const pids = new Set(o.items.map((i) => i.productId));
  const byProduct = new Map<string, number>();
  const byClass = new Map<boolean, number>();
  for (const t of o.trips) {
    const q = tripCoveredQty(t);
    if (t.productId && pids.has(t.productId)) byProduct.set(t.productId, (byProduct.get(t.productId) ?? 0) + q);
    else {
      const k = classMixed ? t.vehicle.type === "MIXER" : soleClass;
      byClass.set(k, (byClass.get(k) ?? 0) + q);
    }
  }
  return o.items.map((i) => {
    const mixer = i.product.unit === "m3";
    const q = Number(i.qtyM3);
    const ready = itemReady(i);
    const own = draw(byProduct, i.productId, q);
    const shipped = own + draw(byClass, mixer, q - own);
    return { productId: i.productId, name: i.product.name, unit: i.product.unit, qty: r3(q), ready: r3(ready), shipped: r3(shipped), available: r3(Math.max(0, ready - shipped)), inProduction: r3(Math.max(0, q - ready)), mixer };
  });
}

/**
 * So'ralgan miqdor tayyor qoldiqdan ko'p bo'lsa — logistga tushunarli sabab.
 * Veb forma (klientda, yozayotganda) ham, `createTrip` (serverda) ham shu matnni ko'rsatadi.
 */
export function readinessError(rd: OrderReadiness, qty: number): string | null {
  if (qty <= rd.available + 0.001) return null;
  const u = rd.unit ? ` ${unitLabel(rd.unit)}` : "";
  if (rd.total - rd.shipped <= 0.001) return "Zayavka to'liq jo'natilgan";
  if (rd.ready <= 0.001) {
    return rd.hasTasks
      ? `Hali tayyor mahsulot yo'q — ${rd.inProduction}${u} ishlab chiqarilmoqda, brigada tasdiqini kuting`
      : `Zayavkaga brigada tayinlanmagan — avval Ishlab chiqarish bo'limida tayinlang`;
  }
  // Hammasi tayyor, faqat qolgani allaqachon jo'natilgan — sexda kutish gapi o'rinsiz
  if (rd.inProduction <= 0.001) return `Zayavkada faqat ${rd.available}${u} qoldi`;
  const head = rd.available > 0.001 ? `Faqat ${rd.available}${u} tayyor` : `Tayyor bo'lgani jo'natilgan`;
  return `${head}. Qolgan ${rd.inProduction}${u} ishlab chiqarilmoqda — brigada tasdiqini kuting`;
}

// ───────────────────────── Yangi reys ─────────────────────────

/**
 * Ko'chadan chaqirilgan mashina: o'z parkimiz hammasi band bo'lganda ish to'xtab qolmasligi uchun.
 * capacity — mikserda m³, yuk mashinada tonna.
 */
export type ExternalCar = { type: "MIXER" | "TRUCK"; plate: string; capacity: number | null; driverName: string; driverPhone: string };

export type NewTripInput = {
  orderId: string; vehicleId: string; driverId: string; qtyM3: number; note?: string | null; plannedAt?: Date | null;
  /** Reys tashiydigan mahsulot — bir turdagi bir nechta mahsulotli zayavkada majburiy (`tripLine`). */
  productId?: string | null;
  /** Beton qaysi BRU dan olinadi — faqat beton reysida saqlanadi. */
  bru?: string | null;
  /** Texnikaga biriktirilmagan haydovchi berilsa — sababi (majburiy, faqat texnikaning o'z haydovchisi bo'lsa). */
  driverReason?: string | null;
  /** Berilsa — vehicleId/driverId e'tiborga olinmaydi, mashina va haydovchi shu ma'lumotdan yoziladi. */
  external?: ExternalCar | null;
  /** TTN raqami (blanka / soliq nakladnoyi) — ixtiyoriy, bo'sh bo'lsa nakladnoy raqami ishlatiladi. */
  ttn?: string | null;
  /**
   * Bosh to'lov kelmasdan chiqarish sababi — chaqiruvchi `trips.unpaid` ruxsatini tekshirgan bo'lishi shart.
   * Berilsa avans tekshiruvi o'tkazib yuboriladi (faqat avans haqiqatan yetmaganda saqlanadi), direktorga xabar boradi.
   */
  unpaidReason?: string | null;
};

/** TTN: bo'shliqlar bitta, «№» belgisisiz; bo'sh — null. */
export const cleanTtn = (v: string | null | undefined) => v?.replace(/^\s*[№#]\s*/, "").replace(/\s+/g, " ").trim().slice(0, 40) || null;

/** Shu TTN boshqa (bekor qilinmagan) reysda bormi — xato matni yoki null. */
async function ttnTaken(tx: Prisma.TransactionClient, ttn: string, exceptId?: string): Promise<string | null> {
  const t = await tx.trip.findFirst({ where: { ttn: { equals: ttn, mode: "insensitive" }, status: { not: "CANCELLED" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { createdAt: true, vehicle: { select: { plate: true } } } });
  return t ? `TTN № ${ttn} allaqachon boshqa reysda yozilgan (${dateTime(t.createdAt)} · ${t.vehicle.plate})` : null;
}

/** Reysning TTN raqamini yozish/tuzatish (bo'sh — olib tashlanadi). Bekor qilingan reysda o'zgarmaydi. */
export async function setTripTtn(id: string, value: string, userId: string): Promise<{ ok: true; loaded?: boolean; warn?: string } | { error: string }> {
  if (value.trim().length > 40) return { error: "TTN ko'pi bilan 40 belgi" };
  const ttn = cleanTtn(value);
  const r = await db.$transaction(async (tx) => {
    const t = await tx.trip.findUnique({ where: { id }, select: { ttn: true, status: true, loadedAt: true } });
    if (!t) return { error: "Reys topilmadi" };
    if (t.status === "CANCELLED") return { error: "Reys bekor qilingan" };
    if ((t.ttn ?? null) === ttn) return { ok: true } as const;
    const taken = ttn ? await ttnTaken(tx, ttn, id) : null;
    if (taken) return { error: taken };
    await tx.trip.update({ where: { id }, data: { ttn } });
    await audit(tx, userId, "UPDATE", "Trip", id, { ttn: t.ttn }, { ttn });
    // Yuklangan reysga TTN yozildi — shu TTN bilan avval kiritilgan reestr qatorining sklad chiqimi qaytadi
    await releaseRealizationForTrip(tx, id, userId);
    // Eski TTN bilan qaytarilgan qatorlar — endi ularni hech bir reys chiqarmaydi, skladdan qayta chiqadi
    if (t.ttn && t.loadedAt) await resyncRealizationByTtn(tx, [t.ttn], t.loadedAt, userId);
    return { ok: true } as const;
  });
  if ("error" in r || !ttn) return r;
  // TTN yozildi — rejadagi reys darhol yuklanadi (sklad chiqimi)
  return { ok: true, ...(await loadOnTtn(id, userId)) };
}

/**
 * TTN yozilishi bilan chiqim (Otabek, 2026-12-12): TTN bor rejadagi (PLANNED) reys darhol «Yuklandi» bo'ladi — `tripLoaded`ning
 * hamma qoidasi bilan (sklad/brigada omboridan chiqim, qoldiq va bosh to'lov tekshiruvi, shu TTN bilan reestr qatori chiqimini qaytarish).
 * Yuklanmasa TTN baribir saqlanadi, reys rejada qoladi — sababi `warn` da. Allaqachon yuklangan / bekor reysga tegmaydi.
 */
export async function loadOnTtn(id: string, userId: string): Promise<{ loaded: boolean; warn?: string }> {
  const t = await db.trip.findUnique({ where: { id }, select: { status: true, ttn: true } });
  if (!t?.ttn || t.status !== "PLANNED") return { loaded: false };
  const r = await tripLoaded(id, userId, `TTN ${t.ttn} yozildi`);
  if (r.error) return { loaded: false, warn: `TTN saqlandi, lekin reys yuklanmadi (skladdan chiqmadi): ${r.error}` };
  return { loaded: r.changed };
}

/** Ko'chadan chaqirilgan haydovchining lavozimi — haydovchi lavozimlari ro'yxatiga kirmaydi (ECO, tabel, oylik). */
export const EXTERNAL_DRIVER_POSITION = "Ko'chadan haydovchi";
const normPlate = (v: string) => v.toUpperCase().replace(/\s+/g, "");

/**
 * Ko'chadan chaqirilgan mashina va haydovchini yozadi (raqam / telefon bo'yicha avvalgisi qayta ishlatiladi).
 * Ikkalasi ham `external` va `isActive: false` — park, kadr, oylik va ECO ro'yxatlariga kirmaydi.
 */
async function upsertExternalCar(ext: ExternalCar, phone: string, userId: string): Promise<{ vehicleId: string; driverId: string }> {
  const plate = normPlate(ext.plate);
  const capacityUnit = ext.type === "MIXER" ? "M3" : "TON";
  const car = { type: ext.type, capacityM3: ext.capacity, capacityUnit } as const;
  const known = (await db.vehicle.findMany({ where: { external: true }, select: { id: true, plate: true, hiddenAt: true } })).find((x) => normPlate(x.plate) === plate);
  // Ro'yxatdan olingan mashina qayta chaqirilsa — yana ro'yxatga qaytadi
  const vehicle = known
    ? await db.vehicle.update({ where: { id: known.id }, data: { ...car, hiddenAt: null } })
    : await db.vehicle.upsert({ where: { plate }, create: { plate, ...car, external: true, isActive: false, note: "Ko'chadan chaqirilgan" }, update: car });
  if (!known) await audit(db, userId, "CREATE", "Vehicle", vehicle.id, undefined, vehicle);
  else if (known.hiddenAt) await audit(db, userId, "UPDATE", "Vehicle", vehicle.id, { hiddenAt: known.hiddenAt }, { hiddenAt: null, note: "Ko'chadan mashina qayta chaqirildi — ro'yxatga qaytdi" });
  const fullName = ext.driverName.trim();
  const prev = (await db.employee.findMany({ where: { external: true }, select: { id: true, phone: true } })).find((e) => normalizePhone(e.phone) === phone);
  const driver = prev
    ? await db.employee.update({ where: { id: prev.id }, data: { fullName, vehicleId: vehicle.id } })
    : await db.employee.create({ data: { fullName, phone, position: EXTERNAL_DRIVER_POSITION, external: true, isActive: false, vehicleId: vehicle.id, note: "Ko'chadan chaqirilgan mashina haydovchisi" } });
  if (!prev) await audit(db, userId, "CREATE", "Employee", driver.id, undefined, driver);
  return { vehicleId: vehicle.id, driverId: driver.id };
}

/**
 * Ko'chadan mashinani «Yangi reys» ro'yxatidan olish. Bazadan o'chirilmaydi: reyslari, nakladnoy va reys haqi
 * unga bog'liq — faqat `hiddenAt` qo'yiladi. Qayta bosilsa (allaqachon olingan) — xatosiz o'tadi.
 */
export async function hideExternalCar(id: string, userId: string): Promise<void> {
  const at = new Date();
  const n = await db.vehicle.updateMany({ where: { id, external: true, hiddenAt: null }, data: { hiddenAt: at } });
  if (n.count) {
    await audit(db, userId, "UPDATE", "Vehicle", id, { hiddenAt: null }, { hiddenAt: at, note: "Ko'chadan mashina ro'yxatdan olindi" });
    return;
  }
  const v = await db.vehicle.findUnique({ where: { id }, select: { external: true } });
  if (!v?.external) throw new Error("Ko'chadan chaqirilgan mashina topilmadi");
}

/** Zayavka tekshiruvi uchun: reyslar id bilan — tahrirda reysning o'zi qoldiqdan chiqariladi (`withoutTrip`). */
const CHECK_INCLUDE = { ...READINESS_INCLUDE, trips: { select: { id: true, productId: true, vehicle: { select: { type: true } }, ...READINESS_INCLUDE.trips.select } } } as const;

/** Tahrirlanayotgan reysning miqdori zayavka qoldig'iga qaytarib hisoblanadi — o'zi bilan solishtirilmasin. */
function withoutTrip<T extends { trips: { id: string }[] }>(o: T, tripId?: string): T {
  return tripId ? { ...o, trips: o.trips.filter((x) => x.id !== tripId) } : o;
}

/** Tekshiruvdan o'tgan reys ma'lumoti — yozish va bildirishnoma uchun kerakli qismlar. */
type CheckedTrip = {
  line: TripLine; mixed: boolean; plate: string; deliveryAddress: string;
  ext: ExternalCar | null; extPhone: string;
  driverName: string; driverPhone: string | null; driverReason: string | null; bru: string | null; bruId: string | null;
};

/**
 * Reys ma'lumotlari qoidalari — «Yangi reys» (`createTrip`) ham, rejadagi reys tahriri (`updatePlannedTrip`) ham shu yerdan:
 * zayavka holati va tayyor qoldig'i, (yangi reysda) bosh to'lov, ko'chadan mashina ma'lumoti, texnika (faol, ta'mirda emas,
 * turi mahsulotga mos, sig'imi), hujjat muddatlari, haydovchi (lavozimi, guvohnomasi, boshqa haydovchi sababi), BRU.
 * `exceptTripId` — tahrirlanayotgan reys: uning miqdori qoldiqqa qaytarib hisoblanadi.
 */
async function checkTrip(input: NewTripInput, opts: { exceptTripId?: string; prepay?: boolean } = {}): Promise<CheckedTrip> {
  if (!(input.qtyM3 > 0)) throw new Error("Miqdor 0 dan katta bo'lsin");
  // Noto'g'ri sana (qo'lda yozilgan "2026-13-40") bazaga Invalid Date bo'lib borib, Prisma matni chiqardi
  if (input.plannedAt && !Number.isFinite(input.plannedAt.getTime())) throw new Error("Rejadagi vaqt noto'g'ri");
  const o = await db.order.findUnique({ where: { id: input.orderId }, include: CHECK_INCLUDE });
  if (!o || !["CONFIRMED", "IN_PRODUCTION"].includes(o.status)) throw new Error("Zayavka tasdiqlanmagan yoki yopilgan");

  // Faqat brigada tayyorlab bergani jo'natiladi — qolgani hali sexda
  const notReady = readinessError(orderReadiness(withoutTrip(o, opts.exceptTripId)), input.qtyM3);
  if (notReady) throw new Error(notReady);
  // Naqd to'lovli zayavka: bosh to'lov kassaga tushmaguncha reys ochilmaydi (tahrirda so'ralmaydi — yuklashda baribir tekshiriladi)
  if (opts.prepay) {
    const unpaid = await prepayShortError(db, input.orderId);
    if (unpaid) throw new Error(unpaid);
  }

  const ext = input.external ?? null;
  let extPhone = "";
  let v: { plate: string; type: string; capacityM3: number | null; inspectionUntil?: Date | null; insuranceUntil?: Date | null };
  if (ext) {
    // Ko'chadan mashina: hujjat muddati va lavozim tekshirilmaydi (ma'lumoti bizda yo'q), faqat to'liq yozilgani
    if (!normPlate(ext.plate)) throw new Error("Ko'chadan mashina: davlat raqamini kiriting");
    if (ext.driverName.trim().length < 3) throw new Error("Ko'chadan mashina: haydovchining ism-familiyasini kiriting");
    extPhone = normalizePhone(ext.driverPhone) ?? "";
    if (!extPhone) throw new Error("Ko'chadan mashina: haydovchi telefoni +998 XX XXX XX XX ko'rinishida bo'lsin");
    if (ext.capacity != null && !(ext.capacity > 0)) throw new Error("Ko'chadan mashina: sig'imi 0 dan katta bo'lsin");
    const own = (await db.vehicle.findMany({ where: { external: false }, select: { plate: true } })).find((x) => normPlate(x.plate) === normPlate(ext.plate));
    if (own) throw new Error(`${own.plate} — o'z transportimiz. «Ko'chadan mashina» belgisini olib, ro'yxatdan tanlang`);
    v = { plate: normPlate(ext.plate), type: ext.type, capacityM3: ext.type === "MIXER" ? ext.capacity : null };
  } else {
    const own = await db.vehicle.findUnique({ where: { id: input.vehicleId } });
    if (!own || !own.isActive) throw new Error("Texnika topilmadi yoki nofaol");
    if (own.status === "REPAIR") throw new Error(`${own.plate} ta'mirda — boshqa transport tanlang`);
    v = { ...own, capacityM3: own.capacityM3 != null ? Number(own.capacityM3) : null };
  }
  if (v.type === "PUMP") throw new Error("Nasos yuk tashimaydi — mikser yoki yuk mashina tanlang");
  // Beton faqat mikserda ketadi; dona mahsulot (plita, blok) — mikser bo'lmagan texnikada. Sig'im (m³) faqat mikserga tegishli.
  const items = o.items;
  const concrete = items.some((i) => i.product.unit === "m3");
  const piece = items.some((i) => i.product.unit !== "m3");
  if (concrete && !piece && v.type !== "MIXER") throw new Error("Beton zayavkasi — mikser tanlang (beton faqat mikserda tashiladi)");
  if (piece && !concrete && v.type === "MIXER") throw new Error("Dona mahsulot (plita, blok) mikserda ketmaydi — yuk mashina tanlang");
  // Reys qaysi qatorni tashishi texnika turidan aniqlanadi (aralash zayavka: beton → mikser, dona → yuk mashina)
  const line = tripLine(items, v.type, input.productId);
  if ("error" in line) throw new Error(line.error);
  if (line.unit === "m3" && v.type !== "MIXER") throw new Error("Beton (m³) faqat mikserda tashiladi — mikser tanlang");
  if (line.unit !== "m3" && v.type === "MIXER") throw new Error(`${line.name ?? "Dona mahsulot"} mikserda ketmaydi — yuk mashina tanlang`);
  if (v.type === "MIXER" && v.capacityM3 && input.qtyM3 > Number(v.capacityM3)) throw new Error(`Mikser sig'imi ${v.capacityM3} m³`);

  // Hujjat muddatlari: muddati o'tgan texnika/haydovchi yo'lga chiqarilmaydi (jarima, sug'urtasiz avariya)
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const expired = (x: Date | null | undefined) => !!x && x < today;
  const dmy = (x: Date) => x.toLocaleDateString("ru-RU");
  if (expired(v.inspectionUntil)) throw new Error(`${v.plate}: texnik ko'rik muddati o'tgan (${dmy(v.inspectionUntil!)}) — Transport kartasida yangilang`);
  if (expired(v.insuranceUntil)) throw new Error(`${v.plate}: sug'urta muddati o'tgan (${dmy(v.insuranceUntil!)}) — Transport kartasida yangilang`);

  let driverReason: string | null = null;
  let driverName = ext ? ext.driverName.trim() : "";
  let driverPhone: string | null = ext ? extPhone : null;
  if (!ext) {
    const d = await db.employee.findUnique({ where: { id: input.driverId } });
    if (!d || !d.isActive) throw new Error("Haydovchi topilmadi yoki nofaol");
    const driverNames = (await driverPositionNames()).map((n) => n.trim().toLowerCase());
    if (!driverNames.includes(d.position.trim().toLowerCase())) throw new Error(`${d.fullName} haydovchi lavozimida emas (${d.position}) — Otdel kadrda lavozimini tekshiring`);
    if (expired(d.licenseExpiry)) throw new Error(`${d.fullName}: haydovchilik guvohnomasi muddati o'tgan (${dmy(d.licenseExpiry!)}) — haydovchi kartasida yangilang`);
    // Texnikaning o'z haydovchisi bor, lekin boshqasi berilyapti (asosiy haydovchi kasal, dam olishda...) — logist
    // sababini yozadi, u reysda va AuditLog'da qoladi. Haydovchisi biriktirilmagan texnikada sabab so'ralmaydi
    if (d.vehicleId !== input.vehicleId && await db.employee.count({ where: { vehicleId: input.vehicleId, isActive: true } })) {
      driverReason = input.driverReason?.trim().slice(0, 200) || null;
      if (!driverReason || driverReason.length < 3) throw new Error(`${d.fullName} ${v.plate} ga biriktirilmagan — boshqa haydovchi berish sababini yozing`);
    }
    driverName = d.fullName;
    driverPhone = normalizePhone(d.phone);
  }

  const mixed = new Set(items.map((i) => i.productId)).size > 1;
  // BRU faqat betonga tegishli (dona mahsulot sex/hovlidan chiqadi). Tanlanmasa — zayavkadagi beton qatorining BRU si.
  // `input.bru` — BRU brigadasi id si yoki nomi; ro'yxatda yo'q nom (eski) matn bo'lib qoladi, BRU varag'iga tushmaydi
  let bru: string | null = null, bruId: string | null = null;
  if (line.unit === "m3") {
    const raw = input.bru?.trim().slice(0, 80) || "";
    const own = items.find((i) => i.productId === line.productId && i.bruId)?.bruId ?? null;
    const b = raw
      ? await db.brigade.findFirst({ where: { isBru: true, OR: [{ id: raw }, { name: { equals: raw, mode: "insensitive" } }] }, select: { id: true, name: true } })
      : own ? await db.brigade.findUnique({ where: { id: own }, select: { id: true, name: true } }) : null;
    bru = b?.name ?? (raw || null);
    bruId = b?.id ?? null;
  }
  return { line, mixed, plate: v.plate, deliveryAddress: o.deliveryAddress, ext, extPhone, driverName, driverPhone, driverReason, bru, bruId };
}

/**
 * Tranzaksiya ichida, zayavka qatori qulfi ostida qoldiq qayta tekshiriladi: ikki dispetcher bir vaqtda oxirgi 8 m³ ga
 * reys ochsa (yoki tahrirda miqdorni oshirsa) — ikkinchisi to'xtaydi. `exceptTripId` — tahrirlanayotgan reys.
 */
async function recheckLeft(tx: Prisma.TransactionClient, orderId: string, qty: number, c: Pick<CheckedTrip, "line" | "mixed">, exceptTripId?: string) {
  await tx.$executeRaw`SELECT 1 FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
  const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: CHECK_INCLUDE });
  const again = readinessError(orderReadiness(withoutTrip(fresh, exceptTripId)), qty);
  if (again) throw new Error(again);
  if (!c.mixed) return;
  // Bir nechta mahsulotli zayavka: umumiy qoldiq yetsa ham shu mahsulotning tayyor qoldig'idan oshib ketmasin
  const mine = orderLines(withoutTrip(fresh, exceptTripId)).filter((l) => l.productId === c.line.productId);
  const left = r3(mine.reduce((s, l) => s + l.available, 0));
  if (qty > left + 0.001) {
    const rest = r3(mine.reduce((s, l) => s + l.qty - l.shipped, 0));
    const u = unitLabel(c.line.unit), name = c.line.name ?? "Bu mahsulot";
    throw new Error(rest <= 0.001 ? `${name} to'liq jo'natilgan` : left > 0.001 ? `${name} bo'yicha faqat ${left} ${u} tayyor` : `${name} hali tayyor emas — brigada tasdiqini kuting`);
  }
}

/** Haydovchiga boradigan reys qisqachasi: miqdor, (aralashda) mahsulot, mashina, manzil. */
const tripBody = (qty: number, c: CheckedTrip) => `${qty} ${unitLabel(c.line.unit)}${c.mixed && c.line.name ? ` ${c.line.name}` : ""} · ${c.plate} · ${c.deliveryAddress}`;

/**
 * Reys (nakladnoy) ochish — veb "Yangi reys" formasi ham, mobil ilova ham shu yerdan.
 * Tekshiruvlar (`checkTrip`): zayavka tasdiqlanganmi, qoldiq yetadimi, mikser sig'imi oshmaydimi.
 * ECO'ga yuborish chaqiruvchida (u yerda kutish/kutmaslik farq qiladi).
 */
export async function createTrip(input: NewTripInput, userId: string): Promise<{ id: string; deliveryNoteNo: string; unpaid: { short: string; reason: string } | null; loaded?: boolean; warn?: string }> {
  if ((input.ttn?.trim().length ?? 0) > 40) throw new Error("TTN ko'pi bilan 40 belgi");
  const ttn = cleanTtn(input.ttn);
  const unpaidReason = input.unpaidReason?.trim() || null;
  const c = await checkTrip(input, { prepay: !unpaidReason });
  // Ko'chadan mashina hamma tekshiruvdan o'tgandan keyin yoziladi; reys tranzaksiyasi yiqilsa ham qoladi —
  // keyingi safar raqami/telefoni bo'yicha qayta ishlatiladi
  const ids = c.ext ? await upsertExternalCar(c.ext, c.extPhone, userId) : { vehicleId: input.vehicleId, driverId: input.driverId };

  const created = await db.$transaction(async (tx) => {
    // Qoldiq qulf ostida qayta tekshiriladi: ikki dispetcher bir vaqtda oxirgi 8 m³ ga reys ochsa, ikkinchisi to'xtaydi
    await recheckLeft(tx, input.orderId, input.qtyM3, c);
    const unpaidNow = await prepayShortError(tx, input.orderId);
    if (unpaidNow && !unpaidReason) throw new Error(unpaidNow);
    const taken = ttn ? await ttnTaken(tx, ttn) : null;
    if (taken) throw new Error(taken);
    const t = await tx.trip.create({
      data: {
        deliveryNoteNo: await nextNo(tx, "trip", "N"), ttn, orderId: input.orderId, vehicleId: ids.vehicleId, driverId: ids.driverId, productId: c.line.productId, qtyM3: input.qtyM3, note: input.note ?? undefined, plannedAt: input.plannedAt ?? undefined, bru: c.bru, bruId: c.bruId, driverReason: c.driverReason,
        // Avans yetarli bo'lsa sabab yozilmaydi — reys oddiy reys bo'lib qoladi
        unpaidReason: unpaidNow ? unpaidReason!.slice(0, 500) : null,
        // QR havolasidagi kalit: raqam ketma-ket, kalitsiz ochiq sahifadan mijozlar ro'yxatini yig'ib bo'lmasin
        verifyToken: randomBytes(18).toString("base64url"),
      },
    });
    await audit(tx, userId, "CREATE", "Trip", t.id, undefined, { ...t, verifyToken: undefined, ...(unpaidNow ? { prepayShort: unpaidNow } : {}) });
    return { id: t.id, deliveryNoteNo: t.deliveryNoteNo, createdAt: t.createdAt, unpaid: unpaidNow && t.unpaidReason ? { short: unpaidNow, reason: t.unpaidReason } : null };
  });
  // Pul nazorati chetlab o'tildi — direktor darhol bilsin
  if (created.unpaid) {
    const u = created.unpaid;
    notifyAfter(() => notifyRoles(["DIRECTOR"], {
      type: "TRIP_UNPAID",
      title: `Bosh to'lovsiz reys — ${dateTime(created.createdAt)}`,
      body: `${u.short.replace(/ — qolgan .*$/, "")}. Sabab: ${u.reason}`,
      link: { key: "trips", id: created.id },
    }, { except: userId }));
  }

  // Haydovchi reys biriktirilganini BILISHI kerak — u ro'yxatni kutib o'tirmaydi,
  // mashinada yoki hovlida bo'ladi. Shu sababli bu eng muhim bildirishnoma. Ko'chadan haydovchida ilova yo'q
  if (!c.ext) notifyAfter(() => notifyEmployees([input.driverId], {
    type: "TRIP_ASSIGNED",
    title: `Yangi reys — ${dateTime(created.createdAt)}`,
    body: tripBody(input.qtyM3, c),
    link: { key: "trips", id: created.id },
  }));
  await syncOrderDelivery(input.orderId, userId);
  // TTN bilan ochilgan reys — darhol yuklanadi (`loadOnTtn`); yuklanmasa reys rejada qoladi, sababi `warn` da
  return ttn ? { ...created, ...(await loadOnTtn(created.id, userId)) } : created;
}

// ───────────────────────── Rejadagi reysni tahrirlash ─────────────────────────

/** Rejadagi reys tahriri: zayavka, nakladnoy raqami va TTN o'zgarmaydi (TTN — reys sahifasidagi alohida forma). */
export type TripEditInput = Omit<NewTripInput, "orderId" | "ttn">;

/**
 * ECO reysni faqat haydovchi qabul qilguncha yangilaydi (ECO `upsertTrip`: ASSIGNED / DECLINED) — keyin ilovada
 * eski ma'lumot qoladi. Tahrir formasi ham, server ham shu ro'yxatga qaraydi.
 */
export const ECO_EDITABLE: readonly string[] = ["ASSIGNED", "DECLINED"];

/** Tahrirda qiymat o'zgardimi. Vaqt daqiqa aniqligida — forma soniyasiz qaytaradi (mobil ochgan reysda soniya bo'lishi mumkin). */
const sameVal = (a: unknown, b: unknown) => {
  const v = (x: unknown) => (x instanceof Date ? Math.floor(x.getTime() / 60_000) : x ?? null);
  return v(a) === v(b);
};

/**
 * Rejadagi (hali yuklanmagan) reysni tahrirlash: texnika, haydovchi (boshqa haydovchi sababi bilan), miqdor, rejadagi vaqt,
 * BRU, izoh. Qoidalar «Yangi reys» bilan bir xil (`checkTrip`), reysning o'z miqdori qoldiqqa qaytarib hisoblanadi.
 * Holat shartli `updateMany` bilan: shu payt «Yuklandi» bosilgan bo'lsa tahrir yozilmaydi (chiqim eski miqdorda bo'lardi).
 *
 * Haydovchi ilovasi (ECO): reys u yerga yuborilgan bo'lsa, ilovaga boradigan maydonlar (texnika, haydovchi, miqdor, vaqt,
 * izoh) faqat haydovchi hali qabul qilmagan reysda o'zgaradi (`ECO_EDITABLE`); ko'chadan mashinaga o'tkazilmaydi
 * (ECO'dagi reys eski haydovchida qolib ketardi). ECO'ga qayta yuborish chaqiruvchida (`pushTripToEco`).
 */
export async function updatePlannedTrip(id: string, input: TripEditInput, userId: string): Promise<{ changed: boolean; orderId: string; external: boolean }> {
  const t = await db.trip.findUnique({ where: { id }, include: { vehicle: { select: { plate: true, external: true } }, driver: { select: { fullName: true } } } });
  if (!t) throw new Error("Reys topilmadi");
  if (t.status !== "PLANNED") throw new Error(t.status === "CANCELLED" ? "Reys bekor qilingan" : "Reys yuklangan — faqat rejalashtirilgan reys tahrirlanadi");
  // Mahsulot formadan kelmasa (mobil tahrir) — reysdagisi qoladi
  const c = await checkTrip({ ...input, orderId: t.orderId, productId: input.productId ?? t.productId }, { exceptTripId: id });

  const plannedAt = input.plannedAt ?? null;
  const note = input.note?.trim() || null;
  const qtyM3 = r3(input.qtyM3);
  const ecoSent = ecoEnabled() && !!t.ecoDeliveryId && !t.vehicle.external;
  if (ecoSent) {
    if (c.ext) throw new Error("Reys haydovchi ilovasiga (ECO) yuborilgan — ko'chadan mashinaga o'tkazib bo'lmaydi. Reysni o'chirib, ko'chadan mashina bilan yangisini oching");
    const ecoChange = t.vehicleId !== input.vehicleId || t.driverId !== input.driverId || !sameVal(Number(t.qtyM3), qtyM3) || !sameVal(t.plannedAt, plannedAt) || !sameVal(t.note, note);
    if (ecoChange && t.ecoStatus && !ECO_EDITABLE.includes(t.ecoStatus)) {
      throw new Error(`Haydovchi ilovasida reys «${ecoLabel(t.ecoStatus)?.label ?? t.ecoStatus}» — u yerdagi reys endi o'zgarmaydi. Bu reysda faqat BRU ni o'zgartirish mumkin; boshqasi uchun reysni o'chirib, yangisini oching`);
    }
    // ECO haydovchini telefon bo'yicha topadi: raqamsiz haydovchi berilsa, ilovadagi reys eski haydovchida qolib ketadi
    if (t.driverId !== input.driverId && !c.driverPhone) throw new Error(`${c.driverName}: telefon raqami yo'q — reys haydovchi ilovasida eski haydovchida qolib ketadi. Avval Xodimlar sahifasida +998… raqamini kiriting`);
  }

  // Ko'chadan mashina hamma tekshiruvdan keyin yoziladi (yangi reysdagi kabi, raqami/telefoni bo'yicha avvalgisi)
  const ids = c.ext ? await upsertExternalCar(c.ext, c.extPhone, userId) : { vehicleId: input.vehicleId, driverId: input.driverId };
  const data = { vehicleId: ids.vehicleId, driverId: ids.driverId, productId: c.line.productId, qtyM3, plannedAt, bru: c.bru, bruId: c.bruId, driverReason: c.driverReason, note };
  const before = { vehicleId: t.vehicleId, driverId: t.driverId, productId: t.productId, qtyM3: Number(t.qtyM3), plannedAt: t.plannedAt, bru: t.bru, bruId: t.bruId, driverReason: t.driverReason, note: t.note };
  const keys = (Object.keys(data) as (keyof typeof data)[]).filter((k) => !sameVal(before[k], data[k]));
  if (!keys.length) return { changed: false, orderId: t.orderId, external: !!c.ext };
  const vehicleChanged = keys.includes("vehicleId"), driverChanged = keys.includes("driverId");
  // Audit: faqat o'zgargan maydonlar; texnika/haydovchi nomi bilan — tarixda id emas, raqam va ism ko'rinsin
  const pick = (o: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  const patch = pick(data) as Partial<typeof data>;
  const auditBefore = { ...pick(before), ...(vehicleChanged ? { vehicle: t.vehicle.plate } : {}), ...(driverChanged ? { driver: t.driver.fullName } : {}) };
  const auditAfter = { ...pick(data), ...(vehicleChanged ? { vehicle: c.plate } : {}), ...(driverChanged ? { driver: c.driverName } : {}) };

  await db.$transaction(async (tx) => {
    await recheckLeft(tx, t.orderId, qtyM3, c, id);
    const r = await tx.trip.updateMany({ where: { id, status: "PLANNED" }, data: patch });
    if (r.count !== 1) throw new Error("Reys shu payt yuklandi yoki o'chirildi — sahifani yangilang");
    await audit(tx, userId, "UPDATE", "Trip", id, auditBefore, auditAfter);
  });

  // Yangi haydovchi reysni bilsin, eskisi zavodga kelib o'tirmasin. Ko'chadan haydovchida ilova yo'q
  if (!c.ext) notifyAfter(() => notifyEmployees([ids.driverId], {
    type: "TRIP_ASSIGNED",
    title: `${driverChanged ? "Yangi reys" : "Reys o'zgardi"} — ${dateTime(t.createdAt)}`,
    body: tripBody(qtyM3, c),
    link: { key: "trips", id },
  }));
  if (driverChanged && !t.vehicle.external) notifyAfter(() => notifyEmployees([t.driverId], {
    type: "TRIP_CANCELLED", title: `Reys sizdan olindi — ${dateTime(t.createdAt)}`, body: "Dispetcher reysni boshqa haydovchiga berdi",
  }));
  if (keys.includes("qtyM3")) await syncOrderDelivery(t.orderId, userId);
  return { changed: true, orderId: t.orderId, external: !!c.ext };
}

// ───────────────────────── Yuklashni bekor qilish (storno) ─────────────────────────

/** ECO holatlari: haydovchi zavoddan chiqib ketgan. */
const ECO_ON_ROAD: readonly string[] = ["EN_ROUTE", "ARRIVED", "UNLOADING", "COMPLETED", "DISPUTED"];

/** Yuklashni qaytarish rad etildi — xabari foydalanuvchiga boradi. */
class LoadRevertError extends Error {}

/**
 * Yuklashni bekor qilish (storno): yuklangan, hali yo'lga chiqmagan reys rejaga (PLANNED) qaytadi — keyin uni tahrirlash,
 * qayta yuklash yoki o'chirish mumkin. Yozuvlar o'chirilmaydi: reys bo'yicha hali qaytarilmagan sklad chiqimi (SHIPMENT,
 * refType "Trip") teskari yoziladi — o'sha sklad, o'sha brigada ombori, ishorasi teskari (`reverseMoves`, `lib/storno.ts`).
 * Yuklash betonga avtomatik zames yozgan bo'lsa (`pourConcrete`) — u ham storno qilinadi (`cancelBatchTx`: xomashyo
 * skladga qaytadi, beton qoldiqdan chiqadi). Hammasi bitta tranzaksiyada, sklad qulfi ostida; holat shartli `updateMany`
 * bilan — shu payt «Yo'lga chiqdim» bosilgan bo'lsa hech narsa yozilmaydi. Ruxsat (faqat direktor) va ECO — chaqiruvchida.
 */
export async function revertTripLoad(id: string, userId: string, reason: string): Promise<TripResult & { note?: string }> {
  const why = reason.trim().slice(0, 300);
  const t = await db.trip.findUnique({ where: { id }, select: { orderId: true, status: true, createdAt: true, departedAt: true, loadedAt: true, deliveryNoteNo: true, ttn: true, driverId: true, ecoStatus: true, vehicle: { select: { external: true } } } });
  if (!t) return { changed: false, orderId: "", error: "Reys topilmadi" };
  if (why.length < 3) return { changed: false, orderId: t.orderId, error: "Bekor qilish sababini yozing" };
  if (t.status !== "LOADED" || t.departedAt) {
    const error = t.status === "PLANNED" ? "Reys hali yuklanmagan" : t.status === "CANCELLED" ? "Reys bekor qilingan" : "Reys yo'lga chiqqan — yuklashni bekor qilib bo'lmaydi";
    return { changed: false, orderId: t.orderId, error };
  }
  // Haydovchi ilovasida reys yo'lda (ECO hodisasi ERP'ga yetmagan) — mashina zavoddan chiqib ketgan, chiqimni qaytarib bo'lmaydi
  if (t.ecoStatus && ECO_ON_ROAD.includes(t.ecoStatus)) {
    return { changed: false, orderId: t.orderId, error: `Haydovchi ilovasida reys «${ecoLabel(t.ecoStatus)?.label ?? t.ecoStatus}» — mashina yo'lga chiqqan, yuklashni bekor qilib bo'lmaydi. Avval «ECO'dan yangilash» ni bosing` };
  }
  const label = `Yuklash bekor qilindi (${t.deliveryNoteNo}): ${why}`;
  try {
    const done = await once(() => db.$transaction(async (tx) => {
      await lockStock(tx);
      claimed(await tx.trip.updateMany({ where: { id, status: "LOADED", departedAt: null }, data: { status: "PLANNED", loadedAt: null } }));
      // Reys bo'yicha hali qaytarilmagan harakatlar — sof qoldig'i (avval yuklash bekor qilinib, qayta yuklangan bo'lishi mumkin)
      const moves = await tx.stockMove.findMany({ where: { refType: "Trip", refId: id }, orderBy: { createdAt: "asc" } });
      const net = new Map<string, (typeof moves)[number] & { left: number }>();
      for (const m of moves) {
        const k = [m.type, m.warehouseId, m.materialId, m.productId, m.ownerBrigadeId, m.brigadeId, m.unitCost?.toString()].join("|");
        const cur = net.get(k);
        if (cur) cur.left += Number(m.qty); else net.set(k, { ...m, left: Number(m.qty) });
      }
      const open = [...net.values()].filter((m) => Math.abs(m.left) >= STOCK_EPS).map((m) => ({ ...m, qty: r3(m.left) }));
      // Yetkazilmagan reysda faqat yuklash chiqimi bo'ladi; boshqa harakat (qaytgan mahsulot) bo'lsa — qo'lda hal qilinadi
      if (open.some((m) => m.type !== "SHIPMENT" || m.qty > 0)) throw new LoadRevertError("Reysda yuklashdan boshqa sklad harakati bor — yuklashni avtomatik bekor qilib bo'lmaydi, sklad bilan hal qiling");
      await reverseMoves(tx, open, "Trip", id, label, userId);
      // Yuklash paytida betonga yozilgan avtomatik zames — xomashyo skladga qaytadi, beton qoldiqdan chiqadi
      const batches = await tx.productionBatch.findMany({ where: { orderId: t.orderId, note: autoBatchNote(t.deliveryNoteNo), cancelledAt: null }, select: { id: true, batchNo: true } });
      for (const b of batches) await cancelBatchTx(tx, b.id, label, userId);
      // Shu reys sababli chiqimi qaytarilgan reestr qatorlari — reys endi yuklanmagan, qator skladdan qayta chiqadi
      if (t.loadedAt) await resyncRealizationByTtn(tx, [t.ttn, t.deliveryNoteNo], t.loadedAt, userId);
      await audit(tx, userId, "STATUS_CHANGE", "Trip", id, { status: "LOADED", loadedAt: t.loadedAt }, { status: "PLANNED", note: label, reason: why, reversedMoves: open.length, batches: batches.map((b) => b.batchNo) });
      return { moves: open.length, batches: batches.map((b) => b.batchNo) };
    }));
    if (!done) return { changed: false, orderId: t.orderId, error: "Reys shu payt yo'lga chiqdi yoki o'zgardi — sahifani yangilang" };
    // Haydovchi mashinani yuklangan deb o'ylab yo'lga chiqmasin
    if (!t.vehicle.external) notifyAfter(() => notifyEmployees([t.driverId], {
      type: "TRIP_CANCELLED", title: `Yuklash bekor qilindi — ${dateTime(t.createdAt)}`, body: `Sabab: ${why}. Reys rejaga qaytdi — dispetcher bilan bog'laning`, link: { key: "trips", id },
    }));
    const batchNote = done.batches.length ? `, ${done.batches.length > 1 ? `${done.batches.length} ta ` : ""}zames storno qilindi` : "";
    return { changed: true, orderId: t.orderId, note: `Yuklash bekor qilindi: ${done.moves} ta sklad harakati teskari yozildi${batchNote}. Reys rejaga qaytdi` };
  } catch (e) {
    if (e instanceof LoadRevertError || isStornoError(e)) return { changed: false, orderId: t.orderId, error: (e as Error).message };
    throw e;
  }
}
