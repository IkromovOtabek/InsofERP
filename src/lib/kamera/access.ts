import { getSession, type Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { pathAllowed } from "@/lib/nav";

/** Jonli ko'rish huquqi — «Kameralar» sahifasi bilan bir xil qoida (sukut: faqat direktor). */
export const canWatch = (s: Pick<Session, "role" | "perms">) => pathAllowed("/kameralar", s.role, s.perms);

export async function watcher(): Promise<Session | null> {
  const s = await getSession();
  return s && canWatch(s) ? s : null;
}

/** Ko'rinadigan kameralar: uzilgan dastur va yashirilgan kameralar chiqmaydi. */
export const visibleCameras = () => db.camera.findMany({
  where: { hidden: false, agent: { active: true } },
  orderBy: [{ sort: "asc" }, { createdAt: "asc" }, { ref: "asc" }],
  select: { id: true, agentId: true, ref: true, name: true, sourceName: true, place: true, bruId: true },
});

export const findCamera = (id: string) => db.camera.findFirst({
  where: { id, hidden: false, agent: { active: true } },
  select: { id: true, agentId: true, ref: true },
});
