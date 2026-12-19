import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { canDo } from "@/lib/permissions";
import { externalAllowed } from "@/lib/test-mode";
import { noteCallIntent } from "@/lib/pbx/attribution";
import { PbxLine } from "@/lib/pbx/line";
import { pbxEnabled } from "@/lib/pbx/onlinepbx";
import { incomingOwner } from "@/lib/pbx/routing";
import { phoneCreds } from "@/lib/pbx/secret";
import { phoneRequest, type PhoneEvent } from "@/lib/pbx/signaling";

export const dynamic = "force-dynamic";

// Har korxonada bitta Node jarayoni ishlaydi. Tablar bir ichki raqamni bo'lishadi.
const g = globalThis as typeof globalThis & { __pbxLines?: Map<string, PbxLine> };
const lines = g.__pbxLines ??= new Map<string, PbxLine>();

async function operator() {
  const s = await getSession();
  if (!s || !canDo(s, "crm", "calls") || !pbxEnabled()) return null;
  const user = await db.user.findUnique({ where: { id: s.userId }, select: { pbxExt: true } });
  return { userId: s.userId, name: s.fullName, ext: user?.pbxExt };
}

/** Hodisalar oddiy HTTPS orqali keladi. PBX paroli va Verto sessiyasi brauzerga berilmaydi. */
export async function GET(req: Request) {
  const me = await operator();
  if (!me) return new Response(null, { status: 403 });
  if (!req.headers.get("accept")?.includes("text/event-stream")) {
    return Response.json({ creds: null }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (!me.ext) {
    return new Response("data: {\"type\":\"off\"}\n\n", { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
  }
  const { userId, ext, name } = me;
  const id = randomUUID();
  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(ctl) {
      let left = false;
      let leave: (() => void) | undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      cleanup = () => {
        if (left) return;
        left = true;
        clearInterval(heartbeat);
        req.signal.removeEventListener("abort", cleanup);
        leave?.();
        try { ctl.close(); } catch { /* brauzer uzilgan */ }
      };
      if (req.signal.aborted) return cleanup();
      req.signal.addEventListener("abort", cleanup);
      const send = (event: PhoneEvent) => {
        if (left) return;
        try { ctl.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`)); } catch { cleanup(); }
        if (event.type === "error" || event.type === "off") cleanup();
      };
      const start = async () => {
        const { liveAiOptions } = await import("@/lib/crm/live-ai");
        const liveOpts = await liveAiOptions().catch(() => null);
        if (left) return;
        send({ type: "connecting", ext, peer: id, liveOpts });
        if (!lines.has(ext)) {
          const creds = await phoneCreds(userId);
          if (left) return;
          if (!creds || creds.ext !== ext || !externalAllowed(creds.url)) return send({ type: "off" });
          // Boshqa tab ham ayni vaqtda parolni olgan bo'lishi mumkin.
          if (!lines.has(ext)) {
            const ws = new WebSocket(creds.url, { handshakeTimeout: 10_000, maxPayload: 256_000, perMessageDeflate: false });
            lines.set(ext, new PbxLine(ws, creds, {
              owner: (number) => incomingOwner(ext, number),
              intent: noteCallIntent,
              closed: () => lines.delete(ext),
            }));
          }
        }
        leave = lines.get(ext)!.join({ id, userId, name, send });
        heartbeat = setInterval(async () => {
          try {
            const current = await operator();
            if (current?.userId !== userId || current.ext !== ext) return send({ type: "off" });
            send({ type: "ping" });
          } catch { send({ type: "error", message: "Telefon ulanishini tekshirib bo'lmadi", retry: true }); }
        }, 20_000);
      };
      void start().catch(() => send({ type: "error", message: "Ichki raqam uchun ulanish ma'lumoti olinmadi", retry: true }));
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}

/** Faqat shu sessiyadagi xodimga taklif qilingan yoki o'zi boshlagan suhbat uchun amal. */
export async function POST(req: Request) {
  const me = await operator();
  if (!me?.ext || req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return new Response(null, { status: 403 });
  if (Number(req.headers.get("content-length")) > 96_000) return new Response(null, { status: 413 });
  const parsed = phoneRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Telefon so'rovi noto'g'ri" }, { status: 400 });
  const line = lines.get(me.ext);
  if (!line) return Response.json({ error: "Telefon ulanmagan" }, { status: 409 });
  try {
    await line.command(me.userId, parsed.data.peer, parsed.data.command);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Amal bajarilmadi" }, { status: 409 });
  }
}
