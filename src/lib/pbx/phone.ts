"use client";

/**
 * Brauzer telefoni: onlinePBX (FreeSWITCH) bilan Verto protokoli orqali — JSON-RPC WebSocket (`wss://<domen>:8082`) + WebRTC ovoz.
 * amoCRM'dagi onlinePBX vidjeti ham shu usulda ishlaydi. Qo'shimcha kutubxona yo'q. Ulanish ma'lumoti `/api/pbx/phone` dan
 * (faqat o'z ichki raqami). Holat — modul darajasidagi bitta nusxa; React komponentlar `usePhone()` orqali kuzatadi.
 *
 * Verto: login → verto.invite (chiquvchi, SDP offer) / serverdan verto.invite (kiruvchi) → verto.answer / verto.media (erta ovoz)
 * → verto.bye. Serverning har so'roviga `{result: {method}}` bilan javob beriladi. verto.punt — sessiya boshqa joyda ochildi.
 */

import { useSyncExternalStore } from "react";
import type { LiveOpts } from "@/lib/crm/live-ai";

/** `init` — ulanish ma'lumoti hali so'ralmagan; `off` — xodimda ichki raqam (telefon) yo'q */
export type PhoneStatus = "init" | "off" | "connecting" | "ready" | "error" | "kicked";
export type CallState = "ringing" | "calling" | "early" | "active" | "ended";
export type PhoneCall = {
  id: string; direction: "in" | "out"; number: string; name: string | null; state: CallState;
  startedAt: number; answeredAt: number | null; endedAt: number | null; muted: boolean; held: boolean; cause: string | null;
  /** Bizning tomondagi xato (mikrofon, ulanish) — natija oynasi chiqmaydi, xato ko'rsatiladi */
  error: string | null;
};
type Creds = { url: string; login: string; password: string; ext: string; domain: string; name: string };
/** `liveAi` — korxonada jonli AI yordamchi yoqilgan (`lib/crm/live-ai.ts`) */
type Snapshot = { status: PhoneStatus; error: string | null; ext: string | null; calls: PhoneCall[]; liveAi: boolean; liveOpts: LiveOpts | null };

const ICE: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

class Phone {
  private snap: Snapshot = { status: "init", error: null, ext: null, calls: [], liveAi: false, liveOpts: null };
  private subs = new Set<() => void>();
  private ws: WebSocket | null = null;
  private creds: Creds | null = null;
  private sessid = uuid();
  private seq = 0;
  private pending = new Map<number, { ok: (v: Record<string, unknown>) => void; fail: (e: Error) => void }>();
  private rtc = new Map<string, { pc: RTCPeerConnection; stream: MediaStream | null; offer?: string; remoteSet: boolean; meter?: { ctx: AudioContext; an: AnalyserNode } }>();
  private audio: HTMLAudioElement | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  /** Parol noto'g'ri — qayta-qayta urinmaymiz (PBX IP'ni bloklab qo'ymasin); «Qayta ulash» yoki sahifa yangilanganda qayta */
  private authFailed = false;

