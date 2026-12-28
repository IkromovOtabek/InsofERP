"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { FRESH_MS, LiveBadge } from "./badge";
import { canPlay, Feed, h264, mediaSource, NO_MSE } from "./feed";

/** Tezlashtirilgan yozuvda registrator ulgurayotganini shuncha soniyada bir o'lchaymiz */
const PACE_SEC = 8;

/** Bitta kamera videosi: server oqimi (fMP4) → MediaSource. Uzilsa o'zi qayta ulanadi; H.265 ochilmasa zavod H.264 ga o'girib beradi. */
export function LivePlayer({ id, main, at, poster, over, onReady, onFail, onTime, onEnd, paused, sound, onSilent, rate = 1, onSlow, videoRef }: {
  id: string; main: boolean;
  /** Berilsa — jonli emas, registratordagi yozuv shu paytdan (ms) */
  at?: number;
  paused?: boolean;
  /** Yozuvda ko'rinib turgan payt (ms) */
  onTime?: (ms: number) => void;
  /** Yozuv bo'lagi ko'rib tugatildi — davomi shu paytdan */
  onEnd?: (ms: number) => void;
  /** Oxirgi surat — video kelguncha qora ekran o'rniga */
  poster?: string;
  /** Boshqa sifat ustida ochilmoqda: tayyor bo'lguncha pastdagi video ko'rinib turadi */
  over?: boolean;
  onReady?: () => void; onFail?: () => void;
  /** Ovoz bilan (faqat jonli). `onSilent` — so'raldi, lekin oqimda ovoz yo'q */
  sound?: boolean; onSilent?: () => void;
  /** Yozuv tezligi. `onSlow` — registrator bu tezlikda ulgurmayapti */
  rate?: number; onSlow?: () => void;
  /** Surat olish uchun <video> */
  videoRef?: React.RefObject<HTMLVideoElement | null>;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"wait" | "play" | "error">("wait");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [fresh, setFresh] = useState(true);
  const on = useRef({ onFail, onEnd, onSilent, onSlow });
  const feedNow = useRef<Feed | null>(null);
  /** Oxirgi bo'lak kelgan vaqt — «Jonli» belgisi shunga qarab */
  const gotAt = useRef(0);
  useEffect(() => { on.current = { onFail, onEnd, onSilent, onSlow }; });
  // Alohida ref: sifat almashganda `videoRef` boshqa o'yinchiga o'tadi, lekin oqim qayta ulanmasin
  useEffect(() => { if (videoRef) videoRef.current = ref.current; }, [videoRef]);
  const hold = useRef(false);
  useEffect(() => {
    hold.current = !!paused;
    const v = ref.current;
    if (at && v?.src) { if (paused) v.pause(); else void v.play().catch(() => {}); }
  }, [paused, at]);

  useEffect(() => {
    const video = ref.current!;
    const abort = new AbortController();
    const key = h264.key(id, main, !!at);
    let convert = h264.has(key) || (!!at && !main), tries = 0;
    setState("wait");
    video.defaultPlaybackRate = video.playbackRate = rate;

    const once = async () => {
      if (!mediaSource()) throw Object.assign(new Error(NO_MSE), { fatal: true });
      const cut = new AbortController();
      feedNow.current?.close();
      const feed = feedNow.current = new Feed(video, !!at);
      const stop = () => { cut.abort(); feed.close(); };
      abort.signal.addEventListener("abort", stop);
      try {
        const q = new URLSearchParams({
          ...(main ? { sifat: "asosiy" } : {}), ...(convert ? { h264: "1" } : {}), ...(sound && !at ? { ovoz: "1" } : {}),
          ...(at ? { vaqt: String(at) } : {}), ...(at && rate !== 1 ? { tezlik: String(rate) } : {}),
        });
        const res = await fetch(`/api/kamera/${id}/oqim?${q}`, { cache: "no-store", signal: cut.signal });
        if (!res.ok || !res.body) {
          const d = await res.json().catch(() => null) as { error?: string } | null;
          throw Object.assign(new Error(d?.error ?? "Video ochilmadi"), { fatal: !!at || res.status === 403 || res.status === 404 });
        }
        const codec = res.headers.get("x-codec");
        if (!canPlay(codec)) {
          if (convert) throw Object.assign(new Error("Brauzeringiz bu videoni ocholmaydi"), { fatal: true });
          h264.add(key); convert = true;
          return;
        }
        if (sound && !at && !codec?.includes("mp4a")) on.current.onSilent?.();
        await feed.open(codec);
        const reader = res.body.getReader();
        for (;;) {
          if (at) await feed.room();
          const { done, value } = await reader.read();
          if (done) break;
          gotAt.current = Date.now();
          await feed.append(value, hold.current);
          if (!at) tries = 0;
        }
        if (at && feed.base !== null) {
          await feed.finish();
          if (!abort.signal.aborted) on.current.onEnd?.(at + (video.currentTime - feed.base) * 1000);
          return "tugadi";
        }
        throw Object.assign(new Error(at ? "Bu vaqtda yozuv topilmadi" : "Kamera aloqasi uzildi"), { fatal: !!at });
      } catch (e) {
        if (!abort.signal.aborted && video.error && !convert) { h264.add(key); convert = true; return; } // brauzer «ochaman» degan, lekin ocholmagan
        throw e;
      } finally {
        abort.signal.removeEventListener("abort", stop);
        // Ko'rib tugatilgan yozuvning oxirgi kadri ekranda qoladi (oyna yopilganda yoki yangi ulanishda tozalanadi)
        if (at && feed.base !== null) cut.abort(); else stop();
      }
    };

    void (async () => {
      while (!abort.signal.aborted) {
        try { if (await once() === "tugadi") return; } catch (e) {
          if (abort.signal.aborted) return;
          const err = e as Error & { fatal?: boolean };
          if (err.fatal || ++tries >= 4) { setError(err.message); setState("error"); on.current.onFail?.(); return; }
          setState("wait");
          await new Promise((ok) => setTimeout(ok, 1500 * tries));
        }
      }
    })();
    return () => { abort.abort(); feedNow.current?.close(); };
  }, [id, main, at, attempt, sound, rate]);

  // «Jonli» — faqat haqiqatan kadr kelib turganda: ulanish ochiq, lekin oqim to'xtab qolgan bo'lishi mumkin
  useEffect(() => {
    if (at) return;
    const t = setInterval(() => setFresh(Date.now() - gotAt.current < FRESH_MS), 2_000);
    return () => clearInterval(t);
  }, [at]);

  // Tezlashtirilgan yozuv: video vaqti kutilganidan ancha sekin yursa — bufer bo'shab qolyapti, registrator ulgurmayapti
  useEffect(() => {
    const v = ref.current;
    if (!at || rate <= 1 || paused || state !== "play" || !v) return;
    let media = v.currentTime, wall = performance.now();
    const t = setInterval(() => {
      const sec = (performance.now() - wall) / 1000, idle = document.hidden || v.ended;
      if (!idle && sec < PACE_SEC) return;
      const slow = !idle && v.currentTime - media < sec * rate * 0.7;
      media = v.currentTime; wall = performance.now();
      if (slow) on.current.onSlow?.();
    }, 1_000);
    return () => clearInterval(t);
  }, [at, rate, paused, state]);

  return (
    <div className={cn("absolute inset-0", !over && "bg-black", over && state !== "play" && "pointer-events-none")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- jonli surat, optimizatsiya kerak emas */}
      {poster && !over && state !== "play" && <img src={poster} alt="" className="absolute inset-0 size-full object-contain" />}
      <video ref={ref} muted={!sound} playsInline autoPlay
        onTimeUpdate={at && onTime ? (e) => { const v = e.currentTarget, base = feedNow.current?.base; if (v.readyState >= 2 && base != null) onTime(at + (v.currentTime - base) * 1000); } : undefined}
        onPlaying={() => { setState("play"); setFresh(true); onReady?.(); }}
        className={cn("absolute inset-0 size-full object-contain", state !== "play" && "opacity-0", over && state === "play" && "bg-black")} />
      {!at && !over && state === "play" && <LiveBadge state={fresh ? "live" : "retry"} className="absolute left-3 top-3" />}
      {state === "wait" && (
        <p role="status" className="absolute bottom-3 left-3 flex items-center gap-2 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />{over ? "Sifat almashmoqda…" : at ? "Yozuv ochilmoqda…" : "Kameraga ulanmoqda…"}
        </p>
      )}
      {state === "error" && !over && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center text-sm text-neutral-200">
          <p>{error}</p>
          <Button type="button" size="sm" onClick={() => { setState("wait"); setAttempt((n) => n + 1); }}>Qayta urinish</Button>
        </div>
      )}
    </div>
  );
}
