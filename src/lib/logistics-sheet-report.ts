import { db } from "@/lib/db";
import { driverLedger, NO_VEHICLE, NO_VEHICLE_PLATE, type LedgerRow } from "@/lib/driver-ledger";
import { avgMin, logisticsReport, onTimePct, type ReportRow } from "@/lib/logistics-report";

/**
 * Logistika → Hisobotlar: kun, transport, haydovchi va obyekt kesimi — Hisob varag'i (`driverLedger`) bilan bitta manba.
 *
 * Ishning ko'pi tizimda reys (`Trip`) bo'lib ochilmaydi: dispetcher qo'lda yozadi yoki Realizatsiyadan tushadi
 * (`LogisticsEntry`), xarajatning ko'pi — kassadagi transport chiqimi. Faqat `Trip` / `FuelLog` / `TransportExpense` dan
 * yig'ilganda bular hisobga kirmay, kataklar bo'sh chiqardi (2026-12-23). Reys — yetkazilgani, yetkazilgan sanasi bo'yicha.
 *
 * Vaqt ko'rsatkichlari (o'z vaqtida, o'rtacha yetkazish, band vaqt, muammo) faqat tizimdagi reysda o'lchanadi —
 * `logisticsReport` dan; o'lchanmagani null.
 */
export type SheetSum = {
  trips: number; m3: number; pieces: number; km: number;
  /** Quyilgan yoqilg'i: dizel/benzin — l, metan/propan — m³ */
  liters: number; gas: number;
  revenue: number; fuel: number; pay: number; repair: number; other: number; cost: number; profit: number;
};
export type SheetTiming = { onTime: number | null; late: number; avg: number | null; issues: number };
type Row = SheetSum & SheetTiming;