  // ——— kuzatuv
  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  getSnapshot = () => this.snap;
  private set(p: Partial<Snapshot>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()); }
  private patch(id: string, p: Partial<PhoneCall>) {
    this.set({ calls: this.snap.calls.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  }
  get ready() { return this.snap.status === "ready"; }
  get snapshotStatus() { return this.snap.status; }

  // ——— ulanish
  async start(force = false) {
    if (typeof window === "undefined" || (this.started && !force)) return;
    if (!this.started) {
      // Sahifa yopilsa / boshqa saytga o'tilsa — davom etayotgan qo'ng'iroq uziladi (ochiq qolib ketmasin)
      window.addEventListener("pagehide", () => {
        for (const c of this.snap.calls) {
          if (c.state === "ended" || !this.ws || this.ws.readyState !== WebSocket.OPEN) continue;
          this.ws.send(JSON.stringify({ jsonrpc: "2.0", method: "verto.bye", id: ++this.seq,
            params: { cause: "NORMAL_CLEARING", causeCode: 16, dialogParams: this.dialog(c.id), sessid: this.sessid } }));
        }
      });
    }
    this.started = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    try {
      const r = await fetch("/api/pbx/phone", { cache: "no-store" });
      const j = (await r.json()) as { creds: Creds | null; liveAi?: boolean; liveOpts?: LiveOpts | null };
      if (!j.creds) { this.set({ status: "off", error: null, ext: null }); return; }
      this.creds = j.creds;
      this.set({ ext: j.creds.ext, liveAi: !!j.liveAi, liveOpts: j.liveOpts ?? null });
      this.connect();
    } catch {
      this.set({ status: "error", error: "Ulanish ma'lumoti olinmadi" });
      this.scheduleRetry();
    }
  }

  private connect() {
    const c = this.creds;
    if (!c) return;
    this.ws?.close();
    this.set({ status: "connecting", error: null });
    const ws = new WebSocket(c.url);
    this.ws = ws;
    ws.onopen = () => {
      this.rpc("login", { login: c.login, passwd: c.password, sessid: this.sessid, loginParams: {}, userVariables: {} })
        .then(() => { this.retry = 0; this.set({ status: "ready", error: null }); })
        .catch((e: Error) => {
          this.authFailed = /auth|-32001/i.test(e.message);
          this.set({ status: "error", error: this.authFailed ? "Ichki raqam paroli noto'g'ri (CRM → Sozlamalar → Telefoniya)" : e.message });
          ws.close();
        });
    };
    ws.onmessage = (ev) => this.onMessage(String(ev.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const [, p] of this.pending) p.fail(new Error("Ulanish uzildi"));
      this.pending.clear();
      if (this.snap.status === "kicked" || this.authFailed) return;
      if (this.snap.status !== "error") this.set({ status: "connecting" });
      this.scheduleRetry();
    };
  }

  private scheduleRetry() {
    if (this.retryTimer) return;
    const wait = Math.min(30_000, 2_000 * 2 ** Math.min(this.retry++, 4));
    this.retryTimer = setTimeout(() => { this.retryTimer = null; if (this.creds) this.connect(); else void this.start(true); }, wait);
  }

  /** Qayta ulanish (masalan, sessiya boshqa joyda ochilgandan keyin) */
  reconnect() { this.retry = 0; this.authFailed = false; void this.start(true); }

  private rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Telefon ulanmagan"));
    const id = ++this.seq;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      ws.send(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
      setTimeout(() => { if (this.pending.delete(id)) fail(new Error("Javob kelmadi")); }, 15_000);
    });
  }

  private onMessage(raw: string) {
    let m: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message?: string } };
    try { m = JSON.parse(raw); } catch { return; }
    if (m.method) {
      // Server so'rovi — avval tasdiq
      if (m.id != null) this.ws?.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { method: m.method } }));
      void this.onServer(m.method, m.params ?? {});
      return;
    }
    if (m.id == null) return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.error) p.fail(new Error(`${m.error.message ?? "Xato"} (${m.error.code ?? ""})`));
    else p.ok(m.result ?? {});
  }

  private async onServer(method: string, p: Record<string, unknown>) {
    const callID = String(p.callID ?? "");
    switch (method) {
      case "verto.invite": {
        if (!callID || this.snap.calls.some((c) => c.id === callID)) return;
        const number = String(p.caller_id_number ?? "");
        const name = p.caller_id_name && String(p.caller_id_name) !== number ? String(p.caller_id_name) : null;
        this.rtc.set(callID, { pc: this.newPc(callID), stream: null, offer: String(p.sdp ?? ""), remoteSet: false });
        this.addCall({ id: callID, direction: "in", number, name, state: "ringing" });
        return;
      }
      case "verto.media":
      case "verto.answer": {
        const r = this.rtc.get(callID);
        if (r && p.sdp && !r.remoteSet) {
          try { await r.pc.setRemoteDescription({ type: "answer", sdp: String(p.sdp) }); r.remoteSet = true; } catch { /* takror */ }
        }
        if (method === "verto.answer") this.patch(callID, { state: "active", answeredAt: Date.now() });
        else this.patch(callID, { state: "early" });
        return;
      }
      case "verto.bye":
        this.finish(callID, String(p.cause ?? "NORMAL_CLEARING"));
        return;
      case "verto.attach":
        // Qayta ulanishdan keyingi eski qo'ng'iroq — uzib qo'yamiz (holatini tiklab bo'lmaydi)
        if (callID) void this.rpc("verto.bye", { cause: "NORMAL_CLEARING", causeCode: 16, dialogParams: { callID }, sessid: this.sessid }).catch(() => {});
        return;
      case "verto.punt":
        this.set({ status: "kicked", error: "Telefon boshqa joyda (boshqa tab yoki dastur) ochildi" });
        this.ws?.close();
        return;
      default:
        return;
    }
  }

  // ——— ovoz
  private remoteAudio() {
    if (!this.audio) {
      const a = document.createElement("audio");
      a.autoplay = true;
      a.setAttribute("playsinline", "");
      a.style.display = "none";
      document.body.appendChild(a);
      this.audio = a;
    }
    return this.audio;
  }

  private newPc(callID: string) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.ontrack = (e) => {
      const a = this.remoteAudio();
      a.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void a.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") void this.hangup(callID, "Ovoz ulanmadi", true);
    };
    return pc;
  }

  private async mic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Brauzer mikrofonni qo'llamaydi (https kerak)");
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false }); }
    catch { throw new Error("Mikrofonga ruxsat berilmadi — manzil qatoridagi belgidan ruxsat bering"); }
  }

  /** ICE nomzodlari yig'ilguncha kutish (Verto to'liq SDP kutadi), ko'pi bilan 3 s */
  private iceDone(pc: RTCPeerConnection) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise<void>((done) => {
      const t = setTimeout(done, 3_000);
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); done(); } });
    });
  }

  private dialog(id: string, extra: Record<string, unknown> = {}) {
    const c = this.creds!;
    const call = this.snap.calls.find((x) => x.id === id);
    return {
      callID: id, login: c.login, destination_number: call?.number ?? "", caller_id_name: c.name, caller_id_number: c.ext,
      remote_caller_id_name: call?.name ?? "", remote_caller_id_number: call?.number ?? "",
      useVideo: false, useStereo: false, screenShare: false, dedEnc: false, mirrorInput: false, userVariables: {}, tag: "", localTag: null, ...extra,
    };
  }

  private addCall(c: Pick<PhoneCall, "id" | "direction" | "number" | "name" | "state">) {
    this.set({
      calls: [...this.snap.calls.filter((x) => x.state !== "ended"),
        { ...c, startedAt: Date.now(), answeredAt: null, endedAt: null, muted: false, held: false, cause: null, error: null }],
    });
  }

  private finish(id: string, cause: string | null, error: string | null = null) {
    const r = this.rtc.get(id);
    if (r) {
      void r.meter?.ctx.close().catch(() => {});
      r.stream?.getTracks().forEach((t) => t.stop());
      try { r.pc.close(); } catch { /* yopilgan */ }
      this.rtc.delete(id);
    }
    if (this.snap.calls.some((c) => c.id === id && c.state !== "ended")) this.patch(id, { state: "ended", endedAt: Date.now(), cause, error });
  }

  // ——— amallar
  /** Umumiy ichki raqamda qo'ng'iroq kimniki ekanini bilish uchun serverga belgi (`lib/pbx/attribution.ts`); xatosi qo'ng'iroqqa ta'sir qilmaydi */
  private intent(number: string, direction: "OUT" | "IN") {
    void fetch("/api/pbx/intent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: number, direction }) }).catch(() => {});
  }

  /** Raqamga qo'ng'iroq: raqam faqat raqamlar bilan (998901234567) — onlinePBX chiquvchi qoidasi o'zi ulaydi */
  async call(raw: string, name?: string | null): Promise<string | null> {
    const number = dialNumber(raw);
    if (!number) return "Raqam kiritilmagan";
    if (!this.ready || !this.creds) return "Brauzer telefoni ulanmagan";
    if (this.snap.calls.some((c) => c.state !== "ended")) return "Avval joriy qo'ng'iroqni tugating";
    const id = uuid();
    this.addCall({ id, direction: "out", number, name: name ?? null, state: "calling" });
    this.intent(number, "OUT");
    try {
      const stream = await this.mic();
      const pc = this.newPc(id);
      this.rtc.set(id, { pc, stream, remoteSet: false });
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      await pc.setLocalDescription(await pc.createOffer({ offerToReceiveAudio: true }));
      await this.iceDone(pc);
      await this.rpc("verto.invite", { sdp: pc.localDescription?.sdp, dialogParams: this.dialog(id), sessid: this.sessid });
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Qo'ng'iroq boshlanmadi";
      this.finish(id, null, msg);
      return msg;
    }
  }

  async answer(id: string): Promise<string | null> {
    const r = this.rtc.get(id);
    if (!r?.offer) return "Qo'ng'iroq topilmadi";
    const num = this.snap.calls.find((c) => c.id === id)?.number;
    if (num) this.intent(num, "IN");
    try {
      const stream = await this.mic();
      r.stream = stream;
      await r.pc.setRemoteDescription({ type: "offer", sdp: r.offer });
      r.remoteSet = true;
      stream.getTracks().forEach((t) => r.pc.addTrack(t, stream));
      await r.pc.setLocalDescription(await r.pc.createAnswer());
      await this.iceDone(r.pc);
      await this.rpc("verto.answer", { sdp: r.pc.localDescription?.sdp, dialogParams: this.dialog(id), sessid: this.sessid });
      this.patch(id, { state: "active", answeredAt: Date.now() });
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Javob berilmadi";
      await this.hangup(id, msg, true);
      return msg;
    }
  }

  /** Tugatish yoki rad etish (jiringlayotgan kiruvchida — CALL_REJECTED) */
  async hangup(id: string, cause?: string, isError = false) {
    const c = this.snap.calls.find((x) => x.id === id);
    if (!c || c.state === "ended") return;
    const reject = c.direction === "in" && c.state === "ringing";
    await this.rpc("verto.bye", {
      cause: reject ? "CALL_REJECTED" : "NORMAL_CLEARING", causeCode: reject ? 21 : 16, dialogParams: this.dialog(id), sessid: this.sessid,
    }).catch(() => {});
    this.finish(id, isError ? null : cause ?? (reject ? "CALL_REJECTED" : "NORMAL_CLEARING"), isError ? cause ?? "Xato" : null);
  }

  /** Ovoz darajasi (diagramma uchun): suhbatdosh + o'z mikrofoni bitta analizatorda; ovoz kelmaguncha null */
  meter(id: string): AnalyserNode | null {
    const r = this.rtc.get(id);
    if (!r) return null;
    if (r.meter) return r.meter.an;
    const tracks = [...r.pc.getReceivers().map((x) => x.track), ...(r.stream?.getAudioTracks() ?? [])].filter((t) => t && t.kind === "audio" && t.readyState === "live");
    if (!tracks.length) return null;
    try {
      const A = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!A) return null;
      const ctx = new A();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      for (const t of tracks) ctx.createMediaStreamSource(new MediaStream([t])).connect(an);
      void ctx.resume().catch(() => {});
      r.meter = { ctx, an };
      return an;
    } catch { return null; }
  }

  /** Jonli yordamchi uchun ikki tomon ovozi alohida: operator mikrofoni va suhbatdosh (`components/live-assist.tsx`) */
  streams(id: string): { op: MediaStream | null; cl: MediaStream | null } {
    const r = this.rtc.get(id);
    if (!r) return { op: null, cl: null };
    const remote = r.pc.getReceivers().map((x) => x.track).filter((t) => t && t.kind === "audio" && t.readyState === "live");
    const local = (r.stream?.getAudioTracks() ?? []).filter((t) => t.readyState === "live");
    return { op: local.length ? new MediaStream(local) : null, cl: remote.length ? new MediaStream(remote) : null };
  }

  dtmf(id: string, digit: string) {
    void this.rpc("verto.info", { dtmf: digit, dialogParams: this.dialog(id), sessid: this.sessid }).catch(() => {});
  }

  toggleMute(id: string) {
    const r = this.rtc.get(id), c = this.snap.calls.find((x) => x.id === id);
    if (!r?.stream || !c) return;
    const muted = !c.muted;
    r.stream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    this.patch(id, { muted });
  }

  async toggleHold(id: string) {
    const c = this.snap.calls.find((x) => x.id === id);
    if (!c || c.state !== "active") return;
    const held = !c.held;
    try {
      await this.rpc("verto.modify", { action: held ? "hold" : "unhold", dialogParams: this.dialog(id), sessid: this.sessid });
      this.patch(id, { held });
    } catch { /* server qo'llamasa — o'zgarmaydi */ }
  }

  /** Tugagan qo'ng'iroqni ro'yxatdan olib tashlash (natija saqlangandan keyin) */
  dismiss(id: string) { this.set({ calls: this.snap.calls.filter((c) => c.id !== id) }); }
}

