"use server";

import { isIPv4 } from "node:net";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma";
import { parseForm, zOpt, zStr, type ActionState } from "@/lib/action";
import { forgetKeys, hashKey, newKey } from "@/lib/kamera/agent-auth";
import { hub, type TaskCode } from "@/lib/kamera/hub";
import { macInstaller, windowsInstaller } from "@/lib/kamera/installer";
import { recorderId, runTask, type CheckedDevice, type FoundDevice } from "@/lib/kamera/tasks";
import { publicOrigin } from "@/lib/public-url";

const refresh = () => revalidatePath("/kameralar", "layout");

export type InstallerState = ActionState & { file?: string; platform?: "windows" | "mac" } | undefined;

/** O'rnatish fayli. `id` berilsa — shu kompyuter uchun yangi kalit (eski fayl va eski nusxa ishlamay qoladi), kameralar saqlanadi. */
export async function makeInstaller(_: InstallerState, fd: FormData): Promise<InstallerState> {
  const s = await requireAction("kamera", "settings");
  const p = parseForm(z.object({ id: zOpt, name: zStr("Kompyuter nomini yozing").pipe(z.string().max(60, "Nom juda uzun")), platform: z.enum(["windows", "mac"]).catch("windows") }), fd);
  if ("error" in p) return p;
  const { origin } = await publicOrigin();
  const key = newKey();
  let file: string;
  try { file = (p.data.platform === "mac" ? macInstaller : windowsInstaller)(origin, key); } // manzil yaramasa xato tashlaydi
  catch (e) { return { error: e instanceof Error ? e.message : "O'rnatish fayli tayyorlanmadi" }; }
  if (p.data.id) {
    const r = await db.cameraAgent.updateMany({ where: { id: p.data.id, active: true }, data: { keyHash: hashKey(key) } });
    if (!r.count) return { error: "Kompyuter topilmadi yoki uzilgan" };
    forgetKeys(); // avval eski nusxa uziladi, keyin iz bo'shaydi — u o'z kalitini qayta qotirib ulgurmasin
    await db.cameraAgent.update({ where: { id: p.data.id }, data: { publicKeyHash: null } });
    hub.setInfo(p.data.id, { version: hub.version(p.data.id) ?? "", publicKey: null }); // yangi nusxa o'z kalitini yuboradi
    await audit(db, s.userId, "UPDATE", "CameraAgent", p.data.id, undefined, { kalit: "yangilandi" });
  } else {
    const a = await db.cameraAgent.create({ data: { name: p.data.name, keyHash: hashKey(key) }, select: { id: true } });
    await audit(db, s.userId, "CREATE", "CameraAgent", a.id, undefined, { name: p.data.name });
  }
  forgetKeys();
  refresh();
  return { ok: true, note: "Fayl yuklab olindi", file, platform: p.data.platform };
}

/** Kompyuterni uzish: kalit darhol ishlamay qoladi, kameralari ro'yxatdan tushadi (yozuv tarixda qoladi). */
export async function disconnectAgent(id: string): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  const r = await db.cameraAgent.updateMany({ where: { id: String(id), active: true }, data: { active: false, disabledAt: new Date() } });
  if (!r.count) return { error: "Kompyuter topilmadi yoki allaqachon uzilgan" };
  forgetKeys();
  hub.drop(String(id));
  await db.cameraEvent.updateMany({ where: { agentId: String(id), endedAt: null }, data: { endedAt: new Date() } });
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
    siteId: zOpt, location: zOpt.pipe(z.string().max(120, "Joylashuv juda uzun").nullable()),
  }), fd);
  if ("error" in p) return p;
  const { id, name, sort, shown, place } = p.data;
  const bruId = place === "LOADING" && p.data.bruId ? p.data.bruId : null;
  if (bruId && !(await db.brigade.count({ where: { id: bruId, isBru: true } }))) return { error: "BRU topilmadi" };
  if (p.data.siteId && !(await db.cameraSite.count({ where: { id: p.data.siteId } }))) return { error: "Obyekt topilmadi" };
  const old = await db.camera.findUnique({ where: { id }, select: { agentId: true, ref: true, name: true, sort: true, hidden: true, place: true, bruId: true, siteId: true, location: true } });
  if (!old) return { error: "Kamera topilmadi" };
  const next = { name, sort, hidden: !shown, place, bruId, ...(fd.has("siteId") ? { siteId: p.data.siteId } : {}), ...(fd.has("location") ? { location: p.data.location } : {}) };
  await db.camera.update({ where: { id }, data: next });
  if (next.hidden) hub.drop(old.agentId, old.ref);
  await audit(db, s.userId, "UPDATE", "Camera", id, { name: old.name, sort: old.sort, hidden: old.hidden, place: old.place, bruId: old.bruId, siteId: old.siteId, location: old.location }, next);
  refresh();
  return { ok: true, note: "Saqlandi" };
}

