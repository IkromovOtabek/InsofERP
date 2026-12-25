import { randomUUID } from "node:crypto";

/**
 * Kameralar: zavoddagi dastur (`src/kamera/insof-kamera.mjs`) va brauzer o'rtasidagi uzatish — faqat xotirada.
 *
 *  · Dastur `buyruq` so'rovini ochiq ushlab turadi: javobda hozir kerakli suratlar va videolar ro'yxati keladi.
 *  · Surat va video faqat kimdir ko'rayotganda so'raladi. Video qayta ishlanmaydi, bazaga va diskka yozilmaydi.
 *  · Bir kamerani bir nechta kishi ko'rsa ham zavoddan bitta oqim keladi.
 *
 * Har korxonada bitta Node jarayoni ishlaydi (`lib/pbx/line.ts` dagi kabi) — holat globalThis da.
 */

/** Bir vaqtda zavoddan keladigan videolar va jami ko'ruvchilar — server va zavod interneti to'lib qolmasin */
export const MAX_STREAMS = 8;
export const MAX_VIEWERS = 24;
/** Eski yozuv registratorni ham band qiladi — bir vaqtda kam bo'lsin */
export const MAX_ARCHIVE = 3;
export const MAX_CHUNK = 8 * 1024 * 1024;
export const MAX_SHOT = 1024 * 1024;
const SHOT_TTL = 25_000;     // sahifa yopilgach surat so'rash shuncha vaqtda to'xtaydi
const SHOT_KEEP = 90_000;    // bundan eski surat «jonli» deb ko'rsatilmaydi
const START_TIMEOUT = 30_000;
const STALL = 20_000;
const LINGER = 15_000;       // oxirgi ko'ruvchi ketgach oqim shuncha «iliq» turadi — qayta ochilsa darhol ko'rinadi
const GOP_MAX = 12 * 1024 * 1024;
const BACKLOG = 4 * 1024 * 1024;
const POLL_MS = 25_000;
const ALIVE_MS = 60_000;

export type Fragment = { kind: "bosh" | "kalit" | "davom"; data: Uint8Array<ArrayBuffer>; codec?: string };
export type Viewer = {
  /** false — ko'ruvchi orqada qoldi, keyingi kalit kadrgacha tashlab yuboriladi */
  push: (d: Uint8Array<ArrayBuffer>) => void;
  backlog: () => number;
  open: (codec: string) => void;
  end: (error?: string) => void;
};
type Stream = {
  sid: string; key: string; agentId: string; ref: string; main: boolean; h264: boolean;
  codec?: string; init?: Uint8Array<ArrayBuffer>; gop: Uint8Array<ArrayBuffer>[]; gopSize: number;
  viewers: Map<Viewer, { ready: boolean }>; at: number;
  /** Ko'ruvchisiz qolgan vaqti (null — kimdir ko'ryapti) */
  idleAt: number | null;
  /** Eski yozuv oralig'i, ms (yo'q — jonli) */
  from?: number; to?: number;
};
type Agent = {
  seenAt: number; version: number; waiters: Set<() => void>; polls: number;
  /** ref → aloqada (null — registrator bildirmaydi) */
  online: Map<string, boolean | null>; reported: boolean;
};
type Shot = { data: Uint8Array<ArrayBuffer>; at: number };

class Hub {
  private agents = new Map<string, Agent>();
  private streams = new Map<string, Stream>();
  private shots = new Map<string, Shot>();
  private wanted = new Map<string, { agentId: string; ref: string; until: number }>();

  constructor() {
    const t = setInterval(() => this.sweep(), 5_000);
    t.unref?.();
  }

