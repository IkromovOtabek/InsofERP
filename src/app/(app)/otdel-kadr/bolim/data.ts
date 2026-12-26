import { db } from "@/lib/db";
import { templateRoleLabel } from "@/lib/perm-template";
import type { DeptPosition } from "../bolim-form";

/** Bo'lim formasidagi lavozimlar ro'yxati: faol lavozimlar, hozirgi bo'limi va login egalari soni bilan. */
export async function deptPositions(deptId?: string): Promise<DeptPosition[]> {
  const [list, staff] = await Promise.all([
    db.workPosition.findMany({ where: { OR: [{ isActive: true }, ...(deptId ? [{ departmentId: deptId }] : [])] }, orderBy: { name: "asc" }, include: { dept: { select: { name: true } } } }),
    db.employee.findMany({ where: { isActive: true, user: { isActive: true } }, select: { position: true } }),
  ]);
  const logins = new Map<string, number>();
  for (const e of staff) { const k = e.position.trim().toLowerCase(); logins.set(k, (logins.get(k) ?? 0) + 1); }
  return list.map((p) => {
    const n = logins.get(p.name.trim().toLowerCase()) ?? 0;
    const cur = p.dept ? (p.departmentId === deptId ? "" : p.dept.name) : p.loginRole ? templateRoleLabel(p.loginRole) : "";
    return { id: p.id, name: p.name, hint: [cur, n ? `${n} ta login` : ""].filter(Boolean).join(" · ") };
  });
}
