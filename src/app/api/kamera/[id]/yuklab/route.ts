import { auditView, canDownload, findCamera, recheck, watcher } from "@/lib/kamera/access";
import { atLeast, hub, UPDATING } from "@/lib/kamera/hub";
import { archiveRange, fail } from "@/lib/kamera/http";

export const dynamic = "force-dynamic";

/** Dastur yozuvni oxirigacha yuborganini shu matn bilan bildiradi; boshqa har qanday tugash — chala fayl */
const DONE = "Yozuv tugadi";
/** Fayl nomi uchun: 2026-12-28_14-05-00 (Asia/Tashkent) */
const stamp = (ms: number) => new Date(ms + 5 * 3_600_000).toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");

/** Yozuvdan 10 daqiqagacha bo'lakni mp4 fayl qilib berish. Uzilib qolsa javob xato bilan uziladi — chala fayl to'liq ko'rinmasin. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail("So'rov rad etildi", 403);
  const me = await watcher(canDownload);
  if (!me) return fail("Yozuvni yuklab olish uchun ruxsat yo'q", 403);
  const cam = await findCamera((await params).id, me);
  if (!cam) return fail("Kamera topilmadi", 404);
  const range = archiveRange(req, 10 * 60_000, "Bir martada ko'pi bilan 10 daqiqa yuklab olinadi");
  if (typeof range === "string") return fail(range, 400);
  if (hub.alive(cam.agentId) && !atLeast(hub.version(cam.agentId), "1.4")) return fail(UPDATING, 409);
  const still = await recheck(me, canDownload);

  let ctl!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  let leave: (() => void) | null = null, closed = false;
  let guard: ReturnType<typeof setInterval> | undefined;
  const finish = (error?: string) => {
    if (closed) return;
    closed = true;
    clearInterval(guard);
    req.signal.removeEventListener("abort", aborted);
    leave?.();
    try { if (error) ctl.error(new Error(error)); else ctl.close(); } catch { /* brauzer uzilgan */ }
  };
  const aborted = () => finish("Bekor qilindi");
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { ctl = c; }, cancel: aborted }, { highWaterMark: 0, size: (c) => c!.length });

  const error = await new Promise<string | null>((ok) => {
    req.signal.addEventListener("abort", aborted);
    const r = hub.watch(cam, { main: true, h264: false, full: true, ...range }, {
      user: me.userId,
      open: () => ok(null),
      push: (d) => { if (!closed) try { ctl.enqueue(d); } catch { aborted(); } },
      backlog: () => Math.max(0, -(ctl.desiredSize ?? 0)),
      end: (e) => { ok(e ?? "Video to'xtadi"); finish(e === DONE ? undefined : e ?? "Video to'xtadi"); },
    });
    if (typeof r === "string") return ok(r);
    if (closed || req.signal.aborted) { r(); aborted(); return ok("Bekor qilindi"); }
    leave = () => { r(); ok("Bekor qilindi"); };
  });
  if (error) { finish(error); return fail(error, 503); }
  try { await auditView(me, cam.id, "yuklab", { dan: new Date(range.from).toISOString(), gacha: new Date(range.to).toISOString() }); } catch (e) { finish("Xato"); throw e; }

  if (!closed) guard = setInterval(async () => {
    try { if (!(await still([cam.id])).size) finish("Ruxsat olindi"); } catch { finish("Xato"); }
  }, 20_000);

  return new Response(body, { headers: {
    "Content-Type": "video/mp4", "Content-Disposition": `attachment; filename="kamera_${stamp(range.from)}.mp4"`,
    "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
