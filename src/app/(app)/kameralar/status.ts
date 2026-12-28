"use client";

import { useEffect, useState } from "react";
import type { CamStatus } from "./types";

const EVERY_MS = 5_000;

/**
 * Kameralar holati va surati — sahifa ko'rinib turgandagina so'raladi: shu so'rov to'xtasa zavod ham surat yuborishni to'xtatadi.
 * `want` — hozir surati kerak bo'lgan kameralar (bo'sh — faqat holat).
 */
export function useCameraStatus(want: () => string[]) {
  const [status, setStatus] = useState<Record<string, CamStatus>>({});
  const [failed, setFailed] = useState(false);
  const [ask] = useState(() => ({ want, now: (() => {}) as (delay?: number) => void }));
  useEffect(() => { ask.want = want; });
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      clearTimeout(timer);
      if (document.hidden) return; // qaytilganda `shown` davom ettiradi
      try {
        const r = await fetch(`/api/kamera/holat?k=${ask.want().join(",")}`, { cache: "no-store" });
        if (!r.ok) throw new Error();
        const list = (await r.json()) as CamStatus[];
        if (stop) return;
        setStatus(Object.fromEntries(list.map((x) => [x.id, x])));
        setFailed(false);
      } catch { if (!stop) setFailed(true); }
      if (!stop) { clearTimeout(timer); timer = setTimeout(tick, EVERY_MS); }
    };
    ask.now = (delay = 0) => { clearTimeout(timer); timer = setTimeout(tick, delay); };
    const shown = () => { if (!document.hidden) ask.now(); };
    ask.now();
    document.addEventListener("visibilitychange", shown);
    return () => { stop = true; clearTimeout(timer); ask.now = () => {}; document.removeEventListener("visibilitychange", shown); };
  }, [ask]);
  const known = Object.values(status);
  return { status, failed, agentDown: known.length > 0 && known.every((x) => !x.agent), refresh: ask };
}
