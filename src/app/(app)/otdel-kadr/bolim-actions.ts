"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { parsePerms, requireAction } from "@/lib/auth";
import type { ActionState } from "@/lib/action";
import { cleanName, createPosition, deleteDepartmentCore, saveDepartmentCore } from "@/lib/departments";
import { isTemplateRole, permsFromForm } from "@/lib/perm-template";

const hr = () => requireAction("employees", "edit", ["HR"]);

function refresh() {
  revalidatePath("/otdel-kadr");
  revalidatePath("/employees");
  revalidatePath("/settings");
}

/** Ruxsatli bo'limni yaratish / saqlash — faqat direktor. Yangisi saqlangach kelgan sahifaga qaytadi (`back=employees`). */
export async function saveDepartment(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await hr();
  if (s.role !== "DIRECTOR") return { error: "Bo'limni faqat direktor yaratadi va o'zgartiradi" };
  const role = fd.get("role");
  if (!isTemplateRole(role)) return { error: "Asosiy bo'limni tanlang" };
  const r = await saveDepartmentCore(s.userId, id, {
    name: cleanName(fd.get("name")), note: String(fd.get("note") ?? "").trim().slice(0, 500) || null, role, perms: permsFromForm(fd),
    positionIds: [...new Set(fd.getAll("positionId").map(String))],
    newPositions: String(fd.get("newPositions") ?? "").split(/[,;\n]/).map(cleanName).filter(Boolean),
  });
  if ("error" in r) return { error: r.error };
  refresh();
  if (id) return { ok: true, note: r.note };
  redirect(fd.get("back") === "employees"
    ? `/employees${r.newPosition ? `?lavozim=${encodeURIComponent(r.newPosition)}` : ""}`
    : "/otdel-kadr?tab=lavozimlar");
}

export async function deleteDepartment(id: string): Promise<ActionState> {
  const s = await hr();
  if (s.role !== "DIRECTOR") return { error: "Bo'limni faqat direktor o'chiradi" };
  const r = await deleteDepartmentCore(s.userId, id);
  if ("error" in r) return { error: r.error };
  refresh();
  return { ok: true, note: r.note };
}

/**
 * Xodimlar sahifasidagi «Yangi lavozim»: nom + tizimga kirishi. `access` — "" (tizimga kirmaydi), `dept:<id>` (ruxsatli
 * bo'lim) yoki `role:<ROL>` (tizim bo'limi + shu lavozimning o'z ruxsatlari). Ruxsatli lavozim — faqat direktor.
 */
export async function createPositionWithAccess(_prev: ActionState, fd: FormData): Promise<ActionState & { name?: string; loginRole?: string | null }> {
  const s = await hr();
  const access = String(fd.get("access") ?? "");
  if (access && s.role !== "DIRECTOR") return { error: "Tizimga kiradigan lavozimni faqat direktor belgilaydi" };
  const base = { name: cleanName(fd.get("name")), note: String(fd.get("note") ?? "").trim().slice(0, 500) || null };
  let extra = {};
  if (access.startsWith("dept:")) {
    const dep = await db.department.findUnique({ where: { id: access.slice(5) } });
    if (!dep) return { error: "Bo'lim topilmadi — sahifani yangilang" };
    extra = { loginRole: dep.role, perms: parsePerms(dep.perms) ?? {}, departmentId: dep.id };
  } else if (access) {
    const role = access.replace(/^role:/, "");
    if (!isTemplateRole(role)) return { error: "Asosiy bo'limni tanlang" };
    extra = { loginRole: role, perms: permsFromForm(fd) };
  }
  const r = await createPosition(s.userId, { ...base, ...extra });
  if ("error" in r) return { error: r.error };
  refresh();
  return { ok: true, name: r.position.name, loginRole: r.position.loginRole, note: `«${r.position.name}» lavozimi ochildi va pastda tanlandi.` };
}
