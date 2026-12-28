import { randomUUID } from "node:crypto";

/**
 * Kameralar: zavoddagi dastur (`src/kamera/insof-kamera.mjs`) va brauzer o'rtasidagi uzatish — faqat xotirada.
 *
 *  · Dastur `buyruq` so'rovini ochiq ushlab turadi: javobda hozir kerakli suratlar va videolar ro'yxati keladi.
 *  · Surat va video faqat kimdir ko'rayotganda so'raladi. Video qayta ishlanmaydi, bazaga va diskka yozilmaydi.
 *  · Bir kamerani bir nechta kishi ko'rsa ham zavoddan bitta oqim keladi.
 *  · Vazifalar (`call`): qurilma qidirish, tekshirish, qo'shish, PTZ — `buyruq` javobida ketadi, natija alohida so'rovda qaytadi.
 *
 * Har korxonada bitta Node jarayoni ishlaydi (`lib/pbx/line.ts` dagi kabi) — holat globalThis da.
 */

/** Bir vaqtda zavoddan keladigan videolar va jami ko'ruvchilar — server va zavod interneti to'lib qolmasin */
export const MAX_STREAMS = 20;
export const MAX_VIEWERS = 64;
/** Bitta xodim shundan ko'p kamerani birdan ko'rmaydi (devor — 16) */
export const MAX_USER_VIEWERS = 20;
/** Shundan tiniq (asosiy) jonli oqimlar: bittasining oxirgi kadrlari 12 MB gacha xotira oladi (jami ko'pi bilan ~100 MB) */
export const MAX_MAIN = 4;
/** Eski yozuv registratorni ham band qiladi — bir vaqtda kam bo'lsin */
export const MAX_ARCHIVE = 3;
/** Shundan yuklab olish */
export const MAX_FULL = 2;
export const MAX_CHUNK = 8 * 1024 * 1024;
export const MAX_SHOT = 1024 * 1024;
const SHOT_TTL = 25_000;     // sahifa yopilgach surat so'rash shuncha vaqtda to'xtaydi
const SHOT_KEEP = 90_000;    // bundan eski surat «jonli» deb ko'rsatilmaydi
const START_TIMEOUT = 30_000;
const STALL = 20_000;
const LINGER = 15_000;       // oxirgi ko'ruvchi ketgach oqim shuncha «iliq» turadi — qayta ochilsa darhol ko'rinadi
const GOP_MAX = { sub: 3 * 1024 * 1024, main: 12 * 1024 * 1024 };
const BACKLOG = 4 * 1024 * 1024;
/** Yuklab olish: brauzer sekin bo'lsa dastur ko'pi bilan shuncha kutadi, keyin uziladi */
const HOLD_MS = 15_000;
/** Bitta kompyuterga navbatda turadigan vazifalar */
const MAX_TASKS = 32;
export const MAX_RESULT = 6 * 1024 * 1024;
const POLL_MS = 25_000;
const ALIVE_MS = 60_000;

