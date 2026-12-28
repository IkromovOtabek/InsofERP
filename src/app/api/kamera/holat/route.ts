import { canPlayback, visibleCameras, watcher } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

/** Kameralar sahifasi ochiq turganda har necha soniyada: aloqa holati va oxirgi surat vaqti. Suratlar shu so'rov tufayli yangilanadi:
 * `k` — hozir ekranda ko'rinib turgan kameralar (vergul bilan), faqat shularning surati zavoddan so'raladi. */
export async function GET(req: Request) {
  const me = await watcher(canPlayback);
  if (!me) return new Response(null, { status: 403 });
  const cams = await visibleCameras(me);
  const k = new URL(req.url).searchParams.get("k");
  const seen = k === null ? null : new Set(k.split(","));
  hub.wantShots(seen ? cams.filter((c) => seen.has(c.id)) : cams);
  return Response.json(cams.map((c) => ({ id: c.id, online: hub.online(c.agentId, c.ref), shot: hub.shot(c.agentId, c.ref)?.at ?? null, agent: hub.alive(c.agentId), recording: hub.recording(c.agentId, c.ref) })), { headers: { "Cache-Control": "private, no-store" } });
}