/* ── Qurilmalar: qidirish, tekshirish, qo'shish (zavod dasturi bajaradi, `lib/kamera/tasks.ts`) ── */

const agentOpen = (id: string) => db.cameraAgent.count({ where: { id: String(id), active: true } });
const NO_AGENT = "Kompyuter topilmadi yoki uzilgan";

/** Faqat ichki tarmoq manzili (10/8, 172.16/12, 192.168/16): nom, tashqi va shu kompyuterning o'z manzili qabul qilinmaydi. */
function privateHost(host: string): boolean {
  if (process.env.INSOF_ENV === "test" && host === process.env.INSOF_KAMERA_SINOV_HOST) return true;
  if (!isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
const port = z.number().int().min(1).max(65_535);
const checkInput = z.object({
  host: z.string().trim().max(60).refine(privateHost, "Ichki tarmoqdagi IP manzilni yozing, masalan 192.168.1.64"),
  port, https: z.boolean(), rtspPort: port.optional(), kind: z.enum(["auto", "hikvision", "dahua", "onvif", "rtsp"]),
  channel: z.number().int().min(1).max(999).optional(),
  // RSA-2048 natijasi doim 256 bayt
  secret: z.string().regex(/^[A-Za-z0-9+/]{342}==$/, "Parol shifrlanmadi — sahifani yangilab qayta urinib ko'ring"),
  at: z.number().int(),
});
export type CheckInput = z.input<typeof checkInput>;

const g = globalThis as typeof globalThis & { __insofKameraChecks?: Map<string, number[]> };
const checks = g.__insofKameraChecks ??= new Map<string, number[]>();
/** Bitta qurilma daqiqasiga 3 martadan ko'p tekshirilmaydi: noto'g'ri parol uni qulflab qo'ymasin */
function tooOften(key: string): boolean {
  const now = Date.now();
  if (checks.size > 500) for (const [k, l] of checks) if (l.every((t) => now - t > 60_000)) checks.delete(k);
  const l = (checks.get(key) ?? []).filter((t) => now - t < 60_000);
  if (l.length >= 3) return true;
  checks.set(key, [...l, now]);
  return false;
}

export async function scanDevices(agentId: string): Promise<{ devices: FoundDevice[] } | { error: string }> {
  const s = await requireAction("kamera", "settings");
  if (!(await agentOpen(agentId))) return { error: NO_AGENT };
  const r = await runTask(String(agentId), "qidir", {});
  await audit(db, s.userId, "UPDATE", "CameraAgent", String(agentId), undefined, { qidiruv: "error" in r ? "xato" : r.ok.length });
  return "error" in r ? { error: r.error } : { devices: r.ok };
}

/** Qurilmaga ulanib ko'rish. `secret` — brauzerda dastur kaliti bilan shifrlangan login va parol, `at` — shifrlangan payt (yorliqda ham bor). */
export async function checkDevice(agentId: string, input: CheckInput): Promise<{ device: CheckedDevice } | { error: string; code?: TaskCode }> {
  const s = await requireAction("kamera", "settings");
  if (!(await agentOpen(agentId))) return { error: NO_AGENT };
  const id = String(agentId);
  if (hub.keyMismatch(id)) return { error: "Dastur kaliti o'zgargan — yangi o'rnatish faylini oling" };
  const p = checkInput.safeParse(input);
  if (!p.success) { const m = p.error.issues[0]; return { error: ["host", "secret"].includes(String(m.path[0])) ? m.message : "Port yoki kanal noto'g'ri" }; }
  if (Math.abs(Date.now() - p.data.at) > 5 * 60_000) return { error: "Kompyuteringiz soati noto'g'ri yoki sahifa eskirgan — tekshirib, qayta urinib ko'ring", code: "expired" };
  if (tooOften(`${id}|${p.data.host}`)) return { error: "Bu qurilma ketma-ket tekshirildi — qulflanib qolmasligi uchun bir daqiqa kuting" };
  const r = await runTask(id, "tekshir", p.data);
  const { host, port: at, kind } = p.data;
  await audit(db, s.userId, "UPDATE", "CameraAgent", id, undefined, { qurilma: `${host}:${at}`, tur: kind, tekshiruv: "error" in r ? r.code ?? "xato" : "ulandi" });
  return "error" in r ? r : { device: r.ok };
}

const addInput = z.object({
  token: z.string().min(1).max(200), name: z.string().trim().min(1, "Qurilma nomini yozing").max(80, "Nom juda uzun"),
  siteId: z.string().max(40).nullish(), location: z.string().trim().max(120, "Joylashuv juda uzun").nullish(),
  channels: z.array(z.object({ ch: z.number().int().min(0).max(9999), name: z.string().trim().max(80, "Kamera nomi juda uzun") })).min(1, "Kamida bitta kamerani belgilang").max(256),
});
export type AddInput = z.input<typeof addInput>;

/** Tekshirilgan qurilmaning tanlangan kanallarini saqlash. Parol qayta yuborilmaydi — dastur uni `token` bo'yicha biladi. */
export async function addDevice(agentId: string, input: AddInput): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  if (!(await agentOpen(agentId))) return { error: NO_AGENT };
  const p = addInput.safeParse(input);
  if (!p.success) { const m = p.error.issues[0].message; return { error: /^(Invalid|Too|Expected|Unrecognized)/.test(m) ? "Ma'lumot noto'g'ri — sahifani yangilang" : m }; }
  const { token, name, channels } = p.data, id = String(agentId), siteId = p.data.siteId || null, location = p.data.location || null;
  if (new Set(channels.map((c) => c.ch)).size !== channels.length) return { error: "Bitta kanal ikki marta tanlangan" };
  if (siteId && !(await db.cameraSite.count({ where: { id: siteId } }))) return { error: "Obyekt topilmadi" };
  const r = await runTask(id, "qosh", { token, name, channels });
  if ("error" in r) return { error: r.code === "duplicate" ? "Bu qurilma allaqachon qo'shilgan" : r.error };
  const rec = r.ok.id;
  hub.markAdded(id, rec);
  // Dasturning holat hisoboti shu kameralarni bizdan oldin ham, keyin ham yozishi mumkin
  await db.$transaction([
    db.camera.createMany({ data: channels.map((c) => ({ agentId: id, ref: `${rec}:${c.ch}`, sourceName: c.name || `Kamera ${c.ch}`, sort: c.ch })), skipDuplicates: true }),
    ...channels.map((c) => db.camera.updateMany({ where: { agentId: id, ref: `${rec}:${c.ch}` }, data: { name: c.name || null, siteId, location, removedAt: null } })),
    audit(db, s.userId, "CREATE", "CameraDevice", rec, undefined, { kompyuter: id, name, siteId, location, kanallar: channels.map((c) => c.ch) }),
  ]);
  refresh();
  return { ok: true, note: `${channels.length} ta kamera qo'shildi` };
}

/** Qurilmani dasturdan o'chirish. Kameralari ro'yxatdan tushadi, nomi va hodisalari saqlanadi. */
export async function removeDevice(agentId: string, recorder: string): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  if (!(await agentOpen(agentId))) return { error: NO_AGENT };
  if (!recorderId.safeParse(recorder).success) return { error: "Qurilma topilmadi" };
  const id = String(agentId);
  const r = await runTask(id, "ochir", { id: recorder });
  if ("error" in r) return { error: r.error };
  const now = new Date();
  const cams = (await db.camera.findMany({ where: { agentId: id, removedAt: null }, select: { id: true, ref: true } })).filter((c) => c.ref.split(":")[0] === recorder);
  const ids = cams.map((c) => c.id);
  await db.$transaction([
    db.camera.updateMany({ where: { id: { in: ids } }, data: { removedAt: now } }),
    db.cameraEvent.updateMany({ where: { cameraId: { in: ids }, endedAt: null }, data: { endedAt: now } }),
    audit(db, s.userId, "DELETE", "CameraDevice", recorder, { kompyuter: id, kameralar: ids.length }),
  ]);
  for (const c of cams) hub.drop(id, c.ref);
  refresh();
  return { ok: true, note: "Qurilma o'chirildi" };
}

