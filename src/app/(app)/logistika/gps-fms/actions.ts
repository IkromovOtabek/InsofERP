"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import type { ActionState } from "@/lib/action";
import { fmsInviteToken, syncFmsAccount } from "@/lib/fms";

const PAGE = "/logistika/gps-fms";

/** Taklif havolasini yangilash — eski havola endi ochilmaydi (ulangan hisoblar o'z joyida qoladi). */
export async function renewFmsInvite(): Promise<ActionState> {
  const s = await requireAction("logistika", "gps_fms");
  await fmsInviteToken(true);
  await audit(db, s.userId, "UPDATE", "CompanySettings", "main", undefined, { fmsInviteToken: "yangilandi" });
  revalidatePath(PAGE);
  return { ok: true, note: "Yangi havola tayyor — eskisi endi ishlamaydi" };
}

/** Hisobni uzish: kalit o'chiriladi, qurilmalari xaritadan tushadi. Yozuv tarix uchun qoladi. */
export async function disconnectFmsAccount(id: string): Promise<ActionState> {
  const s = await requireAction("logistika", "gps_fms");
  const r = await db.fmsAccount.updateMany({ where: { id: String(id), active: true }, data: { active: false, apiKeyEnc: null, disabledAt: new Date() } });
  if (r.count === 0) return { error: "Hisob topilmadi yoki allaqachon uzilgan" };
  await audit(db, s.userId, "UPDATE", "FmsAccount", String(id), { active: true }, { active: false });
  revalidatePath(PAGE);
  return { ok: true, note: "Uzildi" };
}

export async function syncFmsNow(id: string): Promise<ActionState> {
  await requireAction("logistika", "gps_fms");
  await db.fmsAccount.update({ where: { id: String(id) }, data: { lastSyncAt: null } }).catch(() => null);
  await syncFmsAccount(String(id));
  const acc = await db.fmsAccount.findUnique({ where: { id: String(id) }, select: { lastError: true } });
  revalidatePath(PAGE);
  return acc?.lastError ? { error: acc.lastError } : { ok: true, note: "Yangilandi" };
}

/** Qurilmani transportga qo'lda bog'lash ("" — bog'lanmagan). Avtomatik moslash keyin buni o'zgartirmaydi. */
export async function linkFmsDevice(imei: string, vehicleId: string): Promise<ActionState> {
  const s = await requireAction("logistika", "gps_fms");
  const dev = await db.fmsDevice.findUnique({ where: { imei: String(imei) }, select: { vehicleId: true } });
  if (!dev) return { error: "Qurilma topilmadi" };
  const vid = vehicleId ? String(vehicleId) : null;
  if (vid && !(await db.vehicle.findUnique({ where: { id: vid }, select: { id: true } }))) return { error: "Transport topilmadi" };
  await db.fmsDevice.update({ where: { imei: String(imei) }, data: { vehicleId: vid, manualLink: true } });
  if (vid) await db.vehicle.update({ where: { id: vid }, data: { hasGps: true } });
  await audit(db, s.userId, "UPDATE", "FmsDevice", String(imei), { vehicleId: dev.vehicleId }, { vehicleId: vid });
  revalidatePath(PAGE);
  return { ok: true };
}