  private agent(id: string): Agent {
    let a = this.agents.get(id);
    if (!a) this.agents.set(id, a = { seenAt: 0, version: 1, waiters: new Set(), polls: 0, online: new Map(), reported: false });
    return a;
  }
  private bump(agentId: string) {
    const a = this.agent(agentId);
    a.version++;
    for (const w of [...a.waiters]) w();
  }
  private sweep() {
    const now = Date.now(), changed = new Set<string>();
    for (const [k, w] of this.wanted) if (w.until < now) { this.wanted.delete(k); changed.add(w.agentId); }
    for (const [k, s] of this.shots) if (s.at < now - SHOT_KEEP) this.shots.delete(k);
    for (const id of changed) this.bump(id);
    for (const s of [...this.streams.values()]) {
      if (s.idleAt && now - s.idleAt > LINGER) this.endStream(s);
      else if (now - s.at > (s.init ? STALL : START_TIMEOUT)) this.endStream(s, s.init ? "Kamera aloqasi uzildi" : "Kameradan video kelmadi");
    }
  }

  /* ── Dastur tomoni ── */

  touch(agentId: string) { this.agent(agentId).seenAt = Date.now(); }
  alive(agentId: string) {
    const a = this.agents.get(agentId);
    return !!a && (a.polls > 0 || Date.now() - a.seenAt < ALIVE_MS);
  }
  setOnline(agentId: string, list: { ref: string; online: boolean | null }[]) {
    const a = this.agent(agentId);
    a.online = new Map(list.map((c) => [c.ref, c.online]));
    a.reported = true;
  }
  /** Kameralar holati ma'lummi (dastur aloqada va ro'yxat yuborgan) — uzilish kuzatuvi uchun */
  known(agentId: string) { return this.alive(agentId) && !!this.agents.get(agentId)?.reported; }
  online(agentId: string, ref: string): boolean | null {
    if (!this.alive(agentId)) return false;
    const a = this.agents.get(agentId);
    if (!a?.reported) return null;
    return a.online.has(ref) ? a.online.get(ref)! : false;
  }

  /** Kerakli holat o'zgarguncha (yoki 25 s) kutadi. `v` — dastur oxirgi ko'rgan versiya. */
  async command(agentId: string, v: string, signal: AbortSignal) {
    const a = this.agent(agentId);
    a.polls++;
    try {
      if (v === String(a.version) && !signal.aborted) {
        await new Promise<void>((ok) => {
          const done = () => { clearTimeout(t); a.waiters.delete(done); signal.removeEventListener("abort", done); ok(); };
          const t = setTimeout(done, POLL_MS);
          a.waiters.add(done);
          signal.addEventListener("abort", done);
        });
      }
    } finally { a.polls--; a.seenAt = Date.now(); }
    return {
      v: String(a.version),
      report: !a.reported, // ERP qayta ishga tushgan — kameralar holati xotirada yo'q
      shots: [...this.wanted.values()].filter((w) => w.agentId === agentId).map((w) => w.ref),
      streams: [...this.streams.values()].filter((s) => s.agentId === agentId).map(({ sid, ref, main, h264, from, to }) => ({ sid, ref, main, h264, from, to })),
    };
  }

  putShot(agentId: string, ref: string, data: Uint8Array<ArrayBuffer>) {
    const k = `${agentId}|${ref}`;
    if (this.wanted.has(k)) this.shots.set(k, { data, at: Date.now() });
  }

  /** false — bu oqim endi kerak emas (dastur ffmpeg'ni to'xtatadi) */
  putFragment(agentId: string, sid: string, f: Fragment): boolean {
    const s = [...this.streams.values()].find((x) => x.sid === sid && x.agentId === agentId);
    if (!s) return false;
    s.at = Date.now();
    if (f.kind === "bosh") {
      if (s.init) { this.endStream(s); return false; } // kodek o'zgargan — brauzer qayta ulanadi
      s.init = f.data; s.codec = f.codec;
      for (const v of s.viewers.keys()) { v.open(s.codec ?? ""); v.push(f.data); }
      return true;
    }
    if (!s.init) return true;
    if (f.kind === "kalit") { s.gop = []; s.gopSize = 0; }
    s.gopSize += f.data.length;
    if (s.gopSize <= GOP_MAX) s.gop.push(f.data); else s.gop = [];
    for (const [v, st] of s.viewers) {
      if (f.kind === "kalit") st.ready = v.backlog() < BACKLOG;
      else if (st.ready && v.backlog() > BACKLOG) st.ready = false;
      if (st.ready) v.push(f.data);
    }
    return true;
  }
  failStream(agentId: string, sid: string, error: string) {
    const s = [...this.streams.values()].find((x) => x.sid === sid && x.agentId === agentId);
    if (s) this.endStream(s, error);
  }
  private endStream(s: Stream, error?: string) {
    if (!this.streams.delete(s.key)) return;
    for (const v of s.viewers.keys()) v.end(error);
    s.viewers.clear();
    this.bump(s.agentId);
  }
  /** Dastur uzilganda yoki kamera yashirilganda */
  drop(agentId: string, ref?: string) {
    for (const s of [...this.streams.values()]) if (s.agentId === agentId && (!ref || s.ref === ref)) this.endStream(s, "Kamera o'chirildi");
    for (const [k, w] of this.wanted) if (w.agentId === agentId && (!ref || w.ref === ref)) { this.wanted.delete(k); this.shots.delete(k); }
    if (!ref) this.agents.get(agentId)?.online.clear();
    this.bump(agentId);
  }

