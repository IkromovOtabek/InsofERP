import { agentFrom, denied, hideLogin, readBody } from "@/lib/kamera/agent-auth";
import { hub, MAX_CHUNK } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

/** Jonli video bo'lagi (fMP4). 410 — ko'ruvchi qolmagan, dastur uzatishni to'xtatadi. */
export async function POST(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  const q = new URL(req.url).searchParams, sid = q.get("sid") ?? "", error = q.get("xato"), kind = q.get("tur");
  if (error) {
    hub.failStream(id, sid, hideLogin(error).slice(0, 200));
    return new Response(null, { status: 204 });
  }
  const data = await readBody(req, MAX_CHUNK);
  if (!data?.length || (kind !== "bosh" && kind !== "kalit" && kind !== "davom")) return new Response(null, { status: 400 });
  const codec = req.headers.get("x-codec") ?? undefined;
  const ok = await hub.putFragment(id, sid, { kind, data, codec: codec && /^[\w.]{4,60}(,[\w.]{4,60})?$/.test(codec) ? codec : undefined });
  return new Response(null, { status: ok ? 204 : 410 });
}
