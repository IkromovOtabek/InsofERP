import { getSession, type Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";
import { companySuspension, effectiveRole } from "@/lib/tenant";
import type { Prisma } from "@/generated/prisma";

type Who = Pick<Session, "role" | "perms">;

/** Jonli ko'rish huquqi — «Kameralar» sahifasi bilan bir xil qoida (sukut: faqat direktor). */
export const canWatch = (s: Who) => pathAllowed("/kameralar", s.role, s.perms);
/** «Arxiv» oynasi: kunlik yozuvlar chizig'i. Reys kartasidagi yozuv uchun `canWatch` ham yetadi. */
export const canArchive = (s: Who) => pathAllowed("/kameralar/arxiv", s.role, s.perms);
export const canManage = (s: Who) => canDo(s, "kamera", "settings");
export const canPtz = (s: Who) => canWatch(s) && canDo(s, "kamera", "ptz");
export const canDownload = (s: Who) => (canWatch(s) || canArchive(s)) && canDo(s, "kamera", "download");
/** Kamera yozuvi yoki surati: jonli yoki arxiv huquqidan biri */
export const canPlayback = (s: Who) => canWatch(s) || canArchive(s);
/** Arxiv huquqi yo'q xodim yozuvni faqat reys kartasidan ochadi — demak faqat yuklash va darvoza kameralarida */
export const canReplay = (s: Who, cam: { place: string | null }) => canArchive(s) || (canWatch(s) && !!cam.place);

export async function watcher(allowed: (s: Who) => boolean = canWatch): Promise<Session | null> {
  const s = await getSession();
  return s && allowed(s) ? s : null;
}

type Viewer = Pick<Session, "userId" | "role" | "perms">;
/**
 * Obyekt chegarasi: obyektga xodimlar biriktirilgan bo'lsa kamerasini faqat o'shalar ko'radi. Direktor va kameralarni
 * sozlaydiganlar — hammasini. Birorta obyekt cheklangan bo'lsa, obyekti hali belgilanmagan (masalan yangi ulangan) kamera ham
 * faqat sozlaydiganlarga ko'rinadi. Uzilgan dastur, yashirilgan va olib tashlangan kameralar hech kimga chiqmaydi.
 */
async function cameraWhere(s: Viewer): Promise<Prisma.CameraWhereInput> {
  const base: Prisma.CameraWhereInput = { hidden: false, removedAt: null, agent: { active: true } };
  if (canManage(s)) return base;
  const limited = await db.cameraSite.count({ where: { userIds: { isEmpty: false } } });
  return { ...base, OR: [{ site: { userIds: { isEmpty: true } } }, { site: { userIds: { has: s.userId } } }, ...(limited ? [] : [{ siteId: null }])] };
}

export const visibleCameras = async (s: Viewer) => db.camera.findMany({
  where: await cameraWhere(s),
  orderBy: [{ sort: "asc" }, { createdAt: "asc" }, { ref: "asc" }],
  select: { id: true, agentId: true, ref: true, name: true, sourceName: true, place: true, bruId: true, siteId: true, site: { select: { id: true, name: true, sort: true } }, location: true, info: true },
});

export const findCamera = async (id: string, s: Viewer) => db.camera.findFirst({
  where: { AND: [{ id }, await cameraWhere(s)] },
  select: { id: true, agentId: true, ref: true, name: true, sourceName: true, place: true, info: true },
});

/** Hodisalar sharti: ko'rinadigan kameralarniki; kompyuter uzilishi — shu kompyuterda ko'rinadigan kamerasi borlarga. */
export async function eventWhere(s: Viewer): Promise<Prisma.CameraEventWhereInput> {
  const cam = await cameraWhere(s);
  return { OR: [{ camera: cam }, { cameraId: null, agent: { active: true, ...(canManage(s) ? {} : { cameras: { some: cam } }) } }] };
}

/**
 * Uzoq ochiq turadigan uzatish (video, devor) uchun qayta tekshiruv: bo'shatilgan, paroli almashgan, ruxsati yoki obyekti
 * olingan xodimga berilgan kameralardan qaysilari hali ochiq. Bo'sh to'plam — uzatish to'xtatilsin.
 */
export async function recheck(me: Session, allowed: (s: Who) => boolean): Promise<(ids: string[]) => Promise<Set<string>>> {
  const { sessionVersion } = await db.user.findUniqueOrThrow({ where: { id: me.userId }, select: { sessionVersion: true } });
  return async (ids) => {
    const u = await db.user.findUnique({ where: { id: me.userId }, select: { isActive: true, sessionVersion: true, role: true, perms: true } });
    if (!u?.isActive || u.sessionVersion !== sessionVersion || (me.role !== "SUPERADMIN" && (await companySuspension()))) return new Set();
    const s = { userId: me.userId, role: effectiveRole(u.role), perms: parsePerms(u.perms) };
    if (!allowed(s)) return new Set();
    return new Set((await db.camera.findMany({ where: { AND: [{ id: { in: ids } }, await cameraWhere(s)] }, select: { id: true } })).map((c) => c.id));
  };
}

const g = globalThis as typeof globalThis & { __insofKameraViews?: Map<string, number> };
const views = g.__insofKameraViews ??= new Map<string, number>();
const VIEW_MS = 10 * 60_000;

/** Kim qaysi kamerani ko'rgani — «Amallar tarixi»ga. Xodim + kamera + tur bo'yicha 10 daqiqada bitta yozuv. */
export async function auditView(s: Pick<Session, "userId">, cameraId: string | string[], kind: "jonli" | "arxiv" | "yuklab" | "ptz", after?: Record<string, unknown>): Promise<void> {
  const now = Date.now();
  if (views.size > 2000) for (const [k, at] of views) if (now - at > VIEW_MS) views.delete(k);
  // Yuklab olish har safar yoziladi: video ERP'dan tashqariga chiqadi
  const fresh = [cameraId].flat().filter((id) => kind === "yuklab" || now - (views.get(`${s.userId}|${id}|${kind}`) ?? 0) > VIEW_MS);
  if (!fresh.length) return;
  for (const id of fresh) views.set(`${s.userId}|${id}|${kind}`, now);
  try {
    await db.auditLog.createMany({ data: fresh.map((id) => ({ userId: s.userId, action: "VIEW", entity: "Camera", entityId: id, after: { tur: kind, ...after } })) });
  } catch (e) {
    for (const id of fresh) views.delete(`${s.userId}|${id}|${kind}`);
    throw e;
  }
}
