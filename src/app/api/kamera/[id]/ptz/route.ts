import { z } from "zod";
import { auditView, canPtz, findCamera, watcher } from "@/lib/kamera/access";
import { readBody } from "@/lib/kamera/agent-auth";
import { fail, sameOrigin, taskFail } from "@/lib/kamera/http";
import { runTask } from "@/lib/kamera/tasks";

export const dynamic = "force-dynamic";

const axis = z.number().int().min(-100).max(100);
const body = z.object({ pan: axis, tilt: axis, zoom: axis });

/** Kamera → oxirgi harakat buyrug'i vaqti: sekundiga ko'pi bilan 5 ta */
const last = new Map<string, number>();
const GAP = 180;

/** Kamerani burish: tezlik −100…100, hammasi 0 — to'xtash. Buyruq kelmay qolsa dastur 1,5 soniyada o'zi to'xtatadi. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return fail("So'rov rad etildi", 403);
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) return fail("Buyruq noto'g'ri", 415);
  const me = await watcher(canPtz);
  if (!me) return fail("Kamerani boshqarish uchun ruxsat yo'q", 403);
  const cam = await findCamera((await params).id, me);
  if (!cam) return fail("Kamera topilmadi", 404);
  const raw = await readBody(req, 1024);
  let json: unknown = null;
  try { json = raw && JSON.parse(new TextDecoder().decode(raw)); } catch { /* pastda 400 */ }
  const p = body.safeParse(json);
  if (!p.success) return fail("Buyruq noto'g'ri", 400);
  if ((cam.info as { ptz?: boolean | null } | null)?.ptz === false) return fail("Bu kamera burilmaydi", 409);
  const now = Date.now();
  if (p.data.pan || p.data.tilt || p.data.zoom) { // to'xtatish hech qachon rad etilmaydi
    if (now - (last.get(cam.id) ?? 0) < GAP) return fail("Buyruqlar juda tez kelyapti", 429);
    last.set(cam.id, now);
  }
  await auditView(me, cam.id, "ptz");
  const r = await runTask(cam.agentId, "ptz", { ref: cam.ref, ...p.data });
  return "error" in r ? taskFail(r) : new Response(null, { status: 204 });
}