  /* ── Brauzer tomoni ── */

  wantShots(cams: { agentId: string; ref: string }[]) {
    const until = Date.now() + SHOT_TTL, changed = new Set<string>();
    for (const c of cams) {
      const k = `${c.agentId}|${c.ref}`;
      if (!this.wanted.has(k)) changed.add(c.agentId);
      this.wanted.set(k, { agentId: c.agentId, ref: c.ref, until });
    }
    for (const id of changed) this.bump(id);
  }
  shot(agentId: string, ref: string): Shot | null {
    const s = this.shots.get(`${agentId}|${ref}`);
    return s && s.at > Date.now() - SHOT_KEEP ? s : null;
  }

  /** Videoga ulanish. Qaytadi: uzilish funksiyasi yoki xato matni. */
  watch(cam: { agentId: string; ref: string }, opt: { main: boolean; h264: boolean; from?: number; to?: number }, viewer: Viewer): (() => void) | string {
    if (!this.alive(cam.agentId)) return "Zavoddagi kamera dasturi bilan aloqa yo'q";
    const key = `${cam.agentId}|${cam.ref}|${opt.main}|${opt.h264}${opt.from ? `|${randomUUID()}` : ""}`; // yozuvni har kim o'z joyidan ko'radi
    if (opt.from && [...this.streams.values()].filter((x) => x.from).length >= MAX_ARCHIVE) return "Hozir boshqalar ham yozuv ko'ryapti — birozdan keyin urinib ko'ring";
    let s = this.streams.get(key);
    let total = 0;
    for (const x of this.streams.values()) total += x.viewers.size;
    // Joy qolmagan bo'lsa, avval hech kim ko'rmayotgan «iliq» oqim bo'shatiladi
    if (!s && this.streams.size >= MAX_STREAMS) {
      const idle = [...this.streams.values()].filter((x) => x.idleAt).sort((a, b) => a.idleAt! - b.idleAt!)[0];
      if (idle) this.endStream(idle);
    }
    if (total >= MAX_VIEWERS || (!s && this.streams.size >= MAX_STREAMS)) return "Hozir juda ko'p kamera ochiq — birozdan keyin urinib ko'ring";
    if (!s) {
      this.streams.set(key, s = { sid: randomUUID(), key, agentId: cam.agentId, ref: cam.ref, ...opt, gop: [], gopSize: 0, viewers: new Map(), at: Date.now(), idleAt: null });
      this.bump(cam.agentId);
    }
    const st = s;
    st.idleAt = null;
    st.viewers.set(viewer, { ready: st.gop.length > 0 });
    if (st.init) { viewer.open(st.codec ?? ""); viewer.push(st.init); for (const f of st.gop) viewer.push(f); }
    return () => { if (st.viewers.delete(viewer) && !st.viewers.size) { if (st.from) this.endStream(st); else st.idleAt = Date.now(); } };
  }
}

const g = globalThis as typeof globalThis & { __insofKamera?: Hub };
export const hub = g.__insofKamera ??= new Hub();
