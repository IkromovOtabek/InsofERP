import { z } from "zod";
import { db } from "./db";
import { audit } from "./audit";
import { zOpt, zStr } from "./action";
import { setVehicleStatusRecord, type AdminResult } from "./logistics-admin";

/**
 * «Tex sozlik» — texnika holati varag'i (foydalanuvchining «avtomobillar texnik holati» Exceli ko'rinishida).
 *  · Park transporti (`Vehicle`: faol, ko'chadan emas) o'zi tushadi. Nosoz = `REPAIR`, sabab = `statusNote` — Transport
 *    sahifasi, reys ochish va dashbordlar ham shu holatga qaraydi. «Bekor turibdi» (`IDLE`) texnik jihatdan soz.
 *  · Parkda yo'q texnika (pritsep, yuklagich, avtokran…) — `TechUnit`; mashinaga biriktirilgan pritsep uning ostida raqamsiz.
 * Varaq joriy holatni ko'rsatadi; kim qachon o'zgartirgani — AuditLog'da.
 */
export type TechRow = {
  id: string;
  src: "vehicle" | "unit";
  /** Tartib raqami va turi ichidagi raqami; pritsep qatorida — null */
  no: number | null;
  kindNo: number | null;
  name: string;
  driver: string;
  broken: boolean;
  reason: string;
};

/** Guruhlar tartibi Exceldagidek; ro'yxatda yo'q tur — oxirida, alifbo bo'yicha. */
const KIND_ORDER = ["MIKSER", "NASOS", "KAMAZ", "HOWO", "MAN", "ZIL"];
const kindRank = (k: string) => { const i = KIND_ORDER.indexOf(k.toUpperCase()); return i < 0 ? KIND_ORDER.length : i; };

/** "10132UBA" → "10 132 UBA"; boshqa ko'rinishdagi raqam o'zgarmaydi. */
export const plateText = (p: string) => p.replace(/^(\d{2})(\d{3})([A-Z]{3})$/, "$1 $2 $3").replace(/^(\d{2})([A-Z])(\d{3})([A-Z]{2})$/, "$1 $2 $3 $4");

