"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { parseForm, zOpt, zStr, type ActionState } from "@/lib/action";
import { hashApiKey, newApiKey, validIpRule } from "@/lib/api/keys";
import { SCOPE_KEYS } from "@/lib/api/scopes";

/* Sozlamalar → API ulanishlar. Faqat direktor. Kalit bazaga ham, auditga ham yozilmaydi — faqat xeshi. */

export type KeyState = ActionState & { key?: string; id?: string } | undefined;

const refresh = () => revalidatePath("/settings/api", "layout");
const GONE: ActionState = { error: "Ulanish topilmadi yoki uzilgan" };

const domain = z.string().trim().optional().transform((v) => (v ? v.toLowerCase().replace(/^https?:\/\//, "").replace(/[/:?#].*$/, "") : null))
  .refine((v) => v === null || (v.length <= 120 && /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(v)), "Domen noto'g'ri — masalan rop.example.uz");
const ips = z.string().optional().transform((v) => [...new Set((v ?? "").split(/[\s,;]+/).filter(Boolean))])
  .refine((l) => l.length <= 20, "IP ko'pi bilan 20 ta").refine((l) => l.every(validIpRule), "IP noto'g'ri — masalan 185.10.20.30 yoki 185.10.20.0/24");
const expires = z.string().trim().optional().transform((v) => (v ? new Date(`${v}T23:59:59+05:00`) : null))
  .refine((d) => d === null || (!Number.isNaN(d.getTime()) && d.getTime() > Date.now()), "Muddat bugundan keyin bo'lsin");
const Settings = z.object({
  name: zStr("Xizmat nomini yozing").pipe(z.string().max(80, "Nom juda uzun")),
  domain, contact: zOpt.pipe(z.string().max(120, "Mas'ul juda uzun").nullable()), allowedIps: ips, expiresAt: expires,
  ratePerMin: z.coerce.number({ message: "So'rovlar soni raqam bo'lsin" }).int("So'rovlar soni butun bo'lsin").min(1, "Kamida 1 ta so'rov").max(600, "Ko'pi bilan 600 ta so'rov"),
});
const Scopes = z.object({ scopes: z.array(z.string()).default([]).transform((l) => [...new Set(l)].filter((k) => SCOPE_KEYS.has(k))) });

export async function createApiClient(_: KeyState, fd: FormData): Promise<KeyState> {
  const s = await requireSession(["DIRECTOR"]);
  const p = parseForm(Settings.merge(Scopes), fd);
  if ("error" in p) return p;
  const key = newApiKey();
  const c = await db.$transaction(async (tx) => {
    const row = await tx.apiClient.create({ data: { ...p.data, keyHash: hashApiKey(key), keyHint: key.slice(-4), createdById: s.userId }, select: { id: true } });
    await audit(tx, s.userId, "CREATE", "ApiClient", row.id, undefined, p.data);
    return row;
  });
  refresh();
  return { ok: true, key, id: c.id };
}

export async function saveApiSettings(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireSession(["DIRECTOR"]);
  // O'zgarmagan o'tib ketgan muddat boshqa maydonni saqlashga to'sqinlik qilmasin
  const old = await db.apiClient.findFirst({ where: { id: String(id), revokedAt: null }, select: { name: true, domain: true, contact: true, allowedIps: true, expiresAt: true, ratePerMin: true } });
  if (!old) return GONE;
  const keep = !!old.expiresAt && fd.get("expiresAt") === fd.get("expiresWas");
  if (keep) fd.delete("expiresAt");
  const p = parseForm(Settings, fd);
  if ("error" in p) return p;
  const data = { ...p.data, expiresAt: keep ? old.expiresAt : p.data.expiresAt };
  await db.$transaction([db.apiClient.update({ where: { id: String(id) }, data }), audit(db, s.userId, "UPDATE", "ApiClient", String(id), old, data)]);
  refresh();
  return { ok: true, note: "Saqlandi" };
}

export async function saveApiScopes(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireSession(["DIRECTOR"]);
  const p = parseForm(Scopes, fd);
  if ("error" in p) return p;
  const old = await db.apiClient.findFirst({ where: { id: String(id), revokedAt: null }, select: { scopes: true } });
  if (!old) return GONE;
  await db.$transaction([db.apiClient.update({ where: { id: String(id) }, data: p.data }), audit(db, s.userId, "UPDATE", "ApiClient", String(id), old, p.data)]);
  refresh();
  return { ok: true, note: "Ruxsatlar saqlandi — keyingi so'rovdan kuchga kiradi" };
}

/** Xizmat so'ragan, lekin yopiq bo'limni bitta tugma bilan ochish */
export async function grantApiScope(id: string, scope: string): Promise<ActionState> {
  const s = await requireSession(["DIRECTOR"]);
  if (!SCOPE_KEYS.has(scope)) return { error: "Bunday ruxsat yo'q" };
  // Shartli: ikki marta bosilsa ruxsat takror qo'shilmaydi
  const r = await db.apiClient.updateMany({ where: { id: String(id), revokedAt: null, NOT: { scopes: { has: scope } } }, data: { scopes: { push: scope } } });
  if (r.count) await audit(db, s.userId, "UPDATE", "ApiClient", String(id), undefined, { ruxsatBerildi: scope });
  refresh();
  return { ok: true };
}

export async function setApiActive(id: string, active: boolean): Promise<ActionState> {
  const s = await requireSession(["DIRECTOR"]);
  const r = await db.apiClient.updateMany({ where: { id: String(id), revokedAt: null, active: !active }, data: { active: !!active } });
  if (!r.count) return GONE;
  await audit(db, s.userId, "STATUS_CHANGE", "ApiClient", String(id), { active: !active }, { active: !!active });
  refresh();
  return { ok: true };
}

/** Yangi kalit: eskisi shu zahoti ishlamay qoladi, ruxsat va jurnal saqlanadi */
export async function rotateApiKey(id: string): Promise<KeyState> {
  const s = await requireSession(["DIRECTOR"]);
  const key = newApiKey();
  const r = await db.apiClient.updateMany({ where: { id: String(id), revokedAt: null }, data: { keyHash: hashApiKey(key), keyHint: key.slice(-4) } });
  if (!r.count) return GONE;
  await audit(db, s.userId, "UPDATE", "ApiClient", String(id), undefined, { kalit: "yangilandi" });
  refresh();
  return { ok: true, key, id: String(id) };
}

/** Butunlay uzish: qaytarib bo'lmaydi, jurnal qoladi */
export async function revokeApiClient(id: string): Promise<ActionState> {
  const s = await requireSession(["DIRECTOR"]);
  const r = await db.apiClient.updateMany({ where: { id: String(id), revokedAt: null }, data: { revokedAt: new Date(), active: false } });
  if (!r.count) return GONE;
  await audit(db, s.userId, "STATUS_CHANGE", "ApiClient", String(id), undefined, { uzildi: true });
  refresh();
  return { ok: true };
}
