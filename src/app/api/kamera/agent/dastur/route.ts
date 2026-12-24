import { agentFrom, denied } from "@/lib/kamera/agent-auth";
import { agentSource } from "@/lib/kamera/installer";

export const dynamic = "force-dynamic";

/** Dastur fayli — o'rnatish fayli shu yerdan yuklaydi (kalit bilan). */
export async function GET(req: Request) {
  if (!(await agentFrom(req))) return denied();
  return new Response(new Uint8Array(await agentSource()), { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" } });
}
