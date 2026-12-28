import { canArchive, findCamera, watcher } from "@/lib/kamera/access";
import { archiveRange, fail, taskFail } from "@/lib/kamera/http";
import { runTask } from "@/lib/kamera/tasks";

export const dynamic = "force-dynamic";

/** Registratorda shu oraliqda (ko'pi bilan 24 soat) qaysi paytlar yozilgan. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await watcher(canArchive);
  if (!me) return fail("Arxivni ko'rish uchun ruxsat yo'q", 403);
  const cam = await findCamera((await params).id, me);
  if (!cam) return fail("Kamera topilmadi", 404);
  const range = archiveRange(req, 24 * 3_600_000, "Oraliq 24 soatdan oshmasin");
  if (typeof range === "string") return fail(range, 400);
  const r = await runTask(cam.agentId, "yozuvlar", { ref: cam.ref, ...range });
  if ("error" in r) return taskFail(r);
  const segments = r.ok.map((s) => ({ from: Math.max(Math.trunc(s.from), range.from), to: Math.min(Math.trunc(s.to), range.to) }))
    .filter((s) => s.to > s.from).sort((a, b) => a.from - b.from);
  return Response.json({ segments }, { headers: { "Cache-Control": "private, no-store" } });
}
