import { FRESH_MS, type LiveState } from "./badge";
import { canPlay, Feed, h264, mediaSource, NO_MSE } from "./feed";
import { FRAME, parseInit, WallParser } from "./wall-frames";

/** Yurak urishi har 10 s keladi — shuncha vaqt hech narsa kelmasa ulanish o'lik */
const DEAD_MS = 30_000;
/** Katak soni/ko'rinishi ketma-ket o'zgarsa (aylantirish, filtr) — bitta so'rov */
const SETTLE_MS = 600;
/** Shuncha bo'lak navbatda qolsa (sekin qurilma) — keyingi kalit kadrgacha tashlab yuboriladi */
const MAX_QUEUE = 60;

type Show = (state: LiveState, note?: string) => void;
type Tile = {
  video: HTMLVideoElement; still: HTMLCanvasElement; show: Show;
  feed: Feed | null; gotAt: number; queue: Uint8Array<ArrayBuffer>[]; busy: boolean; skip: boolean; state: LiveState;
};

/**
 * Jonli devor: hamma katak BITTA so'rovdan (`/api/kamera/devor`) oziqlanadi — HTTP/1.1 da brauzer bitta hostga 6 ulanish beradi.
 * Bitta kamera xatosi yoki sekin dekoderi boshqalarini to'xtatmaydi: har katakning o'z navbati va MediaSource'i bor.
 */
export class WallClient {
  private tiles = new Map<string, Tile>();
  private ids: string[] = [];
  /** Joriy ulanishda o'girilgan (H.264) holda so'ralgan kameralar */
  private asked = new Set<string>();
  private conn: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pulse: ReturnType<typeof setInterval>;
  private readAt = 0;
  private tries = 0;
  private dead = false;

  /** `onError` — butun devorga tegishli xato (ruxsat, internet); null — tuzaldi */
  constructor(private onError: (text: string | null) => void) {
    this.pulse = setInterval(() => this.check(), 2_000);
  }

  attach(id: string, video: HTMLVideoElement, still: HTMLCanvasElement, show: Show): () => void {
    const t: Tile = { video, still, show, feed: null, gotAt: 0, queue: [], busy: false, skip: true, state: "wait" };
    this.tiles.set(id, t);
    return () => { this.reset(t); if (this.tiles.get(id) === t) this.tiles.delete(id); };
  }

  /** Hozir kerakli kameralar. Bo'sh — so'rov uziladi (yashirin tab, bitta kamera kattalashtirilgan). */
  want(ids: string[]) {
    const next = [...ids].sort();
    if (next.join() === this.ids.join() && (this.conn || !next.length)) return;
    this.ids = next;
    clearTimeout(this.timer);
    if (!next.length) return this.stop();
    this.timer = setTimeout(() => void this.connect(), this.conn ? SETTLE_MS : 50);
  }

  destroy() {
    this.dead = true;
    clearTimeout(this.timer); clearInterval(this.pulse);
    this.stop();
    this.tiles.clear();
  }

  private set(t: Tile, state: LiveState, note?: string) { t.state = state; t.show(state, note); }

  /** Oqim uziladi; oxirgi kadr rasm bo'lib qoladi — qayta ulanishda katak qora bo'lib miltillamasin */
  private reset(t: Tile) {
    const { video: v, still: c } = t;
    if (t.feed && v.videoWidth && v.readyState >= 2) {
      c.width = Math.min(960, v.videoWidth); c.height = Math.round(c.width * v.videoHeight / v.videoWidth);
      c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    }
    t.feed?.close();
    t.feed = null; t.queue = []; t.skip = true; t.busy = false;
    if (t.state === "live") this.set(t, "retry"); // turgan kadr «Jonli» deb ko'rinmasin
  }

  private stop() {
    this.conn?.abort(); this.conn = null;
    for (const t of this.tiles.values()) this.reset(t);
  }

  private check() {
    const now = Date.now();
    for (const t of this.tiles.values()) if (t.state === "live" && now - t.gotAt > FRESH_MS) this.set(t, "retry");
    if (this.conn && now - this.readAt > DEAD_MS) this.again();
  }
  /** Tarmoq uzildi — oraliq oshib boradi, lekin urinish to'xtamaydi (devor kun bo'yi ochiq turadi) */
  private again() {
    if (this.dead) return;
    this.stop();
    clearTimeout(this.timer);
    if (this.ids.length) this.timer = setTimeout(() => void this.connect(), [1_500, 3_000, 5_000, 10_000][Math.min(this.tries++, 3)]);
  }