/* ── Obyektlar ── */

export async function saveSite(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  const p = parseForm(z.object({
    id: zOpt, name: zStr("Obyekt nomini yozing").pipe(z.string().max(80, "Nom juda uzun")),
    sort: z.coerce.number({ message: "Tartib raqam bo'lsin" }).int("Tartib butun son bo'lsin").min(0, "Tartib 0 dan kichik bo'lmasin").max(9999, "Tartib juda katta").default(0),
    userIds: z.array(z.string().max(40)).max(500).default([]), open: z.string().optional(),
  }), fd);
  if ("error" in p) return p;
  const { id, name, sort, open } = p.data, userIds = open ? [] : [...new Set(p.data.userIds.filter(Boolean))];
  // Noma'lum xodim tushib qolsa ro'yxat bo'shab, obyekt hammaga ochilib ketardi
  if (userIds.length && (await db.user.count({ where: { id: { in: userIds } } })) !== userIds.length) return { error: "Xodimlardan biri topilmadi — sahifani yangilang" };
  const data = { name, sort, userIds };
  try {
    if (id) {
      const old = await db.cameraSite.findUnique({ where: { id }, select: { name: true, sort: true, userIds: true } });
      if (!old) return { error: "Obyekt topilmadi" };
      if (old.userIds.length && !userIds.length && !open) return { error: "Hamma xodim olib tashlansa obyekt hammaga ochiladi. Shuni istasangiz «Cheklovni olib tashlash»ni belgilang" };
      await db.cameraSite.update({ where: { id }, data });
      await audit(db, s.userId, "UPDATE", "CameraSite", id, old, data);
    } else {
      const c = await db.cameraSite.create({ data, select: { id: true } });
      await audit(db, s.userId, "CREATE", "CameraSite", c.id, undefined, data);
    }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { error: "Bunday nomli obyekt bor", field: "name" };
    throw e;
  }
  refresh();
  return { ok: true, note: "Saqlandi" };
}

