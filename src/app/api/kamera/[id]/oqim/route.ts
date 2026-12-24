import { db } from "@/lib/db";
import { canWatch, findCamera, watcher } from "@/lib/kamera/access";
import { hub, type Viewer } from "@/lib/kamera/hub";
import { parsePerms } from "@/lib/perms-parse";
import { effectiveRole } from "@/lib/tenant";

export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Jonli video (fMP4) — brauzer `MediaSource` ga beradi. Javob birinchi bo'lak kelgach boshlanadi: kodek sarlavhada (`X-Codec`).
 * `sifat=asosiy` — tiniq oqim; `h264=1` — brauzer H.265 ocholmasa zavod kompyuteri o'girib beradi.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await watcher();
  if (!me) return fail("Kameralarni ko'rish uchun ruxsat yo'q", 403);
  const cam = await findCamera((await params).id);
  if (!cam) return fail("Kamera topilmadi", 404);
  const { sessionVersion } = await db.user.findUniqueOrThrow({ where: { id: me.userId }, select: { sessionVersion: true } });
  const q = new URL(req.url).searchParams;

  let ctl!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  let leave: (() => void) | null = null, closed = false;
  const timers: ReturnType<typeof setInterval>[] = [];
  const finish = () => {
    if (closed) return;
    closed = true;
    timers.forEach(clearInterval);
    req.signal.removeEventListener("abort", finish);
    leave?.();
    try { ctl.close(); } catch { /* brauzer uzilgan */ }
  };
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { ctl = c; }, cancel: finish }, { highWaterMark: 0, size: (c) => c!.length });

  const first = await new Promise<{ codec: string } | { error: string }>((ok) => {
    const viewer: Viewer = {
      open: (codec) => ok({ codec }),
      push: (d) => { if (!closed) try { ctl.enqueue(d); } catch { finish(); } },
      backlog: () => Math.max(0, -(ctl.desiredSize ?? 0)),
      end: (error) => { ok({ error: error ?? "Video to'xtadi" }); finish(); },
    };
    const r = hub.watch(cam, { main: q.get("sifat") === "asosiy", h264: q.get("h264") === "1" }, viewer);
    if (typeof r === "string") return ok({ error: r });
    leave = r;
    if (req.signal.aborted) { finish(); return ok({ error: "Bekor qilindi" }); }
    req.signal.addEventListener("abort", () => { finish(); ok({ error: "Bekor qilindi" }); });
  });
  if ("error" in first) { finish(); return fail(first.error, 503); }

  // Video uzoq ochiq turadi: bo'shatilgan yoki ruxsati olingan xodimda 20 soniya ichida uzilsin
  if (!closed) timers.push(setInterval(async () => {
    try {
      const u = await db.user.findUnique({ where: { id: me.userId }, select: { isActive: true, sessionVersion: true, role: true, perms: true } });
      if (!u?.isActive || u.sessionVersion !== sessionVersion || !canWatch({ role: effectiveRole(u.role), perms: parsePerms(u.perms) })) finish();
    } catch { finish(); }
  }, 20_000));

  return new Response(body, { headers: {
    "Content-Type": "video/mp4", "X-Codec": first.codec, "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
