import { agentFrom, denied, readBody } from "@/lib/kamera/agent-auth";
import { hub, MAX_SHOT } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

export async function PUT(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  const b = await readBody(req, MAX_SHOT);
  if (!b || b[0] !== 0xff || b[1] !== 0xd8) return new Response(null, { status: 400 }); // faqat JPEG
  hub.putShot(id, new URL(req.url).searchParams.get("ref") ?? "", b);
  return new Response(null, { status: 204 });
}
