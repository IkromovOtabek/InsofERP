import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma";
import { notifyUsers } from "@/lib/notify";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";
import { escapeMd, sendTextToUsers } from "@/lib/telegram/notify";
import { effectiveRole } from "@/lib/tenant";
import { hub } from "./hub";

/**
 * Kameralar uzilishi: zavod kompyuteri yoki kamera aloqadan chiqsa — kameralarni sozlay oladiganlarga (sukut: direktor)
 * bildirishnoma va Telegram. Har uzilishga bitta xabar (`alertedAt`), tiklanganda yana bitta. Kechasi ham yuboriladi.
 * Hech qachon ishlamagan kamera (registratordagi bo'sh kanal) haqida xabar berilmaydi (`Camera.wasOnline`).
 */

/** Qisqa uzilish (qayta yuklash, tarmoq tebranishi) xabarga aylanmasin */
const CAMERA_DOWN_MS = 5 * 60_000;
const AGENT_DOWN_MS = 12 * 60_000; // `lastSeenAt` 5 daqiqada bir yoziladi

const g = globalThis as typeof globalThis & { __insofKameraDown?: Map<string, number> };
/** Kamera id → uzilgan deb birinchi ko'ringan vaqt */
const down = g.__insofKameraDown ??= new Map<string, number>();

/**
 * Kameralar hodisasini yozish — «Hodisalar» sahifasi uchun yagona kirish joyi (keyin: mashina raqami, harakat, reys).
 * Uzilish (`*_DOWN`) tugaguncha bitta bo'ladi: ochig'i bor bo'lsa ikkinchisi yozilmaydi.
 */
export async function recordEvent(e: { agentId: string; cameraId?: string | null; type: string; at: Date; data?: Prisma.InputJsonValue }): Promise<void> {
  const cameraId = e.cameraId ?? null;
  if (e.type.endsWith("_DOWN") && await db.cameraEvent.count({ where: { agentId: e.agentId, cameraId, type: e.type, endedAt: null } })) return;
  await db.cameraEvent.create({ data: { ...e, cameraId } });
}
const closeEvents = (where: Prisma.CameraEventWhereInput, endedAt: Date) => db.cameraEvent.updateMany({ where: { ...where, endedAt: null }, data: { endedAt } });

async function tell(agentId: string, title: string, body: string) {
  const users = await db.user.findMany({ where: { isActive: true }, select: { id: true, role: true, perms: true } });
  const ids = users.filter((u) => u.role !== "SUPERADMIN" && canDo({ role: effectiveRole(u.role), perms: parsePerms(u.perms) }, "kamera", "settings")).map((u) => u.id);
  await notifyUsers(ids, { type: "CAMERA_STATUS", title, body, link: { key: "kameralar", id: agentId } });
  await sendTextToUsers(ids, `*${escapeMd(title)}*\n${escapeMd(body)}`);
}
const names = (list: { name: string | null; sourceName: string }[]) => {
  const n = list.map((c) => c.name || c.sourceName);
  return n.length > 8 ? `${n.slice(0, 8).join(", ")} va yana ${n.length - 8} ta` : n.join(", ");
};

export async function checkCameras(now = new Date()): Promise<void> {
  const agents = await db.cameraAgent.findMany({
    where: { active: true, lastSeenAt: { not: null } },
    select: {
      id: true, name: true, lastSeenAt: true, alertedAt: true,
      cameras: { where: { hidden: false, removedAt: null }, select: { id: true, ref: true, name: true, sourceName: true, wasOnline: true, alertedAt: true } },
    },
  });
  for (const a of agents) {
    if (!hub.alive(a.id)) {
      for (const c of a.cameras) down.delete(c.id);
      if (a.alertedAt || now.getTime() - a.lastSeenAt!.getTime() < AGENT_DOWN_MS) continue;
      // Shartli yozuv: ikki jarayon bir vaqtda tekshirsa ham xabar bitta
      const { count } = await db.cameraAgent.updateMany({ where: { id: a.id, active: true, alertedAt: null }, data: { alertedAt: now } });
      if (count) {
        await recordEvent({ agentId: a.id, type: "AGENT_DOWN", at: a.lastSeenAt! });
        await tell(a.id, "Kameralar bilan aloqa uzildi", `${a.name}: kompyuter o'chgan yoki internet yo'q. Kameralar ERP'da ko'rinmaydi.`);
      }
      continue;
    }
    if (a.alertedAt) {
      const { count } = await db.cameraAgent.updateMany({ where: { id: a.id, alertedAt: { not: null } }, data: { alertedAt: null } });
      if (count) {
        await closeEvents({ agentId: a.id, type: "AGENT_DOWN" }, now);
        await tell(a.id, "Kameralar bilan aloqa tiklandi", a.name);
      }
    }
    if (!hub.known(a.id)) continue;

    const fresh: string[] = [], lost: typeof a.cameras = [], back: typeof a.cameras = [];
    for (const c of a.cameras) {
      if (hub.online(a.id, c.ref) !== false) {
        down.delete(c.id);
        if (!c.wasOnline) fresh.push(c.id);
        if (c.alertedAt) back.push(c);
      } else if (c.wasOnline && !c.alertedAt) {
        const since = down.get(c.id) ?? now.getTime();
        down.set(c.id, since);
        if (now.getTime() - since >= CAMERA_DOWN_MS) lost.push(c);
      }
    }
    if (fresh.length) await db.camera.updateMany({ where: { id: { in: fresh } }, data: { wasOnline: true } });
    if (lost.length) {
      const { count } = await db.camera.updateMany({ where: { id: { in: lost.map((c) => c.id) }, alertedAt: null }, data: { alertedAt: now } });
      if (count) for (const c of lost) await recordEvent({ agentId: a.id, cameraId: c.id, type: "CAMERA_DOWN", at: new Date(down.get(c.id)!) });
      if (count) await tell(a.id, lost.length === 1 ? "Kamera ishlamayapti" : `${lost.length} ta kamera ishlamayapti`, names(lost));
    }
    if (back.length) {
      const { count } = await db.camera.updateMany({ where: { id: { in: back.map((c) => c.id) }, alertedAt: { not: null } }, data: { alertedAt: null } });
      if (count) await closeEvents({ cameraId: { in: back.map((c) => c.id) }, type: "CAMERA_DOWN" }, now);
      if (count) await tell(a.id, back.length === 1 ? "Kamera tiklandi" : `${back.length} ta kamera tiklandi`, names(back));
    }
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
export function startCameraWatch() {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    checkCameras().catch((e) => console.error("[kamera]", e instanceof Error ? e.message : e)).finally(() => { running = false; });
  }, 60_000);
  timer.unref?.();
}
