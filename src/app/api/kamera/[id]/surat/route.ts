import { canPlayback, findCamera, watcher } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await watcher(canPlayback);
  if (!me) return new Response(null, { status: 403 });
  const cam = await findCamera((await params).id, me);
  const s = cam && hub.shot(cam.agentId, cam.ref);
  if (!s) return new Response(null, { status: 404 });
  return new Response(s.data, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" } });
}
