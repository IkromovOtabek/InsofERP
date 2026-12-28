import { auditView, canWatch, recheck, visibleCameras, watcher } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";
import { fail } from "@/lib/kamera/http";

export const dynamic = "force-dynamic";

const MAX_CAMS = 16;
const RETRY = [5_000, 10_000, 30_000];
/** Hamma kamera bitta ulanishdan o'tadi — navbat ham bitta */
const LIMIT = 8 * 1024 * 1024;
const [INIT, KEY, DELTA, END, BEAT] = [1, 2, 3, 4, 5];

/**
 * Kameralar devori: bitta javobda ko'pi bilan 16 kamera (HTTP/1.1 da brauzer bir saytga 6 ta ulanish ochadi, xolos).
 * Doim yengil oqim, ovozsiz. `k` — kameralar (vergul bilan), `h264` — ulardan brauzer H.265 ocholmaganlari.
 * Kadr: [u8 `k` dagi o'rni][u8 tur][u32 BE uzunlik][tana]; turlar: 1 — bosh ([u8 kodek uzunligi][kodek][init]), 2 — kalit,
 * 3 — davom, 4 — to'xtadi (xato matni), 5 — yurak urishi. To'xtagan kamera o'zi qayta ulanadi, qolganlariga ta'sir qilmaydi.
 */
export async function GET(req: Request) {
  const me = await watcher();
  if (!me) return fail("Kameralarni ko'rish uchun ruxsat yo'q", 403);
  const q = new URL(req.url).searchParams;
  const ids = (q.get("k") ?? "").split(",").filter(Boolean), h264 = new Set((q.get("h264") ?? "").split(","));
  if (!ids.length || ids.length > MAX_CAMS || new Set(ids).size !== ids.length) return fail(`1 tadan ${MAX_CAMS} tagacha turli kamera tanlang`, 400);
  const mine = new Map((await visibleCameras(me)).map((c) => [c.id, c]));
  const open = ids.filter((id) => mine.has(id));
  if (!open.length) return fail("Kamera topilmadi", 404);
  const still = await recheck(me, canWatch);
  await auditView(me, open, "jonli");

  let ctl!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  let closed = false;
  type Slot = { leave: (() => void) | null; retry: ReturnType<typeof setTimeout> | null; tries: number; off: boolean };
  const slots = ids.map((id): Slot => ({ leave: null, retry: null, tries: 0, off: !mine.has(id) }));
  const timers: ReturnType<typeof setInterval>[] = [];

  const finish = () => {
    if (closed) return;
    closed = true;
    timers.forEach(clearInterval);
    req.signal.removeEventListener("abort", finish);
    for (const s of slots) { if (s.retry) clearTimeout(s.retry); s.leave?.(); s.retry = s.leave = null; }
    try { ctl.close(); } catch { /* brauzer uzilgan */ }
  };
  const send = (i: number, type: number, ...parts: Uint8Array<ArrayBuffer>[]) => {
    if (closed) return;
    const head = new Uint8Array(6);
    head[0] = i; head[1] = type;
    new DataView(head.buffer).setUint32(2, parts.reduce((n, p) => n + p.length, 0));
    // Tana nusxalanmaydi — hamma ko'ruvchiga bitta bufer
    try { ctl.enqueue(head); for (const p of parts) if (p.length) ctl.enqueue(p); } catch { finish(); }
  };
  const text = (s: string) => new Uint8Array(new TextEncoder().encode(s));

  const again = (i: number) => {
    const s = slots[i];
    if (closed || s.off || s.retry) return;
    s.retry = setTimeout(async () => {
      // Shu orada kamera yashirilgan yoki ruxsat olingan bo'lishi mumkin
      try {
        const ok = await still([ids[i]]);
        s.retry = null;
        if (ok.size) join(i); else shut(i);
      } catch { finish(); }
    }, RETRY[Math.min(s.tries++, RETRY.length - 1)]);
  };
  const join = (i: number) => {
    const s = slots[i], cam = mine.get(ids[i])!;
    if (closed || s.off || s.leave) return;
    let codec = "", since = 0;
    const r = hub.watch(cam, { main: false, h264: h264.has(cam.id) }, {
      user: me.userId,
      limit: LIMIT,
      backlog: () => Math.max(0, -(ctl.desiredSize ?? 0)),
      open: (c) => { codec = c; since = Date.now(); },
      push: (d, kind) => {
        if (kind === "bosh") send(i, INIT, new Uint8Array([codec.length]), text(codec), d);
        else send(i, kind === "kalit" ? KEY : DELTA, d);
      },
      end: (error) => {
        s.leave = null;
        if (since && Date.now() - since > 60_000) s.tries = 0; // barqaror ishlab turgan edi
        send(i, END, text(error ?? "Video to'xtadi"));
        again(i);
      },
    });
    if (typeof r === "string") { send(i, END, text(r)); again(i); }
    else if (closed) r(); // ulanish paytida uzilib ulgurgan
    else s.leave = r;
  };
  /** Kamera shu xodimga yopildi — qayta ulanmaydi */
  const shut = (i: number) => {
    const s = slots[i];
    if (s.off) return;
    s.off = true;
    if (s.retry) clearTimeout(s.retry);
    s.leave?.();
    s.retry = s.leave = null;
    send(i, END, text("Kamera topilmadi"));
    if (slots.every((x) => x.off)) finish();
  };

  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { ctl = c; }, cancel: finish }, { highWaterMark: 0, size: (c) => c!.length });
  if (req.signal.aborted) finish();
  else {
    req.signal.addEventListener("abort", finish);
    timers.push(setInterval(() => send(0, BEAT), 10_000));
    // Bo'shatilgan, ruxsati yoki obyekti olingan xodimda 20 soniya ichida uzilsin
    timers.push(setInterval(async () => {
      try {
        const ok = await still(ids.filter((_, i) => !slots[i].off));
        if (!ok.size) return finish();
        ids.forEach((id, i) => { if (!ok.has(id)) shut(i); });
      } catch { finish(); }
    }, 20_000));
    ids.forEach((_, i) => (slots[i].off ? send(i, END, text("Kamera topilmadi")) : join(i)));
  }
  return new Response(body, { headers: {
    "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
