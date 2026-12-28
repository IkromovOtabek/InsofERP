import { db } from "@/lib/db";
import { auditView, canPlayback, canReplay, canWatch, findCamera, recheck, watcher } from "@/lib/kamera/access";
import { atLeast, hub, UPDATING, type Viewer } from "@/lib/kamera/hub";
import { fail } from "@/lib/kamera/http";

export const dynamic = "force-dynamic";

/** Bitta so'rovda uzatiladigan yozuv uzunligi */
const ARCHIVE_MS = 30 * 60_000;

/**
 * Jonli video (fMP4) — brauzer `MediaSource` ga beradi. Javob birinchi bo'lak kelgach boshlanadi: kodek sarlavhada (`X-Codec`).
 * `sifat=asosiy` — tiniq oqim; `h264=1` — brauzer H.265 ocholmasa zavod kompyuteri o'girib beradi.
 * `ovoz=1` — ovoz bilan (kodek satrida `mp4a.40.2`). `vaqt` (ms) — jonli emas, registratordagi yozuv shu paytdan
 * (`ARCHIVE_MS` davomida); `tezlik` — yozuvni 0.5, 1, 2 yoki 4 marta tezlikda uzatish (video ichidagi vaqt o'zgarmaydi).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const q = new URL(req.url).searchParams;
  const allowed = q.has("vaqt") ? canPlayback : canWatch;
  const me = await watcher(allowed);
  if (!me) return fail("Kameralarni ko'rish uchun ruxsat yo'q", 403);
  const cam = await findCamera((await params).id, me);
  if (!cam) return fail("Kamera topilmadi", 404);
  const still = await recheck(me, allowed);
  const from = q.has("vaqt") ? Math.trunc(Number(q.get("vaqt"))) : undefined;
  const speed = q.has("tezlik") ? Number(q.get("tezlik")) : 1;
  if (![0.5, 1, 2, 4].includes(speed)) return fail("Tezlik noto'g'ri", 400);
  if (from !== undefined) {
    if (!canReplay(me, cam)) return fail("Arxivni ko'rish uchun ruxsat yo'q", 403);
    if (!(from > Date.now() - 366 * 86_400_000 && from < Date.now() - 5_000)) return fail("Yozuv vaqti noto'g'ri", 400);
    // Eski dastur `from` ni tushunmaydi va jonli tasvirni yozuv deb yuborardi
    const a = await db.cameraAgent.findUnique({ where: { id: cam.agentId }, select: { version: true } });
    if (!atLeast(a?.version, speed === 1 ? "1.2" : "1.4")) return fail(UPDATING, 409);
  }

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
      user: me.userId,
      open: (codec) => ok({ codec }),
      push: (d) => { if (!closed) try { ctl.enqueue(d); } catch { finish(); } },
      backlog: () => Math.max(0, -(ctl.desiredSize ?? 0)),
      end: (error) => { ok({ error: error ?? "Video to'xtadi" }); finish(); },
    };
    const r = hub.watch(cam, { main: q.get("sifat") === "asosiy", h264: q.get("h264") === "1", audio: q.get("ovoz") === "1" || undefined, ...(from ? { from, to: Math.min(from + ARCHIVE_MS, Date.now()), speed } : {}) }, viewer);
    if (typeof r === "string") return ok({ error: r });
    if (closed) { r(); return ok({ error: "Bekor qilindi" }); } // ulanish paytida uzilib ulgurgan
    leave = r;
    if (req.signal.aborted) { finish(); return ok({ error: "Bekor qilindi" }); }
    req.signal.addEventListener("abort", () => { finish(); ok({ error: "Bekor qilindi" }); });
  });
  if ("error" in first) { finish(); return fail(first.error, 503); }

  try { await auditView(me, cam.id, from ? "arxiv" : "jonli", from ? { dan: new Date(from).toISOString() } : undefined); } catch (e) { finish(); throw e; }

  // Video uzoq ochiq turadi: bo'shatilgan, ruxsati yoki obyekti olingan xodimda 20 soniya ichida uzilsin
  if (!closed) timers.push(setInterval(async () => {
    try { if (!(await still([cam.id])).size) finish(); } catch { finish(); }
  }, 20_000));

  return new Response(body, { headers: {
    "Content-Type": "video/mp4", "X-Codec": first.codec, "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
