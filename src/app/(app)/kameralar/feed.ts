/**
 * Bitta <video> ga fMP4 bo'laklarini berish (MediaSource) — jonli oynacha, devor kataklari va arxiv uchun umumiy.
 * Orqada qolishni tuzatish, bufer tozalash, bo'shliqdan sakrash shu yerda.
 */
type MS = typeof MediaSource;
/** iPhone'da oddiy MediaSource yo'q — iOS 17.1+ da `ManagedMediaSource` */
export const mediaSource = (): MS | undefined => (window as unknown as { ManagedMediaSource?: MS }).ManagedMediaSource ?? window.MediaSource;
export const NO_MSE = "Brauzeringiz jonli videoni ocholmaydi — yangilang yoki Chrome'da oching";

const KEEP_SEC = 20;
const MAX_LAG = 4;
/** Yozuvda oldindan yig'iladigan soniya */
const AHEAD_SEC = 60;

/** Shu brauzer H.265 ni ocholmagan oqimlar (`<kamera>:<sifat>`) — keyingi safar darhol o'girilgani so'raladi */
const needH264 = new Set<string>();
export const h264 = {
  key: (id: string, main: boolean, archive = false) => `${id}:${archive ? "yozuv" : main}`,
  has: (key: string) => needH264.has(key),
  add: (key: string) => void needH264.add(key),
};

export const mimeOf = (codec: string | null) => `video/mp4; codecs="${codec}"`;
export const canPlay = (codec: string | null) => !!mediaSource()?.isTypeSupported(mimeOf(codec));

/** Hodisa yoki bekor qilishni kutadi — video yopilganda kutish osilib qolmasin */
const until = (t: EventTarget, event: string, signal: AbortSignal) => new Promise<void>((ok) => {
  if (signal.aborted) return ok();
  const done = () => { t.removeEventListener(event, done); signal.removeEventListener("abort", done); ok(); };
  t.addEventListener(event, done);
  signal.addEventListener("abort", done);
});

export class Feed {
  /** Yozuv boshining video ichidagi soniyasi (birinchi bo'lakkacha null) */
  base: number | null = null;
  private url = "";
  private ms: MediaSource | null = null;
  private buf: SourceBuffer | null = null;
  private cut = new AbortController();

  constructor(private video: HTMLVideoElement, private archive = false) {}

  get closed() { return this.cut.signal.aborted; }

  async open(codec: string | null) {
    const Source = mediaSource();
    if (!Source) throw new Error(NO_MSE);
    const ms = this.ms = new Source();
    this.video.disableRemotePlayback = true; // ManagedMediaSource shusiz ochilmaydi
    this.video.src = this.url = URL.createObjectURL(ms);
    if (ms.readyState !== "open") await until(ms, "sourceopen", this.cut.signal);
    if (!this.closed) this.buf = ms.addSourceBuffer(mimeOf(codec));
  }

  private async settled() {
    if (this.buf?.updating) await until(this.buf, "updateend", this.cut.signal);
    if (!this.closed && this.video.error) throw new Error("decode");
  }
  private async drop(to: number) {
    const b = this.buf!;
    if (!b.buffered.length || to <= b.buffered.start(0)) return;
    b.remove(0, to);
    await this.settled();
  }

  /** Bo'lakni qo'shadi va o'ynash joyini tuzatadi. `hold` — pauza (yozuvda o'zi o'ynab ketmasin). */
  async append(data: Uint8Array<ArrayBuffer>, hold = false) {
    const { video, buf } = this;
    if (this.closed || !buf) return;
    await this.settled();
    if (this.closed) return;
    try { buf.appendBuffer(data); } catch (e) {
      // Brauzer xotirasi to'lgan — eskisini tashlab bir marta qayta urinadi
      if ((e as Error).name !== "QuotaExceededError") throw e;
      await this.drop(video.currentTime - 2);
      if (this.closed) return;
      buf.appendBuffer(data);
    }
    await this.settled();
    if (this.closed) return;
    const b = buf.buffered;
    if (!b.length) return;
    const end = b.end(b.length - 1), start = b.start(b.length - 1);
    if (this.archive) {
      if (this.base === null) { this.base = start; video.currentTime = start; if (!hold) void video.play().catch(() => {}); }
      // Bo'shliqqa tushib qolsa keyingi bor joyga o'tadi
      else if (video.readyState < 3 && b.length > 1 && video.currentTime < start) video.currentTime = start;
      const old = video.currentTime - KEEP_SEC;
      if (old - b.start(0) > KEEP_SEC) await this.drop(old);
      return;
    }
    // Jonli chetdan orqada qolsa (yoki internet tufayli bo'shliq bo'lsa) oldinga sakraydi
    if (video.currentTime < start || end - video.currentTime > MAX_LAG) video.currentTime = Math.max(start, end - 1);
    if (video.paused) void video.play().catch(() => {});
    if (end - b.start(0) > KEEP_SEC * 2) await this.drop(end - KEEP_SEC);
  }

  /** Pauzada yoki yig'ilib qolganda o'qishni to'xtatib turadi — xotira to'lmasin */
  async room() {
    while (!this.closed && this.buf?.buffered.length && this.buf.buffered.end(this.buf.buffered.length - 1) - this.video.currentTime > AHEAD_SEC) await new Promise((ok) => setTimeout(ok, 500));
  }

  /** Yozuv oqimi tugadi — qolgan bufer oxirigacha o'ynalishini kutadi */
  async finish() {
    if (this.closed) return;
    if (this.ms?.readyState === "open") this.ms.endOfStream();
    if (!this.video.ended) await until(this.video, "ended", this.cut.signal);
  }

  close() {
    if (this.closed) return;
    this.cut.abort();
    // Shu <video> ga boshqa Feed ulangan bo'lsa unga tegilmaydi
    if (this.url && this.video.src === this.url) { this.video.removeAttribute("src"); this.video.load(); }
    if (this.url) URL.revokeObjectURL(this.url);
    this.ms = this.buf = null;
  }
}
