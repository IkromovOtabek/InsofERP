import { z } from "zod";
import { db } from "@/lib/db";
import { agentFrom, denied, hideLogin, publicKeyHash, readBody } from "@/lib/kamera/agent-auth";
import { hub } from "@/lib/kamera/hub";
import { recorderId, streamInfo } from "@/lib/kamera/tasks";

export const dynamic = "force-dynamic";

const known = z.boolean().nullable().catch(null);
/** 1.4 dan boshlab: kamera imkoniyatlari (null — noma'lum) */
const info = z.object({ main: streamInfo, sub: streamInfo, ptz: known, audio: known, archive: known });
const text = (n: number) => z.string().max(2000).transform((s) => s.slice(0, n));
const body = z.object({
  version: text(20), platform: text(80),
  publicKey: z.string().max(1000).regex(/^[A-Za-z0-9+/]+={0,2}$/).nullish().catch(null),
  recorders: z.array(z.object({
    id: recorderId, brand: text(40), model: text(120), host: text(120), error: text(2000).transform((s) => hideLogin(s).slice(0, 300)).nullable(), channels: z.number().int().min(0).max(1000),
    type: text(20).nullish().catch(null), serial: text(80).nullish().catch(null),
  })).max(50),
  cameras: z.array(z.object({ ref: z.string().regex(/^[\w-]{1,40}:\d{1,4}$/), name: text(120), online: z.boolean().nullable(), info: info.nullish().catch(null), recording: known.optional() })).max(500),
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
    const old = new Map((await tx.camera.findMany({ where: { agentId: id }, select: { id: true, ref: true, sourceName: true, info: true, removedAt: true } })).map((c) => [c.ref, c]));
    const fresh = cameras.filter((c) => !old.has(c.ref));
    if (fresh.length) await tx.camera.createMany({ data: fresh.map((c) => ({ agentId: id, ref: c.ref, sourceName: c.name, sort: Number(c.ref.split(":")[1]), info: c.info ?? undefined })), skipDuplicates: true });
    for (const c of cameras) {
      const o = old.get(c.ref);
      if (!o) continue;
      const had = info.safeParse(o.info); // jsonb kalitlar tartibini saqlamaydi — bir xil shaklga keltirib solishtiriladi
      const learned = c.info && JSON.stringify(c.info) !== JSON.stringify(had.success ? had.data : null) ? c.info : undefined;
      if (o.sourceName !== c.name || learned || o.removedAt) await tx.camera.update({ where: { id: o.id }, data: { sourceName: c.name, info: learned, removedAt: null } });
    }
    // Faqat registrator dasturdan olib tashlansa kameralari yashirinadi (`removedAt`) — nomi, obyekti va hodisalari saqlanadi,
    // qaytsa tiklanadi. Registrator turib, kanali ko'rinmay qolsa (uzilish, chala javob) — «aloqa yo'q» bo'lib turaveradi
    const present = new Set(recorders.map((r) => r.id));
    const gone = [...old.values()].filter((c) => !c.removedAt && !present.has(c.ref.split(":")[0]) && !hub.justAdded(id, c.ref.split(":")[0]));
    if (gone.length) await tx.camera.updateMany({ where: { id: { in: gone.map((c) => c.id) } }, data: { removedAt: new Date() } });
    await tx.cameraAgent.update({ where: { id }, data: { version, platform, recorders } });
  });
  // Qurilma paroli shu kalit bilan shifrlanadi: birinchi kelgani qotiriladi, keyin boshqasi kelsa — parol so'ralmaydi
  const publicKey = p.data.publicKey ?? null;
  let keyMismatch = false;
  if (publicKey) {
    const hash = publicKeyHash(publicKey);
    await db.cameraAgent.updateMany({ where: { id, publicKeyHash: null }, data: { publicKeyHash: hash } });
    keyMismatch = !(await db.cameraAgent.count({ where: { id, publicKeyHash: hash } }));
    if (keyMismatch) console.error("[kamera] dastur kaliti o'zgargan:", id);
  }
  hub.setInfo(id, { version, publicKey: keyMismatch ? null : publicKey, keyMismatch });
  hub.setOnline(id, cameras);
  return new Response(null, { status: 204 });
}
