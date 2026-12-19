import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { liveCalls } from "@/lib/pbx/live";
import { pbxBus } from "@/lib/pbx/bus";
import { pbxEnabled } from "@/lib/pbx/onlinepbx";
import { crmOwnOnly } from "@/lib/crm/scope";

export const dynamic = "force-dynamic";

/**
 * Jonli qo'ng'iroqlar oqimi (Server-Sent Events): webhook kelishi bilan darhol yuboriladi — tab orqa fonda bo'lsa ham
 * (brauzer orqa fondagi taymerlarni sekinlashtiradi, ochiq ulanishni emas). Har 20 s izoh-yurak urishi (nginx ulanishni uzmasin),
 * har 15 s zaxira tekshiruv. `no-transform` — Next siqishi oqimni ushlab qolmasin; `X-Accel-Buffering: no` — nginx buferlamasin.
 */
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return new Response("Kirish kerak", { status: 401 });
  if (!pbxEnabled() || !canDo(s, "crm", "calls")) return new Response("Ruxsat yo'q", { status: 403 });
  const userId = s.userId;
  const ownOnly = crmOwnOnly(s);
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(ctl) {
      let closed = false, last = "", timer: ReturnType<typeof setTimeout> | undefined;
      let ringTimer: ReturnType<typeof setTimeout> | undefined;
      let revision = 0;
      const write = (t: string) => { if (!closed) { try { ctl.enqueue(enc.encode(t)); } catch { cleanup(); } } };
      const push = async () => {
        try {
          const current = ++revision;
          let next = Infinity;
          const calls = await liveCalls(userId, ownOnly, (ms) => { next = Math.min(next, ms); });
          if (closed || current !== revision) return;
          // 10 soniya o'tganda PBX yangi webhook yubormasligi mumkin. Avval holatni qayta o'qiymiz.
          clearTimeout(ringTimer);
          if (Number.isFinite(next)) ringTimer = setTimeout(push, next);
          const json = JSON.stringify(calls);
          if (json !== last) { last = json; write(`data: ${json}\n\n`); }
        } catch { /* baza vaqtincha javob bermasa — keyingi safar */ }
      };
      // Bir nechta hodisa ketma-ket kelsa — bitta so'rov
      const onChange = () => { clearTimeout(timer); timer = setTimeout(push, 150); };
      const beat = setInterval(() => write(": ping\n\n"), 20_000);
      const poll = setInterval(push, 15_000);
      pbxBus.on("change", onChange);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(beat); clearInterval(poll); clearTimeout(timer); clearTimeout(ringTimer);
        pbxBus.off("change", onChange);
        try { ctl.close(); } catch { /* allaqachon yopilgan */ }
      };
      req.signal.addEventListener("abort", () => cleanup());
      write("retry: 3000\n\n");
      void push().then(() => { if (!last) write("data: []\n\n"); });
    },
    cancel() { cleanup(); },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
