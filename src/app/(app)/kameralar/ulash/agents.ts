import { db } from "@/lib/db";
import { hub } from "@/lib/kamera/hub";

export type Recorder = { id: string; brand: string; model: string; host: string; error: string | null; channels: number; type?: string | null; serial?: string | null };
/** Shu versiyadan boshlab qurilmalar ERP ichidan qidiriladi va ulanadi */
const MIN_VERSION = [1, 4];

const fresh = (v: string | null) => { const [a = 0, b = 0] = (v ?? "").split(".").map(Number); return a > MIN_VERSION[0]! || (a === MIN_VERSION[0] && b >= MIN_VERSION[1]!); };
/** «ab12 cd34 …» — kompyuterdagi 8377 sahifasida ham shu ko'rinishda */
const mark = (hash: string | null) => hash?.slice(0, 16).match(/.{4}/g)?.join(" ") ?? null;

/** Zavod kompyuterlari — ulash ustasi va «Qurilmalar» uchun bir xil ko'rinishda. */
export async function loadAgents() {
  const list = await db.cameraAgent.findMany({
    where: { active: true }, orderBy: { createdAt: "asc" },
    select: { id: true, name: true, version: true, platform: true, lastSeenAt: true, recorders: true, publicKeyHash: true, cameras: { where: { removedAt: null }, orderBy: [{ sort: "asc" }, { ref: "asc" }], select: { id: true, ref: true, name: true, sourceName: true, hidden: true } } },
  });
  return list.map(({ publicKeyHash, recorders, ...a }) => ({
    ...a, recorders: (recorders ?? []) as Recorder[],
    alive: hub.alive(a.id), fresh: fresh(a.version), publicKey: hub.publicKey(a.id), keyMismatch: hub.keyMismatch(a.id), mark: mark(publicKeyHash),
  }));
}
