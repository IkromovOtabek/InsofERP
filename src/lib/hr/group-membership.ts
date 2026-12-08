import type { Prisma } from "@/generated/prisma";

/**
 * Xodim bir vaqtda bir nechta brigada va komandada ishlaydi. Asosiy guruh — `Employee.brigadeId` / `teamId` (Tabel, Oylik,
 * Avans, davomatdan avto soat shunga qaraydi); qolganlari — qo'shimcha (`extraBrigades` / `extraTeams`).
 * Qo'shish: asosiy joy bo'sh bo'lsa — asosiy, aks holda qo'shimcha. Asosiy guruhdan chiqarilsa — birinchi qo'shimchasi
 * asosiyga ko'tariladi (xodim tabelda «Biriktirilmagan» ga tushib qolmasin).
 */
type Tx = Prisma.TransactionClient;
export type Joined = "primary" | "extra" | "already";

export async function joinBrigade(tx: Tx, employeeId: string, brigadeId: string): Promise<Joined> {
  const e = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { brigadeId: true, extraBrigades: { where: { id: brigadeId }, select: { id: true } } } });
  if (e.brigadeId === brigadeId || e.extraBrigades.length) return "already";
  if (!e.brigadeId) {
    // Shartli: shu orada boshqa joyda asosiy brigada berilgan bo'lsa — qo'shimcha bo'ladi
    const n = await tx.employee.updateMany({ where: { id: employeeId, brigadeId: null }, data: { brigadeId } });
    if (n.count) return "primary";
  }
  await tx.employee.update({ where: { id: employeeId }, data: { extraBrigades: { connect: { id: brigadeId } } } });
  return "extra";
}

/** Brigadadan chiqarish; natija — xodimning yangi asosiy brigadasi (o'zgarmagan bo'lsa ham). */
export async function leaveBrigade(tx: Tx, employeeId: string, brigadeId: string): Promise<{ left: boolean; brigadeId: string | null }> {
  const e = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { brigadeId: true, extraBrigades: { orderBy: { name: "asc" }, select: { id: true } } } });
  if (e.extraBrigades.some((b) => b.id === brigadeId)) {
    await tx.employee.update({ where: { id: employeeId }, data: { extraBrigades: { disconnect: { id: brigadeId } } } });
    return { left: true, brigadeId: e.brigadeId };
  }
  if (e.brigadeId !== brigadeId) return { left: false, brigadeId: e.brigadeId };
  const next = e.extraBrigades[0]?.id ?? null;
  await tx.employee.update({ where: { id: employeeId }, data: { brigadeId: next, ...(next ? { extraBrigades: { disconnect: { id: next } } } : {}) } });
  return { left: true, brigadeId: next };
}

export async function joinTeam(tx: Tx, employeeId: string, teamId: string): Promise<Joined> {
  const e = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { teamId: true, extraTeams: { where: { id: teamId }, select: { id: true } } } });
  if (e.teamId === teamId || e.extraTeams.length) return "already";
  if (!e.teamId) {
    const n = await tx.employee.updateMany({ where: { id: employeeId, teamId: null }, data: { teamId } });
    if (n.count) return "primary";
  }
  await tx.employee.update({ where: { id: employeeId }, data: { extraTeams: { connect: { id: teamId } } } });
  return "extra";
}

export async function leaveTeam(tx: Tx, employeeId: string, teamId: string): Promise<{ left: boolean; teamId: string | null }> {
  const e = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { teamId: true, extraTeams: { orderBy: { name: "asc" }, select: { id: true } } } });
  if (e.extraTeams.some((t) => t.id === teamId)) {
    await tx.employee.update({ where: { id: employeeId }, data: { extraTeams: { disconnect: { id: teamId } } } });
    return { left: true, teamId: e.teamId };
  }
  if (e.teamId !== teamId) return { left: false, teamId: e.teamId };
  const next = e.extraTeams[0]?.id ?? null;
  await tx.employee.update({ where: { id: employeeId }, data: { teamId: next, ...(next ? { extraTeams: { disconnect: { id: next } } } : {}) } });
  return { left: true, teamId: next };
}
