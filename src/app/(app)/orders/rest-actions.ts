"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAction, requireSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { pathAllowed } from "@/lib/nav";
import { audit } from "@/lib/audit";
import { cancelRest, closeRest, moveRest, orderRestInfo, shiftRest, type OrderRestInfo, type RestResult } from "@/lib/order-rest";

/** Qoldiq oynasi (`components/order-rest-dialog.tsx`) — zayavka kartasi, TTN va Zayavkalar ro'yxatidan ochiladi. */

const refresh = (id: string) => {
  revalidatePath("/orders"); revalidatePath(`/orders/${id}`); revalidatePath("/logistika/ttn"); revalidatePath("/production"); revalidatePath("/logistika/kalendar");
};

export async function orderRestInfoAction(id: string): Promise<OrderRestInfo | { error: string }> {
  const s = await requireSession();
  if (!pathAllowed("/orders", s.role, s.perms) && !canDo(s, "logistika", "ttn")) return { error: "Zayavkalarni ko'rishga ruxsatingiz yo'q" };
  const info = await orderRestInfo(String(id), s.userId);
  return info ?? { error: "Zayavka topilmadi" };
}

const qtyMap = (v: unknown): Record<string, number> | null => {
  if (!v || typeof v !== "object") return null;
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = Number(String(x ?? "").replace(/\s/g, "").replace(",", ".")) || 0;
  return out;
};

export async function shiftRestAction(id: string, day: string, reason: string): Promise<RestResult> {
  const s = await requireAction("orders", "rest_shift");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return { error: "Sanani tanlang" };
  const r = await shiftRest(String(id), new Date(`${day}T00:00:00`), s.userId, { reason: String(reason ?? "") });
  if ("ok" in r) refresh(id);
  return r;
}

export async function moveRestAction(id: string, targetId: string, qtys: Record<string, string>, reason: string): Promise<RestResult> {
  const s = await requireAction("orders", "rest_move");
  const r = await moveRest(String(id), String(targetId), qtyMap(qtys), String(reason ?? ""), s.userId);
  if ("ok" in r) { refresh(id); revalidatePath(`/orders/${targetId}`); }
  return r;
}

/** `qtys` bo'sh (null) — butun qoldiq (TTN ro'yxatidagi ommaviy bekor qilish). */
export async function cancelRestAction(id: string, qtys: Record<string, string> | null, reason: string): Promise<RestResult> {
  const s = await requireAction("orders", "rest_cancel");
  const r = await cancelRest(String(id), qtyMap(qtys), String(reason ?? ""), s.userId);
  if ("ok" in r) { refresh(id); if (r.gone) { revalidatePath("/sales"); revalidatePath("/customers"); revalidatePath("/tasks"); } }
  return r;
}

/** «Qoldiqni bekor qilib yopish»: berilmagan qism bekor, zayavka berilgan miqdorda yopiladi (`closeRest`). */
export async function closeRestAction(id: string, reason: string): Promise<RestResult> {
  const s = await requireAction("orders", "rest_cancel");
  const r = await closeRest(String(id), String(reason ?? ""), s.userId);
  if ("ok" in r) { refresh(id); revalidatePath("/sales"); revalidatePath("/customers"); revalidatePath("/tasks"); revalidatePath("/payments"); }
  return r;
}

/** Mijoz kartasi / qoldiq oynasi: «Qoldiq avtomatik keyingi kunga ko'chsin» (doimiy mijoz). */
export async function setAutoCarryAction(customerId: string, on: boolean): Promise<RestResult> {
  const s = await requireAction("orders", "rest_auto");
  const c = await db.customer.findUnique({ where: { id: String(customerId) }, select: { autoCarryRest: true } });
  if (!c) return { error: "Mijoz topilmadi" };
  if (c.autoCarryRest !== !!on) {
    await db.$transaction(async (tx) => {
      await tx.customer.update({ where: { id: String(customerId) }, data: { autoCarryRest: !!on } });
      await audit(tx, s.userId, "UPDATE", "Customer", String(customerId), { autoCarryRest: c.autoCarryRest }, { autoCarryRest: !!on });
    });
  }
  revalidatePath(`/customers/${customerId}`);
  return { ok: true, note: on ? "Qoldiq kun oxirida keyingi ish kuniga avtomatik ko'chadi" : "Avtomatik ko'chirish o'chirildi" };
}
