"use client";

/** Ulanish va kiruvchi navbat ERP serverida (pbx/line.ts), ovoz esa brauzerda WebRTC orqali. */
import type { PhoneCommand, PhoneEvent } from "./signaling";
import { useSyncExternalStore } from "react";
import type { LiveOpts } from "@/lib/crm/live-ai";

/** `init` — ulanish ma'lumoti hali so'ralmagan; `off` — xodimda ichki raqam (telefon) yo'q */
export type PhoneStatus = "init" | "off" | "connecting" | "ready" | "error";
export type CallState = "ringing" | "calling" | "early" | "active" | "ended";
export type PhoneCall = {
  id: string; direction: "in" | "out"; number: string; name: string | null; state: CallState;
  backup?: boolean; startedAt: number; answeredAt: number | null; endedAt: number | null; muted: boolean; held: boolean; cause: string | null;
  /** Bizning tomondagi xato (mikrofon, ulanish) — natija oynasi chiqmaydi, xato ko'rsatiladi */
  error: string | null;
};
/** `liveAi` — korxonada jonli AI yordamchi yoqilgan (`lib/crm/live-ai.ts`) */
type Snapshot = { status: PhoneStatus; error: string | null; ext: string | null; calls: PhoneCall[]; liveAi: boolean; liveOpts: LiveOpts | null };

const ICE: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

class Phone {
  private snap: Snapshot = { status: "init", error: null, ext: null, calls: [], liveAi: false, liveOpts: null };
  private subs = new Set<() => void>();
  private source: EventSource | null = null;
  private peer: string | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private rtc = new Map<string, { pc: RTCPeerConnection; stream: MediaStream | null; offer?: string; answering?: boolean; remoteSet: boolean; meter?: { ctx: AudioContext; an: AnalyserNode } }>();
  private audio: HTMLAudioElement | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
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
  start() {
    if (typeof window === "undefined" || this.started) return;
    this.started = true;
    window.addEventListener("pagehide", this.pause);
    window.addEventListener("pageshow", this.resume);
    this.connect();
  }

  stop() {
    this.started = false;
    this.retry = 0;
    window.removeEventListener("pagehide", this.pause);
    window.removeEventListener("pageshow", this.resume);
    this.pause();
    this.set({ status: "init", error: null, ext: null, calls: [], liveAi: false, liveOpts: null });
  }

  private pause = () => {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.disconnect();
  };
  private resume = (e: PageTransitionEvent) => { if (e.persisted) this.reconnect(); };

  private disconnect() {
    this.source?.close();
    this.source = null;
    this.peer = null;
    if (this.watchdog) clearTimeout(this.watchdog);
    for (const c of this.snap.calls) {
      if (c.state === "ended") continue;
      this.finish(c.id, null, "Telefon bilan aloqa uzildi");
      if (c.state === "ringing") this.dismiss(c.id);
    }
  }

