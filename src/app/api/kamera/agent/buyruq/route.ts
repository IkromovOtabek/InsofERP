import { agentFrom, denied } from "@/lib/kamera/agent-auth";
import { hub } from "@/lib/kamera/hub";
import { agentBuild } from "@/lib/kamera/installer";

export const dynamic = "force-dynamic";

/** Dastur ochiq ushlab turadigan so'rov: qaysi surat va videolar hozir kerak. */
export async function GET(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  const cmd = await hub.command(id, new URL(req.url).searchParams.get("v") ?? "", req.signal);
  // `build` — ERP'dagi dastur nusxasi: farq qilsa zavod kompyuteri o'zini yangilaydi
  return Response.json({ ...cmd, build: await agentBuild() }, { headers: { "Cache-Control": "no-store" } });
}
