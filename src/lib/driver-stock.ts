import { db } from "./db";
import { driverEmployees, mainDriverOf } from "./logistics";
import { notifyAfter, notifyRoles } from "./notify";
import { fmtNum } from "./format";
import { unitShort } from "./unit";
import type { TargetGroups } from "./issue-target";

export type DriverOpt = NonNullable<TargetGroups["drivers"]>[number];

/**
 * Skladdan haydovchiga va o'z transportimizga chiqim: «Kimga» ro'yxati va dispetcherga bildirishnoma.
 *
 *  · Sklad → «Yangi chiqim» → Kimga → «Haydovchilar»: kalit xodimniki ("e:<id>"), yozuv oddiy xodimga berish
 *    (`StockMove ISSUE`, `employeeId`) — sarf, qaytarish yo'q. Mashina raqami ro'yxatda faqat tanlash uchun.
 *  · «Avto zapchast» transportga ("v:<id>") — ham shunday sklad yozuvi, logistikaga xarajat emas (`lib/stock-issue.ts`).
 * Haydovchilar tabelidagi «Ombor» tabi olib tashlangan (2026-12-24) — berilgani sklad chiqimlari jurnalida.
 */

/** Mashina raqami: biriktirilgan texnika, bo'lmasa asosiy haydovchisi bo'lgan faol transport. */
async function driverPlates() {
  const vehicles = await db.vehicle.findMany({ where: { external: false }, select: { id: true, plate: true, mainDriverId: true, isActive: true } });
  const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
  const mainOf = new Map(vehicles.filter((v) => v.mainDriverId && v.isActive).map((v) => [v.mainDriverId!, v.plate]));
  return (d: { id: string; vehicleId: string | null }) => (d.vehicleId && plate.get(d.vehicleId)) || mainOf.get(d.id) || null;
}

/**
 * Mashina ↔ haydovchi — «Kimda nima bor» va oluvchi kartasi uchun: mashinaga berilgani asosiy haydovchisi (bo'lmasa birinchi
 * biriktirilgan) nomida ko'rinadi. Faqat o'z parkimiz.
 */
export async function driverVehicles() {
  const [vehicles, drivers, plateOf] = await Promise.all([
    db.vehicle.findMany({ where: { external: false }, orderBy: { plate: "asc" }, select: { id: true, plate: true, mainDriverId: true, drivers: { where: { isActive: true }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true } } } }),
    driverEmployees(), driverPlates(),
  ]);
  const driverIds = new Set(drivers.map((d) => d.id));
  return {
    plates: new Map(vehicles.map((v) => [v.id, v.plate])),
    driverOf: new Map(vehicles.flatMap((v) => { const d = mainDriverOf(v); return d ? [[v.id, d] as const] : []; })),
    /** Lavozimi haydovchi yoki mashina biriktirilgan */
    isDriver: (e: { id: string; vehicleId: string | null }) => driverIds.has(e.id) || !!plateOf(e),
    plateOf,
  };
}

const byPlate = (a: DriverOpt, b: DriverOpt) =>
  Number(!a.plate) - Number(!b.plate) || (a.plate ?? "").localeCompare(b.plate ?? "") || a.name.localeCompare(b.name);

/** «Kimga» ro'yxati uchun: faol, o'zimizning (ko'chadan emas) haydovchilar — mashina raqami bo'yicha, mashinasizlari oxirida. */
export async function driverTargets(): Promise<DriverOpt[]> {
  const [drivers, plateOf] = await Promise.all([driverEmployees({ activeOnly: true }), driverPlates()]);
  return drivers.filter((d) => !d.external).map((d) => ({ id: d.id, name: d.fullName, plate: plateOf(d) })).sort(byPlate);
}

/**
 * Bildirishnoma havolasi: id — "employees:<haydovchi>" yoki "vehicles:<transport>". Vebda haydovchi / transport
 * kartasi, ECO'da ham `/api/mobile/detail` id'dagi kalit bo'yicha haydovchi / transport kartasini ochadi.
 */
export const DRIVER_STOCK_LINK = "driver-stock";

const listText = (a: string[], max = 4) => a.slice(0, max).join(", ") + (a.length > max ? ` va yana ${a.length - max} ta` : "");

/**
 * Skladdan haydovchiga yoki o'z transportimizga chiqim yozilgach — dispetcherlarga xabar (ovozsiz): kimga, nima, qancha.
 * Chaqiruvchi (veb va mobil chiqim) yangi hujjatda chaqiradi; Excel jurnal importi (eski daftar) xabar bermaydi.
 */
export function notifyDriverIssue(ref: string, actorUserId: string): void {
  notifyAfter(async () => {
    const moves = await db.stockMove.findMany({
      where: { refType: "Issue", refId: ref, type: "ISSUE", OR: [{ employeeId: { not: null } }, { vehicleId: { not: null } }] },
      select: { employeeId: true, vehicleId: true, qty: true, material: { select: { name: true, unit: true } }, warehouse: { select: { name: true } } },
    });
    const first = moves[0];
    if (!first) return;
    let title: string, linkId: string;
    if (first.vehicleId) {
      const v = await db.vehicle.findUnique({ where: { id: first.vehicleId }, select: { plate: true, mainDriverId: true, drivers: { select: { id: true, fullName: true } } } });
      if (!v) return;
      const md = mainDriverOf(v);
      title = `Skladdan transportga: ${v.plate}${md ? ` · ${md.fullName}` : ""}`;
      linkId = `vehicles:${first.vehicleId}`;
    } else {
      const d = (await driverTargets()).find((x) => x.id === first.employeeId);
      if (!d) return; // oddiy xodim — dispetcherga tegishli emas
      title = `Skladdan haydovchiga: ${d.plate ? `${d.plate} · ` : ""}${d.name}`;
      linkId = `employees:${d.id}`;
    }
    const lines = moves.map((m) => `${m.material?.name ?? "?"} ${fmtNum(-Number(m.qty), 3)} ${unitShort(m.material?.unit ?? "")}`);
    await notifyRoles(["DISPATCHER"], {
      type: "DRIVER_STOCK",
      title,
      body: `${listText(lines)} — ${first.warehouse.name}`,
      link: { key: DRIVER_STOCK_LINK, id: linkId },
      channel: "oddiy",
    }, { except: actorUserId });
  });
}
