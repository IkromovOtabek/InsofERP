"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAction } from "@/lib/auth";
import { parseForm, type ActionState } from "@/lib/action";
import { lastPricesFor, markOrdersTtnDone, postWaybill, saveWaybill, unpostWaybill, waybillSchema } from "@/lib/waybill";

/** Logistika → TTN amallari (`lib/waybill.ts`). Ruxsat — `logistika.ttn`. */

const refresh = () => {
  revalidatePath("/logistika/ttn", "layout");
  revalidatePath("/sales/realizatsiya");
  revalidatePath("/stock", "layout");
};

/** Saqlash; `post` bo'lsa darhol realizatsiyaga yozib, TTN kartasiga qaytadi (u yerda «Chop etish» tugmasi). */
export async function saveWaybillAction(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  const r = parseForm(waybillSchema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const saved = await saveWaybill(id, r.data, s.userId);
  if ("error" in saved) return { error: saved.error };
  refresh();
  if (fd.get("intent") !== "post") {
    if (!id) redirect(`/logistika/ttn/${saved.id}`);
    return { ok: true, note: "Saqlandi" };
  }
  const p = await postWaybill(saved.id, s.userId);
  refresh();
  if ("error" in p) {
    if (!id) redirect(`/logistika/ttn/${saved.id}?xato=${encodeURIComponent(p.error)}`);
    return { error: `Saqlandi, lekin ${r.data.toWarehouseId ? "skladga ko'chirilmadi" : "realizatsiyaga yozilmadi"}: ${p.error}` };
  }
  redirect(`/logistika/ttn/${saved.id}?yozildi=1`);
}

export async function postWaybillAction(id: string): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  const p = await postWaybill(id, s.userId);
  refresh();
  if ("error" in p) return { error: p.error };
  redirect(`/logistika/ttn/${id}?yozildi=1`);
}

async function unpost(id: string, reason: string, cancel: boolean): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  const r = await unpostWaybill(id, String(reason ?? ""), s.userId, cancel);
  if ("error" in r) return { error: r.error };
  refresh();
  return { ok: true, note: cancel ? "Bekor qilindi" : "Tahrirga qaytarildi" };
}

/** Bekor qilish — realizatsiya qatorlari o'chadi, yuk xati «Bekor» bo'lib qoladi (sabab bilan). */
export async function cancelWaybillAction(id: string, reason: string): Promise<ActionState> {
  return unpost(id, reason, true);
}

/** Tahrirga qaytarish — realizatsiya qatorlari o'chadi, yuk xati qoralamaga qaytadi. */
export async function reopenWaybillAction(id: string, reason: string): Promise<ActionState> {
  return unpost(id, reason, false);
}

/** TTN formasi: «Kimga» yozilganda — shu xaridorning har mahsulotga oxirgi narxi (`lib/waybill.ts` → `lastPricesFor`). */
export async function ttnLastPricesAction(customerName: string): Promise<Record<string, { price: number; date: string }>> {
  await requireAction("logistika", "ttn");
  const name = String(customerName ?? "").trim().slice(0, 200);
  return name.length >= 2 ? lastPricesFor(name) : {};
}

/** TTN formasidagi «Zayavka» ro'yxatidan tanlangan zayavkalarni olib tashlash (qo'lda kiritilgan, eski kunlarda qolib ketganlar). */
export async function markOrdersTtnDoneAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  if (!Array.isArray(ids) || !ids.length) return { error: "Zayavka tanlanmagan" };
  const r = await markOrdersTtnDone(ids.map(String), s.userId);
  refresh();
  return { ok: true, note: `${r.count} ta zayavka tugallandi` };
}