/** Kamerasi bor obyekt o'chirilmaydi: aks holda cheklangan kameralar egasiz qolardi. */
export async function deleteSite(id: string): Promise<ActionState> {
  const s = await requireAction("kamera", "settings");
  const old = await db.cameraSite.findUnique({ where: { id: String(id) }, select: { name: true, sort: true, userIds: true, _count: { select: { cameras: true } } } });
  if (!old) return { error: "Obyekt topilmadi" };
  const busy = { error: "Bu obyektda kameralar bor — avval ularni boshqa obyektga o'tkazing" };
  // Olib tashlangan qurilma kameralari ekranda ko'rinmaydi — ular obyektni ushlab turmasin
  if (old._count.cameras && await db.camera.count({ where: { siteId: String(id), removedAt: null, agent: { active: true } } })) return busy;
  try {
    await db.$transaction([
      db.camera.updateMany({ where: { siteId: String(id), OR: [{ removedAt: { not: null } }, { agent: { active: false } }] }, data: { siteId: null } }),
      db.cameraSite.delete({ where: { id: String(id) } }),
    ]);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") return busy;
    throw e;
  }
  await audit(db, s.userId, "DELETE", "CameraSite", String(id), { name: old.name, sort: old.sort, userIds: old.userIds });
  refresh();
  return { ok: true, note: "O'chirildi" };
}
