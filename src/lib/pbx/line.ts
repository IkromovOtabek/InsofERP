import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { PhoneCreds } from "./secret";
import { OWNER_RING_MS, ringWaitMs, type PhoneCommand, type PhoneEvent } from "./signaling";

type Peer = { id: string; userId: string; name: string; send: (event: PhoneEvent) => void };
type Dialog = {
  id: string; number: string;
  // Chiquvchi yoki javob berilgan suhbatni faqat boshlagan/ko'targan tab boshqaradi.
  active?: Peer;
  incoming?: {
    sdp: string; startedAt: number; ownerId?: string | null; offered: Set<Peer>; declined: Set<string>;
    answering?: Peer; timer?: ReturnType<typeof setTimeout>;
  };
};
type Hooks = {
  owner: (number: string) => Promise<string | null>;
  intent: (userId: string, number: string, direction: "IN" | "OUT") => Promise<void>;
  closed: () => void;
};
type Reply = { error?: { code?: number; message?: string } };
type Packet = Reply & { id?: number; method?: string; params?: Record<string, unknown> };

const disconnected = "Telefon serveri bilan aloqa uzildi";
const NO_REPLY = "onlinePBX javob bermadi";
const taken = "Qo'ng'iroq tugagan yoki boshqa xodim javob berdi";

/**
 * Bitta ichki raqam — bitta Verto sessiyasi. WebRTC ovozi brauzerda qoladi.
 * Kiruvchi SDP mas'ulga darhol, qolganlarga faqat javob bo'lmasa yuboriladi.
 */
export class PbxLine {
  private readonly sessid = randomUUID();
  private seq = 0;
  private readonly peers = new Map<string, Peer>();
  private readonly calls = new Map<string, Dialog>();
  private readonly pending = new Map<number, (reply?: Reply) => void>();
  private ready = false;
  private closed = false;
  private alive = true;
  private heartbeat: ReturnType<typeof setInterval>;

  constructor(private ws: WebSocket, private creds: PhoneCreds, private hooks: Hooks) {
    ws.on("open", () => {
      void this.rpc("login", { login: creds.login, passwd: creds.password, loginParams: {}, userVariables: {} })
        .then(() => {
          this.ready = true;
          for (const peer of this.peers.values()) peer.send({ type: "ready" });
        })
        .catch((e: Error) => this.close(e.message, e.message !== AUTH_ERROR));
    });
    ws.on("message", (data) => {
      let packet: Packet;
      try { packet = JSON.parse(data.toString()); } catch { return; }
      if (packet && !this.closed) this.receive(packet);
    });
    ws.on("error", () => this.close("onlinePBX bilan aloqa o'rnatilmadi"));
    ws.on("close", () => this.close(disconnected));
    // WebSocket ping kadrini onlinePBX ~10 s dan keyin ulanishni uzib javob beradi (1006), shuning uchun
    // jonlilik Verto so'rovi bilan tekshiriladi: har qanday javob (xato ham) — ulanish tirik.
    this.heartbeat = setInterval(() => {
      if (!this.alive) return this.close(disconnected);
      if (!this.ready || ws.readyState !== WebSocket.OPEN) return;
      this.alive = false;
      this.rpc("echo", {}).then(
        () => { this.alive = true; },
        (e: Error) => { if (e.message !== disconnected && e.message !== NO_REPLY) this.alive = true; },
      );
    }, 25_000);
  }

  join(peer: Peer) {
    this.peers.set(peer.id, peer);
    if (this.ready) peer.send({ type: "ready" });
    for (const call of this.calls.values()) this.ring(call);
    return () => {
      if (!this.peers.delete(peer.id)) return;
      for (const call of this.calls.values()) {
        call.incoming?.offered.delete(peer);
        if (call.active === peer || call.incoming?.answering === peer) {
          this.remove(call);
          for (const other of call.incoming?.offered ?? []) other.send({ type: "dismiss", id: call.id });
          void this.bye(call, peer).catch(() => {});
        }
      }
      if (!this.peers.size) this.close(disconnected);
    };
  }