const sum0 = (): SheetSum => ({ trips: 0, m3: 0, pieces: 0, km: 0, liters: 0, gas: 0, revenue: 0, fuel: 0, pay: 0, repair: 0, other: 0, cost: 0, profit: 0 });
const timing = (r: ReportRow | undefined): SheetTiming => ({ onTime: r ? onTimePct(r) : null, late: r?.late ?? 0, avg: r ? avgMin(r) : null, issues: r?.issues ?? 0 });
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const nameKey = (s: string) => s.toLowerCase().replace(/[‘’ʻʼ`']/g, "").replace(/\s+/g, " ").trim();

const QTY = String.raw`(?<![\p{L}\d.,-])(\d{1,3}(?:[ \u00a0]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)\s*`;
const M3_RE = new RegExp(`${QTY}(?:m³|m3|м³|м3|kub|куб)`, "giu"), PCS_RE = new RegExp(`${QTY}(?:dona|дона|шт)`, "giu");

/**
 * Qo'lda qatordagi yuk hajmi — «Yuk» matnidan: «M-250 10 m³», «FBS 24 · 120 dona; Beton M200 · 6 m³».
 * Miqdor «·» dan keyin yozilgan bo'lsa faqat o'sha qismi o'qiladi (mahsulot nomidagi raqam hajm bo'lib ketmasin).
 */
export function cargoQty(text: string): { m3: number; pieces: number } {
  const out = { m3: 0, pieces: 0 };
  const read = (s: string, re: RegExp) => [...s.matchAll(re)].reduce((a, x) => a + Number(x[1]!.replace(/[ \u00a0]/g, "").replace(",", ".")), 0);
  for (const part of text.split(";")) {
    const s = part.slice(part.lastIndexOf("·") + 1);
    out.m3 += read(s, M3_RE); out.pieces += read(s, PCS_RE);
  }
  return out;
}

export async function logisticsSheetReport(from: Date, to: Date) {
  const [ledger, timed, fuelLogs, vehicles] = await Promise.all([
    driverLedger(from, to),
    logisticsReport(from, to),
    db.fuelLog.findMany({ where: { date: { gte: from, lt: to }, cancelledAt: null }, select: { date: true, vehicleId: true, fuelType: true, liters: true } }),
    db.vehicle.findMany({ select: { id: true, plate: true, type: true, isActive: true } }),
  ]);
  const rows = ledger.rows;
  const tripIds = rows.filter((r) => r.kind === "trip").map((r) => r.id), realIds = rows.flatMap((r) => (r.realId ? [r.realId] : []));
  const [trips, reals] = await Promise.all([
    tripIds.length ? db.trip.findMany({
      where: { id: { in: tripIds } },
      select: { id: true, qtyM3: true, order: { select: { siteId: true, deliveryAddress: true, customer: { select: { name: true } }, site: { select: { name: true } }, items: { select: { product: { select: { unit: true } } } } } } },
    }) : [],
    realIds.length ? db.realizationEntry.findMany({ where: { id: { in: realIds } }, select: { id: true, customerName: true } }) : [],
  ]);
  const tripOf = new Map(trips.map((t) => [t.id, t])), customerOf = new Map(reals.map((x) => [x.id, x.customerName]));

  const volume = (r: LedgerRow) => {
    const t = tripOf.get(r.id);
    if (!t) return cargoQty(r.cargo);
    const n = Number(t.qtyM3);
    return t.order.items.every((i) => i.product.unit === "m3") ? { m3: n, pieces: 0 } : { m3: 0, pieces: n };
  };
  const add = (s: SheetSum, r: LedgerRow, v: { m3: number; pieces: number }) => {
    s.trips += r.trips; s.m3 += v.m3; s.pieces += v.pieces; s.km += r.km;
    s.revenue += r.revenue; s.fuel += r.fuelCost + r.fuelOpen; s.pay += r.pay; s.repair += r.repair + r.parts;
    s.other += r.vulc + r.other + r.extCost - r.fuelOpen; s.cost += r.total; s.profit += r.profit;
  };

  const total = sum0();
  const days = new Map<string, SheetSum>();
  const cars = new Map<string, SheetSum & { days: Set<string> }>();
  const drivers = new Map<string, SheetSum & { name: string; days: Set<string> }>();
  const sites = new Map<string, SheetSum & { name: string; customer: string }>();
  const get = <T,>(m: Map<string, T>, k: string, make: () => T): T => { let x = m.get(k); if (!x) m.set(k, (x = make())); return x; };

  // Obyekt nomi → id: qo'lda qator shu nom bilan yozilgan bo'lsa reyslar bilan bitta qatorga tushsin
  const siteByName = new Map<string, string>();
  for (const t of trips) if (t.order.siteId && t.order.site) siteByName.set(nameKey(t.order.site.name), t.order.siteId);

  for (const v of vehicles) if (v.isActive) cars.set(v.id, { ...sum0(), days: new Set() });
  for (const r of rows) {
    const vol = volume(r), day = isoDay(r.at);
    add(total, r, vol);
    add(get(days, day, sum0), r, vol);
    const car = get(cars, r.vehicleId, () => ({ ...sum0(), days: new Set<string>() }));
    add(car, r, vol);
    if (r.kind === "cost") continue; // reyssiz xarajat — haydovchi va obyektga tegishli emas
    car.days.add(day);
    const d = get(drivers, r.driverId ?? "", () => ({ ...sum0(), name: r.driver ?? "Haydovchi yozilmagan", days: new Set<string>() }));
    add(d, r, vol); d.days.add(day);
    const o = tripOf.get(r.id)?.order;
    const name = o ? o.site?.name ?? o.deliveryAddress : r.dropoff;
    const key = o ? o.siteId ?? `addr:${o.deliveryAddress}` : siteByName.get(nameKey(name)) ?? `name:${nameKey(name)}`;
    const customer = o?.customer.name ?? (r.realId ? customerOf.get(r.realId) ?? "" : "");
    const s = get(sites, key, () => ({ ...sum0(), name, customer: "" }));
    if (!s.customer && nameKey(customer) !== nameKey(name)) s.customer = customer;
    add(s, r, vol);
  }
  for (const f of fuelLogs) {
    const n = Number(f.liters), k = f.fuelType === "METHANE" || f.fuelType === "PROPANE" ? "gas" : "liters";
    total[k] += n;
    get(days, isoDay(f.date), sum0)[k] += n;
    get(cars, f.vehicleId, () => ({ ...sum0(), days: new Set<string>() }))[k] += n;
  }

  const tDay = new Map(timed.byDay.map((x) => [x.day, x])), tCar = new Map(timed.byVehicle.map((x) => [x.id, x]));
  const tDrv = new Map(timed.byDriver.map((x) => [x.id, x])), tSite = new Map(timed.bySite.map((x) => [x.id, x]));
  const vById = new Map(vehicles.map((v) => [v.id, v]));
  const t = timed.total;
  return {
    workDays: timed.workDays,
    /** Tizimda ochilgan, hali yetkazilmagan reyslar (jamiga kirmaydi) */
    open: t.trips - t.delivered - t.cancelled,
    total: { ...total, ...timing(t) } as Row,
    byDay: [...days].sort((a, b) => a[0].localeCompare(b[0])).map(([day, s]) => ({ day, ...s, ...timing(tDay.get(day)) })),
    byVehicle: [...cars].map(([id, { days: worked, ...s }]) => ({
      id: id === NO_VEHICLE ? null : id, plate: vById.get(id)?.plate ?? NO_VEHICLE_PLATE, type: vById.get(id)?.type ?? null,
      ...s, ...timing(tCar.get(id)), days: worked.size, busyMin: tCar.get(id)?.busyMin ?? 0, utilization: tCar.get(id)?.utilization ?? 0,
    })).sort((a, b) => Number(!a.id) - Number(!b.id) || b.trips - a.trips || b.cost - a.cost || a.plate.localeCompare(b.plate)),
    byDriver: [...drivers].map(([id, { days: worked, ...s }]) => ({ id: id || null, ...s, ...timing(tDrv.get(id)), days: worked.size }))
      .sort((a, b) => Number(!a.id) - Number(!b.id) || b.trips - a.trips || a.name.localeCompare(b.name)),
    bySite: [...sites].map(([id, s]) => ({ id: /^(addr|name):/.test(id) ? null : id, key: id, ...s, ...timing(tSite.get(id)) }))
      .sort((a, b) => b.trips - a.trips || b.m3 + b.pieces - (a.m3 + a.pieces)),
  };
}
