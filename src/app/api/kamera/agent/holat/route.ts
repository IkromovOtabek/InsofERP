import { z } from "zod";
import { db } from "@/lib/db";
import { agentFrom, denied, readBody } from "@/lib/kamera/agent-auth";
import { hub } from "@/lib/kamera/hub";

export const dynamic = "force-dynamic";

const text = (n: number) => z.string().max(2000).transform((s) => s.slice(0, n));
const body = z.object({
  version: text(20), platform: text(80),
  recorders: z.array(z.object({ id: text(40), brand: text(40), model: text(120), host: text(120), error: text(300).nullable(), channels: z.number().int().min(0).max(1000) })).max(50),
  cameras: z.array(z.object({ ref: z.string().regex(/^[\w-]{1,40}:\d{1,4}$/), name: text(120), online: z.boolean().nullable() })).max(500),
});

/** Registratorlar va kameralar ro'yxati. Bazaga faqat o'zgargani yoziladi; aloqa holati xotirada. */
export async function POST(req: Request) {
  const id = await agentFrom(req);
  if (!id) return denied();
  const raw = await readBody(req, 512 * 1024);
  let json: unknown = null;
  try { json = raw && JSON.parse(new TextDecoder().decode(raw)); } catch { /* pastda 400 */ }
  const p = body.safeParse(json);
  if (!p.success) return new Response(null, { status: 400 });
  const { cameras, recorders, version, platform } = p.data;

  await db.$transaction(async (tx) => {
    const old = new Map((await tx.camera.findMany({ where: { agentId: id }, select: { id: true, ref: true, sourceName: true } })).map((c) => [c.ref, c]));
    const fresh = cameras.filter((c) => !old.has(c.ref));
    if (fresh.length) await tx.camera.createMany({ data: fresh.map((c) => ({ agentId: id, ref: c.ref, sourceName: c.name, sort: Number(c.ref.split(":")[1]) })), skipDuplicates: true });
    for (const c of cameras) {
      const o = old.get(c.ref);
      if (o && o.sourceName !== c.name) await tx.camera.update({ where: { id: o.id }, data: { sourceName: c.name } });
    }
    // Faqat registrator dasturdan olib tashlansa kameralari ham ketadi. Registrator turib, kanali ko'rinmay qolsa (uzilish,
    // chala javob) — yozuv qoladi («aloqa yo'q»): ERP'da berilgan nom va tartib yo'qolmasin
    const known = new Set(recorders.map((r) => r.id));
    const gone = [...old.values()].filter((c) => !known.has(c.ref.split(":")[0]));
    if (gone.length) await tx.camera.deleteMany({ where: { id: { in: gone.map((c) => c.id) } } });
    await tx.cameraAgent.update({ where: { id }, data: { version, platform, recorders } });
  });
  hub.setOnline(id, cameras);
  return new Response(null, { status: 204 });
}