  private close(message: string, retry = true) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.hooks.closed();
    for (const call of this.calls.values()) this.remove(call);
    for (const done of this.pending.values()) done();
    const peers = [...this.peers.values()];
    this.peers.clear();
    for (const p of peers) p.send({ type: "error", message, retry });
    this.ws.terminate();
  }

  private rpc(method: string, params: Record<string, unknown>) {
    return new Promise<void>((ok, fail) => {
      if (this.closed || this.ws.readyState !== WebSocket.OPEN) return fail(new Error(disconnected));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(NO_REPLY));
      }, 12_000);
      this.pending.set(id, (reply) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (!reply) return fail(new Error(disconnected));
        if (!reply.error) return ok();
        const auth = reply.error.code === -32001 || /auth/i.test(reply.error.message ?? "");
        fail(new Error(auth ? AUTH_ERROR : "onlinePBX so'rovni rad etdi"));
      });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, sessid: this.sessid } }));
    });
  }

  private receive(m: Packet) {
    if (!m.method) {
      if (m.id != null) this.pending.get(m.id)?.(m);
      return;
    }
    if (m.id != null) this.ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { method: m.method } }));
    const p = m.params ?? {};
    const id = String(p.callID ?? "");
    if (m.method === "verto.punt") return this.close("Ichki raqam boshqa dasturda ochildi", false);
    if (!id) return;
    const call = this.calls.get(id);
    if (m.method === "verto.attach" && !call) {
      void this.rpc("verto.bye", { cause: "NORMAL_CLEARING", causeCode: 16, dialogParams: { callID: id } }).catch(() => {});
    }
    if (m.method === "verto.invite" && !call && p.sdp) {
      const number = String(p.caller_id_number ?? "");
      const incoming: NonNullable<Dialog["incoming"]> = {
        sdp: String(p.sdp), startedAt: Date.now(), offered: new Set(), declined: new Set(),
      };
      const next = { id, number, incoming };
      this.calls.set(id, next);
      // Qidiruv sekinlashsa ham qo'ng'iroq yo'qolmaydi. Mijoz aniqlanmaguncha
      // birinchi 10 soniyada hech kimga taklif yuborilmaydi.
      const forward = () => {
        const remaining = incoming.startedAt + OWNER_RING_MS - Date.now();
        if (remaining > 0) {
          incoming.timer = setTimeout(forward, remaining);
          return;
        }
        incoming.ownerId ??= null;
        this.ring(next);
      };
      incoming.timer = setTimeout(forward, OWNER_RING_MS);
      void this.hooks.owner(number).then((ownerId) => {
        if (incoming.ownerId !== undefined) return;
        incoming.ownerId = ownerId;
        this.ring(next);
      }).catch(() => { /* yuqoridagi taymer ishlaydi */ });
      return;
    }
    if (!call) return;
    if (m.method === "verto.bye") {
      this.remove(call);
      for (const peer of call.active ? [call.active] : call.incoming?.offered ?? []) {
        peer.send({ type: "bye", id, cause: String(p.cause ?? "NORMAL_CLEARING") });
      }
    } else if (call.active && (m.method === "verto.answer" || m.method === "verto.media")) {
      call.active.send({ type: m.method === "verto.answer" ? "answer" : "media", id, sdp: p.sdp ? String(p.sdp) : undefined });
    }
  }

  private ring(call: Dialog) {
    const inc = call.incoming;
    if (!inc || inc.ownerId === undefined || this.calls.get(call.id) !== call || call.active || inc.answering) return;
    for (const peer of this.peers.values()) {
      if (inc.declined.has(peer.userId) || inc.offered.has(peer)) continue;
      if (ringWaitMs(inc.ownerId, peer.userId, inc.startedAt) > 0) continue;
      inc.offered.add(peer);
      peer.send({ type: "invite", id: call.id, number: call.number, sdp: inc.sdp, backup: !!inc.ownerId && inc.ownerId !== peer.userId });
    }
  }

  private remove(call: Dialog) {
    clearTimeout(call.incoming?.timer);
    if (this.calls.get(call.id) === call) this.calls.delete(call.id);
  }

  private dialog(call: Dialog, peer: Peer) {
    return {
      callID: call.id, login: this.creds.login, destination_number: call.number, caller_id_name: peer.name,
      caller_id_number: this.creds.ext, remote_caller_id_name: "", remote_caller_id_number: call.number,
      useVideo: false, useStereo: false, screenShare: false, dedEnc: false, mirrorInput: false,
      userVariables: {}, tag: "", localTag: null,
    };
  }

  private bye(call: Dialog, peer: Peer, reject = false) {
    return this.rpc("verto.bye", {
      cause: reject ? "CALL_REJECTED" : "NORMAL_CLEARING", causeCode: reject ? 21 : 16, dialogParams: this.dialog(call, peer),
    });
  }

  async command(userId: string, peerId: string, cmd: PhoneCommand) {
    const peer = this.peers.get(peerId);
    if (!peer || peer.userId !== userId || !this.ready || this.closed) throw new Error(disconnected);
    const call = this.calls.get(cmd.id);
    if (cmd.action === "call") {
      if (call || [...this.calls.values()].some((c) => c.active === peer)) throw new Error("Avval joriy qo'ng'iroqni tugating");
      const outgoing = { id: cmd.id, number: cmd.number, active: peer };
      this.calls.set(cmd.id, outgoing);
      void this.hooks.intent(userId, cmd.number, "OUT").catch(() => {});
      try { await this.rpc("verto.invite", { sdp: cmd.sdp, dialogParams: this.dialog(outgoing, peer) }); }
      catch (e) { this.remove(outgoing); throw e; }
      return;
    }
    if (!call) throw new Error(taken);
    const inc = call.incoming;
    if (inc && !call.active && inc.offered.has(peer)) {
      if (inc.answering) throw new Error(taken);
      if (cmd.action === "answer") {
        // Bir jarayonda await'dan oldin band qilinadi. Ikkinchi javob PBX'ga bormaydi.
        inc.answering = peer;
        try {
          await this.rpc("verto.answer", { sdp: cmd.sdp, dialogParams: this.dialog(call, peer) });
        } catch (e) {
          inc.answering = undefined;
          this.ring(call);
          throw e;
        }
        if (this.calls.get(call.id) !== call) throw new Error(taken);
        call.active = peer;
        clearTimeout(inc.timer);
        call.incoming = undefined;
        for (const other of inc.offered) if (other !== peer) other.send({ type: "dismiss", id: call.id });
        void this.hooks.intent(userId, call.number, "IN").catch(() => {});
        return;
      }
      if (cmd.action === "bye") {
        // Bir xodimning rad etishi boshqa xodimga keladigan qo'ng'iroqni uzmasin.
        inc.declined.add(userId);
        for (const other of inc.offered) if (other.userId === userId) {
          inc.offered.delete(other);
          if (other !== peer) other.send({ type: "dismiss", id: call.id });
        }
        if ([...this.peers.values()].some((p) => !inc.declined.has(p.userId))) return;
        this.remove(call);
        return this.bye(call, peer, true);
      }
    }
    if (call.active !== peer) throw new Error(taken);
    const dialogParams = this.dialog(call, peer);
    if (cmd.action === "bye") { this.remove(call); return this.bye(call, peer); }
    if (cmd.action === "hold") return this.rpc("verto.modify", { action: cmd.held ? "hold" : "unhold", dialogParams });
    if (cmd.action === "dtmf") return this.rpc("verto.info", { dtmf: cmd.digit, dialogParams });
    throw new Error(taken);
  }
}

const AUTH_ERROR = "Ichki raqamga kirish rad etildi. Telefoniya sozlamalarini tekshiring.";
