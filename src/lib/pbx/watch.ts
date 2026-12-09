/**
 * onlinePBX sinxroni — korxona jarayonida har daqiqada (`sync.ts` → `syncCalls`). Sozlanmagan korxonada hech narsa qilmaydi.
 * `ONLINEPBX_WATCH=off` — o'chirish; test rejimida sukut bo'yicha o'chiq.
 */
let timer: ReturnType<typeof setInterval> | null = null;

export function startPbxWatch(intervalMs = 60_000) {
  if (timer) return;
  const run = () => {
    import("./sync").then((m) => m.syncCalls()).catch((e) => console.error("[pbx-watch]", e instanceof Error ? e.message : e))
      // AI qo'ng'iroq tahlili (`lib/crm/call-ai.ts`) — sozlamada yoqilmagan bo'lsa hech narsa qilmaydi
      .then(() => import("@/lib/crm/call-ai")).then((m) => m.runCallAi()).catch((e) => console.error("[call-ai]", e instanceof Error ? e.message : e))
      // Kunlik qo'ng'iroqlar hisoboti (`lib/crm/call-report.ts`) — belgilangan soatdan keyin kuniga bir marta
      .then(() => import("@/lib/crm/call-report")).then((m) => m.runDailyCallReport()).catch((e) => console.error("[call-report]", e instanceof Error ? e.message : e));
  };
  timer = setInterval(run, intervalMs);
  timer.unref?.();
  setTimeout(run, 50_000).unref?.();
}