  private fail(message: string, retry = true) {
    this.disconnect();
    this.set({ status: "error", error: message });
    if (!retry || this.retryTimer || !this.started) return;
    const wait = Math.min(30_000, 2_000 * 2 ** Math.min(this.retry++, 4));
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, wait);
  }

  private connect() {
    if (!this.started || this.source) return;
    let source: EventSource;
    try { source = new EventSource("/api/pbx/phone"); }
    catch { this.fail("Telefon xizmatiga ulanib bo'lmadi"); return; }
    this.source = source;
    const watch = (ms: number) => {
      if (this.watchdog) clearTimeout(this.watchdog);
      this.watchdog = setTimeout(() => {
        if (source === this.source) this.fail(this.ready ? "Telefon bilan aloqa uzildi" : "Telefon serveri javob bermadi");
      }, ms);
    };
    watch(15_000);
    source.onerror = () => { if (source === this.source) this.fail("Telefon bilan aloqa uzildi"); };
    source.onmessage = (e) => {
      if (source !== this.source) return;
      let event: PhoneEvent;
      try { event = JSON.parse(e.data); } catch { return; }
      if (event.type === "connecting") {
        this.peer = event.peer;
        this.set({ ext: event.ext, liveAi: !!event.liveOpts, liveOpts: event.liveOpts,
          ...(this.retry === 0 ? { status: "connecting", error: null } : {}) });
        watch(25_000);
      } else if (event.type === "off") {
        this.disconnect();
        this.set({ status: "off", ext: null, error: null, calls: [] });
      } else if (event.type === "error") {
        this.fail(event.message, event.retry);
      } else {
        if (event.type === "ready") {
          this.retry = 0;
          this.set({ status: "ready", error: null });
        }
        if (this.ready) watch(50_000);
        void this.onServer(event);
      }
    };
  }

  reconnect() {
    if (this.ready && this.source) return;
    this.pause();
    this.retry = 0;
    this.set({ status: "connecting", error: null });
    this.connect();
  }

  private async command(command: PhoneCommand) {
    const peer = this.peer;
    if (!this.ready || !peer) throw new Error("Telefon ulanmagan");
    const res = await fetch("/api/pbx/phone", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ peer, command }),
      signal: AbortSignal.timeout(16_000),
    });
    const result = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!res.ok || !result?.ok || this.peer !== peer) throw new Error(result?.error ?? "Telefon bilan aloqa uzildi");
  }

  private async onServer(event: PhoneEvent) {
    if (!("id" in event)) return;
    const { id } = event;
    switch (event.type) {
      case "invite": {
        if (this.snap.calls.some((c) => c.id === id)) return;
        this.rtc.set(id, { pc: this.newPc(id), stream: null, offer: event.sdp, remoteSet: false });
        this.addCall({ id, direction: "in", number: event.number, name: null, state: "ringing", backup: event.backup });
        return;
      }
      case "media":
      case "answer": {
        const r = this.rtc.get(id);
        if (!r || r.offer) return;
        if (event.sdp && !r.remoteSet) {
          try { await r.pc.setRemoteDescription({ type: "answer", sdp: event.sdp }); r.remoteSet = true; } catch { /* takror */ }
        }
        if (this.rtc.get(id) !== r) return;
        if (event.type === "answer") this.patch(id, { state: "active", answeredAt: Date.now() });
        else if (!this.snap.calls.find((c) => c.id === id)?.answeredAt) this.patch(id, { state: "early" });
        return;
      }
      case "dismiss":
        this.finish(id, null);
        this.dismiss(id);
        return;
      case "bye":
        this.finish(id, event.cause);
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

  private addCall(c: Pick<PhoneCall, "id" | "direction" | "number" | "name" | "state" | "backup">) {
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
  /** Raqamga qo'ng'iroq: raqam faqat raqamlar bilan (998901234567) — onlinePBX chiquvchi qoidasi o'zi ulaydi */
  async call(raw: string, name?: string | null): Promise<string | null> {
    const number = dialNumber(raw);
    if (!number) return "Raqam kiritilmagan";
    if (!this.ready || !this.peer) return "Brauzer telefoni ulanmagan";
    if (this.snap.calls.some((c) => c.state !== "ended")) return "Avval joriy qo'ng'iroqni tugating";
    const id = uuid();
    this.addCall({ id, direction: "out", number, name: name ?? null, state: "calling" });
    const peer = this.peer;
    try {
      const stream = await this.mic();
      if (this.peer !== peer || !this.snap.calls.some((c) => c.id === id && c.state === "calling")) {
        stream.getTracks().forEach((t) => t.stop());
        return "Qo'ng'iroq tugagan";
      }
      const pc = this.newPc(id);
      this.rtc.set(id, { pc, stream, remoteSet: false });
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      await pc.setLocalDescription(await pc.createOffer({ offerToReceiveAudio: true }));
      await this.iceDone(pc);
      if (this.rtc.get(id)?.pc !== pc) return "Qo'ng'iroq tugagan";
      await this.command({ action: "call", id, number, sdp: pc.localDescription!.sdp });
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
    if (r.answering || !this.snap.calls.some((c) => c.id === id && c.state === "ringing")) return null;
    r.answering = true;
    try {
      const stream = await this.mic();
      if (this.rtc.get(id) !== r) {
        stream.getTracks().forEach((t) => t.stop());
        return "Qo'ng'iroq tugagan";
      }
      r.stream = stream;
      await r.pc.setRemoteDescription({ type: "offer", sdp: r.offer });
      r.remoteSet = true;
      stream.getTracks().forEach((t) => r.pc.addTrack(t, stream));
      await r.pc.setLocalDescription(await r.pc.createAnswer());
      await this.iceDone(r.pc);
      if (this.rtc.get(id) !== r) return "Qo'ng'iroq tugagan";
      await this.command({ action: "answer", id, sdp: r.pc.localDescription!.sdp });
      if (this.rtc.get(id) !== r) return null;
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
    await this.command({ action: "bye", id }).catch(() => {});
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
    void this.command({ action: "dtmf", id, digit }).catch(() => {});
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
      await this.command({ action: "hold", id, held });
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
  if (phone.snapshotStatus === "error") return "Telefon ulanmagan — pastki o'ngdagi telefon tugmasidan «Qayta ulash»";
  return "Kompyuterdan qo'ng'iroq uchun sizga ichki raqam va uning paroli berilishi kerak (CRM → Sozlamalar → Telefoniya)";
}