export type Fragment = { kind: "bosh" | "kalit" | "davom"; data: Uint8Array<ArrayBuffer>; codec?: string };
export type Viewer = {
  /** false — ko'ruvchi orqada qoldi, keyingi kalit kadrgacha tashlab yuboriladi */
  push: (d: Uint8Array<ArrayBuffer>, kind: Fragment["kind"]) => void;
  backlog: () => number;
  /** Navbat chegarasi, bayt (sukut `BACKLOG`; devorda hamma kamera navbati bitta) */
  limit?: number;
  /** Xodim id'si — shaxsiy chegara uchun */
  user?: string;
  open: (codec: string) => void;
  end: (error?: string) => void;
};
export type WatchOptions = {
  main: boolean; h264: boolean; audio?: boolean;
  /** Eski yozuv oralig'i, ms (yo'q — jonli) */
  from?: number; to?: number;
  /** Yozuv tezligi; `full` — yuklab olish: imkon qadar tez, kadr tashlanmaydi */
  speed?: number; full?: boolean;
};
export type TaskCode = "auth" | "locked" | "offline" | "unsupported" | "duplicate" | "expired";
export type TaskError = { error: string; code?: TaskCode };
export type TaskResult = { ok: unknown } | TaskError;
type Task = { id: string; type: string; data: unknown; done: (r: TaskResult) => void };
type Stream = WatchOptions & {
  sid: string; key: string; agentId: string; ref: string;
  codec?: string; init?: Uint8Array<ArrayBuffer>; gop: Fragment[]; gopSize: number;
  viewers: Map<Viewer, { ready: boolean }>; at: number;
  /** Ko'ruvchisiz qolgan vaqti (null — kimdir ko'ryapti) */
  idleAt: number | null;
};
type Agent = {
  seenAt: number; rev: number; waiters: Set<() => void>; polls: number;
  /** ref → aloqada (null — registrator bildirmaydi) */
  online: Map<string, boolean | null>; reported: boolean;
  /** ref → registrator yozyapti (null — bilib bo'lmaydi) */
  recording: Map<string, boolean | null>;
  version: string; publicKey: string | null; keyMismatch: boolean; tasks: Map<string, Task>;
  /** Hozirgina ERP'dan qo'shilgan qurilmalar (id → vaqt): undan oldin tuzilgan hisobot kameralarini yashirmasin */
  added: Map<string, number>;
};
/** "1.4.0" >= "1.4" */
export function atLeast(version: string | null | undefined, min: string): boolean {
  const [a, b] = [version ?? "", min].map((v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}
const OFFLINE = "Zavoddagi kamera dasturi bilan aloqa yo'q";
export const UPDATING = "Zavoddagi kamera dasturi yangilanmoqda — bir necha daqiqadan keyin urinib ko'ring";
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
    if (!a) this.agents.set(id, a = {
      seenAt: 0, rev: 1, waiters: new Set(), polls: 0, online: new Map(), recording: new Map(), reported: false,
      version: "", publicKey: null, keyMismatch: false, tasks: new Map(), added: new Map(),
    });
    return a;
  }
  private bump(agentId: string) {
    const a = this.agent(agentId);
    a.rev++;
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
  setOnline(agentId: string, list: { ref: string; online: boolean | null; recording?: boolean | null }[]) {
    const a = this.agent(agentId);
    a.online = new Map(list.map((c) => [c.ref, c.online]));
    a.recording = new Map(list.map((c) => [c.ref, c.recording ?? null]));
    a.reported = true;
  }
  setInfo(agentId: string, info: { version: string; publicKey: string | null; keyMismatch?: boolean }) {
    Object.assign(this.agent(agentId), { keyMismatch: false, ...info });
  }
  version(agentId: string): string | null { return this.agents.get(agentId)?.version || null; }
  /** Dasturning ochiq kaliti (SPKI, base64): brauzer qurilma parolini shu bilan shifrlaydi. null — eski dastur, aloqa yo'q yoki kalit almashgan. */
  publicKey(agentId: string): string | null { return this.alive(agentId) ? this.agents.get(agentId)!.publicKey : null; }
  /** Dastur bazada qotirilganidan boshqa kalit yubordi — unga parol berilmaydi (`api/kamera/agent/holat`) */
  keyMismatch(agentId: string): boolean { return this.agents.get(agentId)?.keyMismatch ?? false; }
  /** Registrator yozyaptimi: true — tasdiqlangan, null — noma'lum */
  recording(agentId: string, ref: string): boolean | null {
    return this.alive(agentId) ? this.agents.get(agentId)!.recording.get(ref) ?? null : null;
  }
  markAdded(agentId: string, recorderId: string) { this.agent(agentId).added.set(recorderId, Date.now()); }
  justAdded(agentId: string, recorderId: string) { return Date.now() - (this.agents.get(agentId)?.added.get(recorderId) ?? 0) < 60_000; }

  /* ── Vazifalar ── */

  /** Dasturga vazifa berib, natijasini kutadi. Hech qachon xato tashlamaydi. */
  call(agentId: string, type: string, data: unknown, timeoutMs: number): Promise<TaskResult> {
    if (!this.alive(agentId)) return Promise.resolve({ error: OFFLINE, code: "offline" });
    const a = this.agent(agentId);
    if (!a.version) return Promise.resolve({ error: "Zavoddagi kamera dasturi endi ulanmoqda — bir ozdan keyin urinib ko'ring", code: "offline" });
    if (!atLeast(a.version, "1.4.0")) return Promise.resolve({ error: UPDATING, code: "unsupported" });
    if (a.tasks.size >= MAX_TASKS) return Promise.resolve({ error: "Zavod kompyuteri band — bir ozdan keyin urinib ko'ring" });
    return new Promise((ok) => {
      const id = randomUUID();
      const t = setTimeout(() => done({ error: "Zavod kompyuteri vaqtida javob bermadi", code: "offline" }), timeoutMs);
      // Tugagach vazifa (ichidagi shifrlangan parol bilan) xotiradan o'chadi
      const done = (r: TaskResult) => { if (!a.tasks.delete(id)) return; clearTimeout(t); ok(r); };
      a.tasks.set(id, { id, type, data, done });
      this.bump(agentId);
    });
  }
  /** Vazifa hali shu dasturdan kutilyaptimi */
  pending(agentId: string, id: string) { return !!this.agents.get(agentId)?.tasks.has(id); }
  /** Natija bir marta va faqat vazifa berilgan dasturdan qabul qilinadi */
  settle(agentId: string, id: string, r: TaskResult) { this.agents.get(agentId)?.tasks.get(id)?.done(r); }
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
      if (v === String(a.rev) && !signal.aborted) {
        await new Promise<void>((ok) => {
          const done = () => { clearTimeout(t); a.waiters.delete(done); signal.removeEventListener("abort", done); ok(); };
          const t = setTimeout(done, POLL_MS);
          a.waiters.add(done);
          signal.addEventListener("abort", done);
        });
      }
    } finally { a.polls--; a.seenAt = Date.now(); }
    return {
      v: String(a.rev),
      report: !a.reported, // ERP qayta ishga tushgan — kameralar holati xotirada yo'q
      shots: [...this.wanted.values()].filter((w) => w.agentId === agentId).map((w) => w.ref),
      streams: [...this.streams.values()].filter((s) => s.agentId === agentId).map(({ sid, ref, main, h264, from, to, audio, speed, full }) => ({ sid, ref, main, h264, from, to, audio, speed, full })),
      tasks: [...a.tasks.values()].map(({ id, type, data }) => ({ id, type, data })),
    };
  }

  putShot(agentId: string, ref: string, data: Uint8Array<ArrayBuffer>) {
    const k = `${agentId}|${ref}`;
    if (this.wanted.has(k)) this.shots.set(k, { data, at: Date.now() });
  }

  /** false — bu oqim endi kerak emas (dastur ffmpeg'ni to'xtatadi). Yuklab olishda va'da: brauzer ulgurguncha dastur kutadi. */
  putFragment(agentId: string, sid: string, f: Fragment): boolean | Promise<boolean> {
    const s = [...this.streams.values()].find((x) => x.sid === sid && x.agentId === agentId);
    if (!s) return false;
    s.at = Date.now();
    if (f.kind === "bosh") {
      if (s.init) { this.endStream(s); return false; } // kodek o'zgargan — brauzer qayta ulanadi
      s.init = f.data; s.codec = f.codec;
      for (const v of s.viewers.keys()) { v.open(s.codec ?? ""); v.push(f.data, "bosh"); }
      return true;
    }
    if (!s.init) return true;
    if (s.full) return this.pushAll(s, f);
    if (!s.from) { // yozuvga ikkinchi ko'ruvchi qo'shilmaydi — oxirgi kadrlarni saqlash shart emas
      if (f.kind === "kalit") { s.gop = []; s.gopSize = 0; }
      s.gopSize += f.data.length;
      if (s.gopSize <= (s.main ? GOP_MAX.main : GOP_MAX.sub)) s.gop.push(f); else s.gop = [];
    }
    for (const [v, st] of s.viewers) {
      const max = v.limit ?? BACKLOG;
      if (f.kind === "kalit") st.ready = v.backlog() < max;
      else if (st.ready && v.backlog() > max) st.ready = false;
      if (st.ready) v.push(f.data, f.kind);
    }
    return true;
  }
  /** Yuklab olish: hech bir bo'lak tashlanmaydi — o'rniga dasturga javob kechiktiriladi */
  private async pushAll(s: Stream, f: Fragment): Promise<boolean> {
    for (const v of s.viewers.keys()) v.push(f.data, f.kind);
    const slow = () => [...s.viewers.keys()].some((v) => v.backlog() > BACKLOG);
    const alive = () => this.streams.get(s.key) === s;
    for (const t = Date.now(); alive() && slow() && Date.now() - t < HOLD_MS;) await new Promise((ok) => setTimeout(ok, 100));
    s.at = Date.now();
    if (alive() && slow()) this.endStream(s, "Internet juda sekin — yuklab bo'lmadi");
    return alive();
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
    const a = this.agents.get(agentId);
    if (!ref && a) {
      a.online.clear(); a.recording.clear(); a.publicKey = null;
      for (const t of [...a.tasks.values()]) t.done({ error: "Kompyuter uzildi", code: "offline" });
    }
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
  watch(cam: { agentId: string; ref: string }, opt: WatchOptions, viewer: Viewer): (() => void) | string {
    if (!this.alive(cam.agentId)) return OFFLINE;
    const key = `${cam.agentId}|${cam.ref}|${opt.main}|${opt.h264}|${!!opt.audio}${opt.from ? `|${randomUUID()}` : ""}`; // yozuvni har kim o'z joyidan ko'radi
    const mine = viewer.user ? [...this.streams.values()].filter((x) => [...x.viewers.keys()].some((v) => v.user === viewer.user)) : [];
    if (opt.full && mine.some((x) => x.full)) return "Oldingi yuklab olish tugasin — keyin boshlang";
    if (opt.full && [...this.streams.values()].filter((x) => x.full).length >= MAX_FULL) return "Hozir boshqalar ham yozuv yuklab olyapti — birozdan keyin urinib ko'ring";
    // Xodimda bitta yozuv ochiq turadi: vaqtni sursa yoki boshqa kamerani ochsa — oldingisi yopiladi
    if (opt.from && !opt.full) for (const x of mine) if (x.from && !x.full) this.endStream(x, "Yozuv boshqa oynada ochildi");
    if (opt.from && [...this.streams.values()].filter((x) => x.from).length >= MAX_ARCHIVE) return "Hozir boshqalar ham yozuv ko'ryapti — birozdan keyin urinib ko'ring";
    let s = this.streams.get(key);
    let total = 0, own = 0;
    for (const x of this.streams.values()) for (const v of x.viewers.keys()) { total++; if (viewer.user && v.user === viewer.user) own++; }
    if (own >= MAX_USER_VIEWERS) return `Bir vaqtda ${MAX_USER_VIEWERS} tadan ko'p kamera ochib bo'lmaydi — boshqa oynalarni yoping`;
    // Joy qolmagan bo'lsa, avval hech kim ko'rmayotgan «iliq» oqim bo'shatiladi
    const isMain = (x: { main: boolean; from?: number }) => x.main && !x.from;
    const full = () => this.streams.size >= MAX_STREAMS;
    const mainFull = () => isMain(opt) && [...this.streams.values()].filter(isMain).length >= MAX_MAIN;
    if (!s && (full() || mainFull())) {
      const only = mainFull();
      const idle = [...this.streams.values()].filter((x) => x.idleAt && (!only || isMain(x))).sort((a, b) => a.idleAt! - b.idleAt!)[0];
      if (idle) this.endStream(idle);
    }
    if (!s && mainFull()) return "Tiniq sifatda ko'p kamera ochiq — «Tez» sifatni tanlang yoki birozdan keyin urinib ko'ring";
    if (total >= MAX_VIEWERS || (!s && full())) return "Hozir juda ko'p kamera ochiq — birozdan keyin urinib ko'ring";
    if (!s) {
      this.streams.set(key, s = { sid: randomUUID(), key, agentId: cam.agentId, ref: cam.ref, ...opt, gop: [], gopSize: 0, viewers: new Map(), at: Date.now(), idleAt: null });
      this.bump(cam.agentId);
    }
    const st = s;
    st.idleAt = null;
    const me = { ready: st.gop.length > 0 };
    st.viewers.set(viewer, me);
    if (st.init) {
      viewer.open(st.codec ?? ""); viewer.push(st.init, "bosh");
      for (const f of st.gop) {
        // Navbat to'lib bo'lgan (devorda ko'p kamera birdan ochildi) — qolgani keyingi kalit kadrdan
        if (viewer.backlog() > (viewer.limit ?? BACKLOG)) { me.ready = false; break; }
        viewer.push(f.data, f.kind);
      }
    }
    return () => { if (st.viewers.delete(viewer) && !st.viewers.size) { if (st.from) this.endStream(st); else st.idleAt = Date.now(); } };
  }
}

const g = globalThis as typeof globalThis & { __insofKamera?: Hub };
export const hub = g.__insofKamera ??= new Hub();
