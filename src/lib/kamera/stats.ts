import type { Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { eventWhere, visibleCameras } from "./access";
import { hub } from "./hub";

export type CameraStats = {
  total: number; online: number; offline: number; unknown: number;
  /** Registrator yozayotgani tasdiqlangan / bilib bo'lmaydigan kameralar */
  recording: number; recordingUnknown: number;
  eventsToday: number;
  recentDown: { id: string; name: string; at: Date; endedAt: Date | null }[];
};

const DAY = 86_400_000, TASHKENT = 5 * 3_600_000;
/** Bugungi kun boshi — Asia/Tashkent (UTC+5, yozgi vaqt yo'q), server vaqtidan qat'i nazar. */
export const tashkentToday = (now = Date.now()) => new Date(Math.floor((now + TASHKENT) / DAY) * DAY - TASHKENT);

/** «Umumiy» sahifasi raqamlari — xodim ko'ra oladigan kameralar bo'yicha. */
export async function cameraStats(s: Session): Promise<CameraStats> {
  const where = await eventWhere(s);
  const [cams, eventsToday, down] = await Promise.all([
    visibleCameras(s),
    db.cameraEvent.count({ where: { AND: [where, { at: { gte: tashkentToday() } }] } }),
    db.cameraEvent.findMany({
      where: { AND: [where, { type: { in: ["CAMERA_DOWN", "AGENT_DOWN"] } }] }, orderBy: { at: "desc" }, take: 10,
      select: { id: true, at: true, endedAt: true, agent: { select: { name: true } }, camera: { select: { name: true, sourceName: true } } },
    }),
  ]);
  const online = cams.map((c) => hub.online(c.agentId, c.ref)), rec = cams.map((c) => hub.recording(c.agentId, c.ref));
  const n = (list: (boolean | null)[], v: boolean | null) => list.filter((x) => x === v).length;
  return {
    total: cams.length, online: n(online, true), offline: n(online, false), unknown: n(online, null),
    recording: n(rec, true), recordingUnknown: n(rec, null), eventsToday,
    recentDown: down.map((e) => ({ id: e.id, name: e.camera ? e.camera.name || e.camera.sourceName : e.agent.name, at: e.at, endedAt: e.endedAt })),
  };
}
