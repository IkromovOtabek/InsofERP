import { db } from "@/lib/db";

/** Vazifa formasi ro'yxatlari: faol xodimlar, ilgari yozilgan uskuna va yo'nalish nomlari. */
export async function taskOptions(currentId?: string) {
  const [staff, eq, ln] = await Promise.all([
    db.employee.findMany({ where: { OR: [{ isActive: true }, ...(currentId ? [{ id: currentId }] : [])] }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } }),
    db.repairTask.findMany({ distinct: ["equipment"], where: { extra: false }, orderBy: { equipment: "asc" }, select: { equipment: true }, take: 500 }),
    db.repairTask.findMany({ distinct: ["line"], where: { line: { not: null } }, orderBy: { line: "asc" }, select: { line: true }, take: 100 }),
  ]);
  return { staff: staff.map((e) => ({ id: e.id, name: `${e.fullName} — ${e.position}` })), equipment: eq.map((x) => x.equipment), lines: ln.map((x) => x.line!) };
}
