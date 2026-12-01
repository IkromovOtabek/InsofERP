"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAction } from "@/lib/auth";
import { parseForm, type ActionState } from "@/lib/action";
import { isoDate } from "@/lib/format";
import { db } from "@/lib/db";
import { lastPricesFor, postWaybill, saveWaybill, unpostWaybill, waybillSchema } from "@/lib/waybill";

/** Logistika → TTN amallari (`lib/waybill.ts`). Ruxsat — `logistika.ttn`. */

const refresh = () => {
  revalidatePath("/logistika/ttn", "layout");
  revalidatePath("/sales/realizatsiya");
  revalidatePath("/stock", "layout");
};

/** Saqlash; `post` bo'lsa darhol realizatsiyaga yozib, Realizatsiya sahifasiga o'tadi (jadvaldagi «✅ Realizatsiyaga yozish»). */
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
    return { error: `Saqlandi, lekin realizatsiyaga yozilmadi: ${p.error}` };
  }
  redirect(`/sales/realizatsiya?from=${isoDate(r.data.date!)}&to=${isoDate(r.data.date!)}&q=${encodeURIComponent(r.data.no)}`);
}

export async function postWaybillAction(id: string): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  const p = await postWaybill(id, s.userId);
  refresh();
  if ("error" in p) return { error: p.error };
  const w = await db.waybill.findUnique({ where: { id }, select: { date: true, no: true } });
  redirect(`/sales/realizatsiya?from=${isoDate(w!.date)}&to=${isoDate(w!.date)}&q=${encodeURIComponent(w!.no)}`);
}

async function unpost(id: string, reason: string, cancel: boolean): Promise<ActionState> {
  const s = await requireAction("logistika", "ttn");
  const r = await unpostWaybill(id, String(reason ?? ""), s.userId, cancel);
  if ("error" in r) return { error: r.error };
  refresh();
  return { ok: true, note: cancel ? "Bekor qilindi" : "Tahrirga qaytarildi — realizatsiya qatorlari olib tashlandi" };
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
