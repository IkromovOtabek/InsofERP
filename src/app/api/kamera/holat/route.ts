import { visibleCameras, watcher } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

/** Kameralar sahifasi ochiq turganda har necha soniyada: aloqa holati va oxirgi surat vaqti. Suratlar shu so'rov tufayli yangilanadi. */
export async function GET() {
  if (!(await watcher())) return new Response(null, { status: 403 });
  const cams = await visibleCameras();
  hub.wantShots(cams);
  return Response.json(cams.map((c) => ({ id: c.id, online: hub.online(c.agentId, c.ref), shot: hub.shot(c.agentId, c.ref)?.at ?? null, agent: hub.alive(c.agentId) })), { headers: { "Cache-Control": "private, no-store" } });
}
