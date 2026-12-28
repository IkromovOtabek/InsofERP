import { z } from "zod";
import { agentFrom, denied, hideLogin, readBody } from "@/lib/kamera/agent-auth";
import { hub, MAX_RESULT } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

const failed = z.object({
  error: z.string().min(1).transform((s) => hideLogin(s).slice(0, 300)),
  code: z.enum(["auth", "locked", "offline", "unsupported", "duplicate", "expired"]).optional().catch(undefined),
});

/** `buyruq` dagi vazifa natijasi. Kechikkan, takror yoki begona natija tanasi o'qilmaydi va jim qabul qilinadi — dastur qayta yubormasin. */
export async function POST(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  const task = new URL(req.url).searchParams.get("id") ?? "";
  if (!hub.pending(id, task)) return new Response(null, { status: 204 });
  const raw = await readBody(req, MAX_RESULT);
  let json: unknown = null;
  try { json = raw && JSON.parse(new TextDecoder().decode(raw)); } catch { /* pastda 400 */ }
  const bad = failed.safeParse(json);
  if (bad.success) hub.settle(id, task, bad.data);
  else if (json && typeof json === "object" && "ok" in json) hub.settle(id, task, { ok: json.ok }); // qiymat shakli — `lib/kamera/tasks.ts`
  else {
    hub.settle(id, task, { error: "Zavoddagi kamera dasturi tushunarsiz javob berdi" });
    return new Response(null, { status: 400 });
  }
  return new Response(null, { status: 204 });
}
