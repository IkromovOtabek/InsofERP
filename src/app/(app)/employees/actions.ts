"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAction } from "@/lib/auth";
import type { ActionState } from "@/lib/action";
import {
  attachLoginCore, changeEmployeeRoleCore, changeLoginCore, createEmployeeCore, dismissEmployeeCore, grantLoginCore, resetEmployeePasswordCore,
  purgeEmployeeCore, restoreEmployeeCore, toggleEmployeeCore, toggleEmployeeLoginCore, updateEmployeeCore, type KadrResult,
} from "@/lib/kadr-employee";

/*
 * Xodimlar: karta, ishdan bo'shatish, login boshqaruvi. Qoidalar — `lib/kadr-employee.ts`
 * (mobil ilova ham shu funksiyalarni chaqiradi). Bu yerda — ruxsat va sahifalarni yangilash.
 */

const state = (r: KadrResult): ActionState => ("error" in r ? { error: r.error } : { ok: true, ...(r.note ? { note: r.note } : {}) });

export async function createEmployee(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "create");
  const r = await createEmployeeCore(s, fd);
  if ("error" in r) return { error: r.error };
  revalidatePath("/employees"); revalidatePath("/otdel-kadr"); revalidatePath("/settings"); revalidatePath("/drivers"); revalidatePath("/trips");
  return state(r);
}

/**
 * Mavjud xodimga login berish.
 * Bo'lim (rol) formada tanlanadi — shuning uchun ishchi lavozimdagi xodim ham
 * (masalan "Skladchi") kerakli bo'lim bilan tizimga kira oladi; kadr lavozimi o'zgarmaydi.
 * Tanlanmagan bo'lsa rol lavozimdan olinadi (bo'lim lavozimi yoki haydovchi).
 */
export async function grantLogin(employeeId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "login");
  const r = await grantLoginCore(s, employeeId, fd);
  if ("error" in r) return { error: r.error };
  revalidatePath("/employees"); revalidatePath("/settings");
  return state(r);
}

/**
 * Xodimni nofaol qilish / qaytarish — bog'langan login ham birga bloklanadi/ochiladi. Ro'yxatdagi tasdiqli tugmadan
 * (`ConfirmButton`); xato (ochiq reys va h.k.) tugma yonida ko'rinadi.
 */
export async function toggleEmployee(id: string): Promise<ActionState> {
  const s = await requireAction("employees", "edit");
  const r = await toggleEmployeeCore(s, id);
  if ("error" in r) return { error: r.error };
  revalidatePath("/employees"); revalidatePath("/settings"); revalidatePath("/drivers");
  return state(r);
}

/* ───────── Ishdan bo'shatish ───────── */

function dismissPaths() {
  revalidatePath("/employees"); revalidatePath("/otdel-kadr"); revalidatePath("/settings");
  revalidatePath("/drivers"); revalidatePath("/trips");
}

/**
 * Xodimni ishdan bo'shatish: sana va sabab kartaga yoziladi, xodim nofaol bo'ladi,
 * logini bloklanadi va biriktirilgan texnikasi bo'shaydi (boshqa haydovchiga beriladi).
 */
export async function dismissEmployee(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "edit");
  const r = await dismissEmployeeCore(s, id, fd);
  if ("error" in r) return { error: r.error };
  dismissPaths(); revalidatePath("/brigades"); revalidatePath(`/employees/${id}`);
  // Bo'shatish buyrug'i tayyorlangan bo'lsa — darhol chop etish sahifasi ochiladi
  if (fd.get("makeOrder") === "on") redirect(`/employees/${id}/hujjat/chop/boshatish-buyruq`);
  return state(r);
}

/** Bo'shatishni bekor qilish: sana va sabab tozalanadi, xodim va logini qaytadi. */
export async function restoreEmployee(id: string): Promise<ActionState> {
  const s = await requireAction("employees", "edit");
  const r = await restoreEmployeeCore(s, id);
  if ("error" in r) return { error: r.error };
  dismissPaths();
  return state(r);
}

/** Bo'shatilgan xodimni bazadan butunlay o'chirish (faqat bo'shatilgandan keyin). Kartadan bosilsa ro'yxatga qaytadi. */
export async function purgeEmployee(id: string): Promise<ActionState> {
  const s = await requireAction("employees", "delete");
  const r = await purgeEmployeeCore(s, id);
  if ("error" in r) return { error: r.error };
  dismissPaths(); revalidatePath("/brigades"); revalidatePath("/payroll"); revalidatePath("/payments"); revalidatePath("/stock");
  return state(r);
}

/** Xodim kartasi: otdel kadr F.I.O., lavozim, telefon va sanalarni tuzatadi. */
export async function updateEmployee(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "edit");
  const { canDo } = await import("@/lib/permissions");
  const r = await updateEmployeeCore(s, id, fd, { canChangeRole: canDo(s, "employees", "login") });
  if ("error" in r) return { error: r.error };
  revalidatePath("/employees"); revalidatePath("/otdel-kadr"); revalidatePath("/drivers"); revalidatePath("/trips"); revalidatePath("/settings");
  return state(r);
}

/* ───────── Login boshqaruvi (otdel kadr) ───────── */

/** Login nomini almashtirish. */
export async function changeLogin(employeeId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "login");
  const r = await changeLoginCore(s, employeeId, fd);
  if ("error" in r) return { error: r.error };
  if (r.same) return { ok: true };
  revalidatePath(`/employees/${employeeId}`); revalidatePath("/employees"); revalidatePath("/settings");
}

/** Kartasi yo'q mavjud loginni shu xodim kartasiga biriktirish */
export async function attachLogin(employeeId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "login");
  const r = await attachLoginCore(s, employeeId, String(fd.get("userId") ?? ""));
  if ("error" in r) return { error: r.error };
  revalidatePath(`/employees/${employeeId}`); revalidatePath("/employees"); revalidatePath("/otdel-kadr"); revalidatePath("/settings");
  return state(r);
}

/** Login bo'limini (rolini) almashtirish — xodimning ochiq sessiyalari tugaydi. */
export async function changeEmployeeRole(employeeId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "login");
  const r = await changeEmployeeRoleCore(s, employeeId, fd);
  if ("error" in r) return { error: r.error };
  revalidatePath(`/employees/${employeeId}`); revalidatePath("/employees"); revalidatePath("/otdel-kadr"); revalidatePath("/settings");
  return state(r);
}

/** Parolni almashtirish — eski parol so'ralmaydi, otdel kadr yangisini beradi. */
export async function resetEmployeePassword(employeeId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "login");
  const r = await resetEmployeePasswordCore(s, employeeId, fd);
  if ("error" in r) return { error: r.error };
  revalidatePath(`/employees/${employeeId}`); revalidatePath("/settings");
  return state(r);
}

/**
 * Tizimga kirishni bloklash / ochish. Xodimning o'zi faol qoladi —
 * ishdan bo'shatish uchun xodim qatoridagi "O'chirish" ishlatiladi.
 */
export async function toggleEmployeeLogin(employeeId: string) {
  const s = await requireAction("employees", "login");
  const r = await toggleEmployeeLoginCore(s, employeeId);
  if ("error" in r) throw new Error(r.error); // UI bunday holatda tugmani ko'rsatmaydi
  revalidatePath(`/employees/${employeeId}`); revalidatePath("/employees"); revalidatePath("/settings");
}
