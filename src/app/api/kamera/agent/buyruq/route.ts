import { agentFrom, denied } from "@/lib/kamera/agent-auth";
import { hub } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

/** Dastur ochiq ushlab turadigan so'rov: qaysi surat va videolar hozir kerak. */
export async function GET(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  return Response.json(await hub.command(id, new URL(req.url).searchParams.get("v") ?? "", req.signal), { headers: { "Cache-Control": "no-store" } });
}
