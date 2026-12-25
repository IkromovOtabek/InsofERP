"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { parseForm, zOpt, zStr, type ActionState } from "@/lib/action";
import { forgetKeys, hashKey, newKey } from "@/lib/kamera/agent-auth";
import { hub } from "@/lib/kamera/hub";
import { windowsInstaller } from "@/lib/kamera/installer";
import { publicOrigin } from "@/lib/public-url";

const refresh = () => { revalidatePath("/kameralar"); revalidatePath("/kameralar/ulash"); };

export type InstallerState = ActionState & { file?: string } | undefined;

/** O'rnatish fayli. `id` berilsa — shu kompyuter uchun yangi kalit (eski fayl va eski nusxa ishlamay qoladi), kameralar saqlanadi. */
export async function makeInstaller(_: InstallerState, fd: FormData): Promise<InstallerState> {
  const s = await requireAction("kamera", "settings");
  const p = parseForm(z.object({ id: zOpt, name: zStr("Kompyuter nomini yozing").pipe(z.string().max(60, "Nom juda uzun")) }), fd);
  if ("error" in p) return p;
  const { origin } = await publicOrigin();
  const key = newKey();
  const file = windowsInstaller(origin, key);
  if (p.data.id) {
    const r = await db.cameraAgent.updateMany({ where: { id: p.data.id, active: true }, data: { keyHash: hashKey(key) } });
    if (!r.count) return { error: "Kompyuter topilmadi yoki uzilgan" };
    await audit(db, s.userId, "UPDATE", "CameraAgent", p.data.id, undefined, { kalit: "yangilandi" });
  } else {
    const a = await db.cameraAgent.create({ data: { name: p.data.name, keyHash: hashKey(key) }, select: { id: true } });
    await audit(db, s.userId, "CREATE", "CameraAgent", a.id, undefined, { name: p.data.name });
  }
  forgetKeys();
  refresh();
  return { ok: true, note: "Fayl yuklab olindi", file };
}

/** Kompyuterni uzish: kalit darhol ishlamay qoladi, kameralari ro'yxatdan tushadi (yozuv tarixda qoladi). */
export async function disconnectAgent(id: string): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  const r = await db.cameraAgent.updateMany({ where: { id: String(id), active: true }, data: { active: false, disabledAt: new Date() } });
  if (!r.count) return { error: "Kompyuter topilmadi yoki allaqachon uzilgan" };
  forgetKeys();
  hub.drop(String(id));
  await audit(db, s.userId, "STATUS_CHANGE", "CameraAgent", String(id), { active: true }, { active: false });
  refresh();
  return { ok: true, note: "Uzildi" };
}

export async function saveCamera(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  const p = parseForm(z.object({
    id: zStr(), name: zOpt.pipe(z.string().max(80, "Nom juda uzun").nullable()),
    sort: z.coerce.number({ message: "Tartib raqam bo'lsin" }).int("Tartib butun son bo'lsin").min(0, "Tartib 0 dan kichik bo'lmasin").max(9999, "Tartib juda katta"),
    shown: z.string().optional(), place: z.enum(["LOADING", "GATE"]).nullable().catch(null), bruId: zOpt,
  }), fd);
  if ("error" in p) return p;
  const { id, name, sort, shown, place } = p.data;
  const bruId = place === "LOADING" && p.data.bruId ? p.data.bruId : null;
  if (bruId && !(await db.brigade.count({ where: { id: bruId, isBru: true } }))) return { error: "BRU topilmadi" };
  const old = await db.camera.findUnique({ where: { id }, select: { agentId: true, ref: true, name: true, sort: true, hidden: true, place: true, bruId: true } });
  if (!old) return { error: "Kamera topilmadi" };
  const next = { name, sort, hidden: !shown, place, bruId };
  await db.camera.update({ where: { id }, data: next });
  if (next.hidden) hub.drop(old.agentId, old.ref);
  await audit(db, s.userId, "UPDATE", "Camera", id, { name: old.name, sort: old.sort, hidden: old.hidden, place: old.place, bruId: old.bruId }, next);
  refresh();
  return { ok: true, note: "Saqlandi" };
}