export async function techSheet(): Promise<{ rows: TechRow[]; ok: number; broken: number }> {
  const [vehicles, units] = await Promise.all([
    db.vehicle.findMany({
      where: { isActive: true, external: false },
      select: { id: true, plate: true, type: true, brand: true, status: true, statusNote: true, mainDriverId: true, drivers: { where: { isActive: true }, select: { id: true, fullName: true } } },
    }),
    db.techUnit.findMany({ where: { isActive: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
  ]);
  type Item = Omit<TechRow, "no" | "kindNo"> & { kind: string };
  const numbered = ({ id, src, name, driver, broken, reason }: Item, no: number | null, kindNo: number | null): TechRow => ({ id, src, no, kindNo, name, driver, broken, reason });
  const unitRow = (u: (typeof units)[number]): Item => ({ id: u.id, src: "unit", kind: u.kind, name: u.name, driver: u.driverName ?? "", broken: u.broken, reason: u.broken ? u.reason ?? "" : "" });
  const shown = new Set(vehicles.map((v) => v.id));
  const top: Item[] = [
    ...vehicles.map((v): Item => {
      const kind = v.type === "MIXER" ? "Mikser" : v.type === "PUMP" ? "Nasos" : v.brand?.trim() || "Yuk mashina";
      const drivers = [...v.drivers].sort((a, b) => Number(b.id === v.mainDriverId) - Number(a.id === v.mainDriverId));
      return { id: v.id, src: "vehicle", kind, name: `${plateText(v.plate)} ${kind}`, driver: drivers.map((d) => d.fullName).join("; "), broken: v.status === "REPAIR", reason: v.status === "REPAIR" ? v.statusNote ?? "" : "" };
    }),
    // Mashinasi ro'yxatda bo'lmagan (faolsizlangan) pritsep alohida qator bo'lib qoladi
    ...units.filter((u) => !u.vehicleId || !shown.has(u.vehicleId)).map(unitRow),
  ].sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || a.kind.toUpperCase().localeCompare(b.kind.toUpperCase()) || a.name.localeCompare(b.name));

  const perKind = new Map<string, number>();
  const rows = top.flatMap((it, i): TechRow[] => {
    const key = it.kind.toUpperCase();
    const kindNo = (perKind.get(key) ?? 0) + 1;
    perKind.set(key, kindNo);
    const trailers = it.src === "vehicle" ? units.filter((u) => u.vehicleId === it.id) : [];
    return [numbered(it, i + 1, kindNo), ...trailers.map((u) => numbered(unitRow(u), null, null))];
  });
  const broken = rows.filter((r) => r.broken).length;
  return { rows, ok: rows.length - broken, broken };
}

const NO_REASON = "Nosozlik sababini yozing";
export const techStateSchema = z.object({
  src: z.enum(["vehicle", "unit"], { message: "Qator noto'g'ri" }),
  id: zStr(),
  state: z.enum(["soz", "nosoz"], { message: "Holatni tanlang" }),
  reason: zOpt.pipe(z.string().max(200, "Sabab ko'pi bilan 200 belgi").nullable()),
});

/** Soz / nosoz belgilash. Nosoz bo'lsa sabab shart (Transport sahifasidagi «Ta'mirda» qoidasi bilan bir xil). */
export async function setTechState(d: z.infer<typeof techStateSchema>, userId: string): Promise<AdminResult> {
  const broken = d.state === "nosoz";
  if (broken && !d.reason) return { error: NO_REASON };
  if (d.src === "vehicle") {
    const v = await db.vehicle.findUnique({ where: { id: d.id }, select: { status: true } });
    if (!v) return { error: "Texnika topilmadi" };
    if (!broken && v.status !== "REPAIR") return { ok: true, id: d.id }; // «Bekor turibdi» ham soz — holati va sababi saqlansin
    return setVehicleStatusRecord(d.id, broken ? "REPAIR" : "ACTIVE", d.reason, userId);
  }
  const before = await db.techUnit.findUnique({ where: { id: d.id } });
  if (!before?.isActive) return { error: "Texnika topilmadi" };
  const after = await db.techUnit.update({
    where: { id: d.id },
    data: { broken, reason: broken ? d.reason : null, brokenSince: broken ? (before.broken ? before.brokenSince : new Date()) : null },
  });
  await audit(db, userId, "UPDATE", "TechUnit", d.id, { broken: before.broken, reason: before.reason }, { broken: after.broken, reason: after.reason });
  return { ok: true, id: d.id };
}

export const techUnitSchema = z.object({
  name: zStr("Texnika nomi va raqamini yozing").pipe(z.string().max(80, "Nomi ko'pi bilan 80 belgi")),
  kind: zStr("Turini yozing").pipe(z.string().max(40, "Turi ko'pi bilan 40 belgi")),
  driverName: zOpt.pipe(z.string().max(120, "Haydovchi ko'pi bilan 120 belgi").nullable()),
  vehicleId: zOpt,
});

/** Parkda yo'q texnikani qo'shish (id = null) yoki tahrirlash. */
export async function saveTechUnit(id: string | null, d: z.infer<typeof techUnitSchema>, userId: string): Promise<AdminResult> {
  if (d.vehicleId && !(await db.vehicle.findFirst({ where: { id: d.vehicleId, external: false }, select: { id: true } }))) return { error: "Mashina topilmadi" };
  const same = await db.techUnit.findFirst({ where: { isActive: true, name: { equals: d.name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
  if (same) return { error: `«${d.name}» ro'yxatda bor` };
  if (!id) {
    const u = await db.techUnit.create({ data: d });
    await audit(db, userId, "CREATE", "TechUnit", u.id, undefined, u);
    return { ok: true, id: u.id };
  }
  const before = await db.techUnit.findUnique({ where: { id } });
  if (!before?.isActive) return { error: "Texnika topilmadi" };
  const after = await db.techUnit.update({ where: { id }, data: d });
  await audit(db, userId, "UPDATE", "TechUnit", id, before, after);
  return { ok: true, id };
}

/** Ro'yxatdan olish — yozuv bazada qoladi. */
export async function archiveTechUnit(id: string, userId: string): Promise<AdminResult> {
  const r = await db.techUnit.updateMany({ where: { id, isActive: true }, data: { isActive: false } });
  if (!r.count) return { error: "Texnika topilmadi" };
  await audit(db, userId, "UPDATE", "TechUnit", id, { isActive: true }, { isActive: false });
  return { ok: true, id };
}