  private async connect() {
    if (this.dead) return;
    if (!mediaSource()) return this.onError(NO_MSE);
    this.stop();
    const cut = this.conn = new AbortController();
    const ids = this.ids;
    this.readAt = Date.now();
    try {
      const old = ids.filter((id) => h264.has(h264.key(id, false)));
      this.asked = new Set(old);
      const res = await fetch(`/api/kamera/devor?k=${ids.join(",")}${old.length ? `&h264=${old.join(",")}` : ""}`, { cache: "no-store", signal: cut.signal });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => null) as { error?: string } | null;
        if (cut.signal.aborted) return;
        this.onError(d?.error ?? "Jonli devor ochilmadi");
        if (res.status === 400 || res.status === 403 || res.status === 404) return this.stop();
        return this.again();
      }
      this.onError(null);
      const parser = new WallParser(), reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done || cut.signal.aborted) break;
        this.readAt = Date.now(); this.tries = 0;
        for (const f of parser.push(value)) {
          if (f.type === FRAME.BEAT) continue;
          const id = ids[f.index], t = id ? this.tiles.get(id) : undefined;
          if (id && t) this.take(id, t, f.type, f.data);
        }
      }
      if (!cut.signal.aborted) this.again();
    } catch {
      if (cut.signal.aborted) return;
      this.onError("Server bilan aloqa uzildi — qayta ulanmoqda");
      this.again();
    }
  }

  private take(id: string, t: Tile, type: number, data: Uint8Array<ArrayBuffer>) {
    if (type === FRAME.END) {
      this.reset(t);
      this.set(t, "retry", new TextDecoder().decode(data)); // server o'zi qayta ulaydi va yangi «bosh» yuboradi
      return;
    }
    if (type === FRAME.INIT) {
      const { codec, init } = parseInit(data);
      this.reset(t);
      if (!canPlay(codec)) return this.convert(id, t);
      const feed = t.feed = new Feed(t.video);
      t.skip = false; t.busy = true;
      feed.open(codec).then(() => {
        if (t.feed !== feed) return;
        t.queue.unshift(init); t.busy = false;
        void this.pump(id, t);
      }, () => this.broke(id, t, feed));
      return;
    }
    if (!t.feed) return;
    if (type === FRAME.KEY) t.skip = false;
    else if (t.skip) return;
    if (t.queue.length >= MAX_QUEUE) { t.queue.length = 0; if (type !== FRAME.KEY) { t.skip = true; return; } }
    t.gotAt = Date.now();
    t.queue.push(data);
    void this.pump(id, t);
  }

  private async pump(id: string, t: Tile) {
    const feed = t.feed;
    if (t.busy || !feed) return;
    t.busy = true;
    try {
      while (t.queue.length && t.feed === feed) {
        await feed.append(t.queue.shift()!);
        if (t.feed === feed && t.state !== "live" && t.video.readyState >= 2) this.set(t, "live");
      }
    } catch { this.broke(id, t, feed); }
    finally { if (t.feed === feed) t.busy = false; }
  }

  private broke(id: string, t: Tile, feed: Feed) {
    if (t.feed !== feed) return;
    if (t.video.error && !this.asked.has(id)) return this.convert(id, t);
    // O'girilgani ham ochilmadi: qayta ulanish aylanib qolmasin, keyingi «bosh» gacha kutiladi
    this.reset(t);
    this.set(t, "error", "Brauzer bu videoni ocholmadi");
  }

  /** H.265 ochilmadi — shu kamera o'girilgan (H.264) holda so'raladi: so'rov yangi ro'yxat bilan qayta ochiladi */
  private convert(id: string, t: Tile) {
    this.reset(t);
    if (this.asked.has(id)) return this.set(t, "error", "Brauzeringiz bu videoni ocholmaydi");
    h264.add(h264.key(id, false));
    this.set(t, "wait");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), 300);
  }
}