/**
 * Terilgan raqam → onlinePBX formati: «99 829 60 02», «998296002» (9 xona) → 998998296002; «+998 99 829 60 02» → 998998296002;
 * «8 99 829 60 02» → 998998296002. Qisqa ichki raqam (101) va * # o'zgarmaydi.
 */
export function dialNumber(raw: string): string {
  const d = raw.replace(/[^\d*#]/g, "");
  if (/^\d{9}$/.test(d)) return `998${d}`;
  if (/^8\d{9}$/.test(d)) return `998${d.slice(1)}`;
  return d;
}

const g = globalThis as unknown as { __insofPhone?: Phone };
export const phone: Phone = typeof window === "undefined" ? new Phone() : (g.__insofPhone ??= new Phone());

const SERVER: Snapshot = { status: "off", error: null, ext: null, calls: [], liveAi: false, liveOpts: null };
export function usePhone(): Snapshot {
  return useSyncExternalStore(phone.subscribe, phone.getSnapshot, () => SERVER);
}

/**
 * Brauzer telefoni ulanmagan bo'lsa: telefonda (sensorli ekran) — oddiy `tel:` qo'ng'iroq; kompyuterda — hech qayerga
 * yo'naltirilmaydi (macOS «Телефон» ilovasi ochilmasin), sababi qaytariladi.
 */
/** Brauzer telefoni sozlangan (parol bor), lekin hali ulanmagan — eski click-to-call o'rniga holatini aytamiz */
export function phoneNotReady(): string | null {
  // Faqat ulanayotganda kutamiz; xato (masalan parol) bo'lsa — eski click-to-call ishlayversin (amoCRM/ilova ochiq bo'lsa ulanadi)
  return phone.snapshotStatus === "connecting" ? "Telefon ulanmoqda — bir necha soniyadan keyin qayta bosing" : null;
}

export function phoneFallback(tel: string | null): string | null {
  if (typeof window !== "undefined" && tel && window.matchMedia?.("(pointer: coarse)").matches) {
    window.location.href = tel.startsWith("tel:") ? tel : `tel:${tel}`;
    return null;
  }
  if (phone.snapshotStatus === "connecting") return "Telefon ulanmoqda — bir necha soniyadan keyin qayta bosing";
  if (phone.snapshotStatus === "error" || phone.snapshotStatus === "kicked") return "Telefon ulanmagan — pastki o'ngdagi telefon tugmasidan «Qayta ulash»";
  return "Kompyuterdan qo'ng'iroq uchun sizga ichki raqam va uning paroli berilishi kerak (CRM → Sozlamalar → Telefoniya)";
}
