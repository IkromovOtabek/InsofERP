"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

type MS = typeof MediaSource;
/** iPhone'da oddiy MediaSource yo'q — iOS 17.1+ da `ManagedMediaSource` */
const mediaSource = (): MS | undefined => (window as unknown as { ManagedMediaSource?: MS }).ManagedMediaSource ?? window.MediaSource;
const KEEP_SEC = 20;
const MAX_LAG = 4;
/** Shu brauzer H.265 ni ocholmagan kameralar — keyingi safar darhol o'girilgan oqim so'raladi */
const needH264 = new Set<string>();

/** Jonli video: server oqimi (fMP4) → MediaSource. Uzilsa o'zi qayta ulanadi; H.265 ochilmasa zavod H.264 ga o'girib beradi. */
export function LivePlayer({ id, main, poster, over, onReady, onFail }: {
  id: string; main: boolean;
  /** Oxirgi surat — video kelguncha qora ekran o'rniga */
  poster?: string;
  /** Boshqa sifat ustida ochilmoqda: tayyor bo'lguncha pastdagi video ko'rinib turadi */
  over?: boolean;
  onReady?: () => void; onFail?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"wait" | "play" | "error">("wait");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const failed = useRef(onFail);
  useEffect(() => { failed.current = onFail; });

  useEffect(() => {
    const video = ref.current!;
    const abort = new AbortController();
    const key = `${id}:${main}`;
    let h264 = needH264.has(key), tries = 0, url = "";

    const once = async () => {
      const Source = mediaSource();
      if (!Source) throw Object.assign(new Error("Brauzeringiz jonli videoni ocholmaydi — yangilang yoki Chrome'da oching"), { fatal: true });
      const cut = new AbortController();
      const stop = () => cut.abort();
      abort.signal.addEventListener("abort", stop);
      try {
        const res = await fetch(`/api/kamera/${id}/oqim?${new URLSearchParams({ ...(main ? { sifat: "asosiy" } : {}), ...(h264 ? { h264: "1" } : {}) })}`, { cache: "no-store", signal: cut.signal });
        if (!res.ok || !res.body) {
          const d = await res.json().catch(() => null) as { error?: string } | null;
          throw Object.assign(new Error(d?.error ?? "Video ochilmadi"), { fatal: res.status === 403 || res.status === 404 });
        }
        const mime = `video/mp4; codecs="${res.headers.get("x-codec")}"`;
        if (!Source.isTypeSupported(mime)) {
          if (h264) throw Object.assign(new Error("Brauzeringiz bu videoni ocholmaydi"), { fatal: true });
          needH264.add(key); h264 = true;
          return;
        }
        const ms = new Source();
        URL.revokeObjectURL(url);
        video.disableRemotePlayback = true;
        video.src = url = URL.createObjectURL(ms);
        await new Promise((ok) => ms.addEventListener("sourceopen", ok, { once: true }));
        const buf = ms.addSourceBuffer(mime);
        const settled = () => new Promise<void>((ok, fail) => {
          if (video.error) return fail(new Error("decode"));
          if (!buf.updating) return ok();
          buf.addEventListener("updateend", () => (video.error ? fail(new Error("decode")) : ok()), { once: true });
        });
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf.appendBuffer(value);
          await settled();
          const b = buf.buffered;
          if (!b.length) continue;
          const end = b.end(b.length - 1), start = b.start(b.length - 1);
          // Jonli chetdan orqada qolsa (yoki internet tufayli bo'shliq bo'lsa) oldinga sakraydi
          if (video.currentTime < start || end - video.currentTime > MAX_LAG) video.currentTime = Math.max(start, end - 1);
          if (video.paused) void video.play().catch(() => {});
          tries = 0;
          if (end - b.start(0) > KEEP_SEC * 2) { buf.remove(0, end - KEEP_SEC); await settled(); }
        }
        throw new Error("Kamera aloqasi uzildi");
      } catch (e) {
        if (!abort.signal.aborted && video.error && !h264) { needH264.add(key); h264 = true; return; } // brauzer «ochaman» degan, lekin ocholmagan
        throw e;
      } finally { abort.signal.removeEventListener("abort", stop); cut.abort(); }
    };

    void (async () => {
      while (!abort.signal.aborted) {
        try { await once(); } catch (e) {
          if (abort.signal.aborted) return;
          const err = e as Error & { fatal?: boolean };
          if (err.fatal || ++tries >= 4) { setError(err.message); setState("error"); failed.current?.(); return; }
          setState("wait");
          await new Promise((ok) => setTimeout(ok, 1500 * tries));
        }
      }
    })();
    return () => { abort.abort(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); };
  }, [id, main, attempt]);

  return (
    <div className={cn("absolute inset-0", !over && "bg-black", over && state !== "play" && "pointer-events-none")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- jonli surat, optimizatsiya kerak emas */}
      {poster && !over && state !== "play" && <img src={poster} alt="" className="absolute inset-0 size-full object-contain" />}
      <video ref={ref} muted playsInline autoPlay onPlaying={() => { setState("play"); onReady?.(); }}
        className={cn("absolute inset-0 size-full object-contain", state !== "play" && "opacity-0", over && state === "play" && "bg-black")} />
      {state === "wait" && (
        <p role="status" className="absolute bottom-3 left-3 flex items-center gap-2 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white">
          <Loader2 className="size-4 animate-spin" />{over ? "Sifat almashmoqda…" : "Kameraga ulanmoqda…"}
        </p>
      )}
      {state === "error" && !over && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center text-sm text-neutral-200">
          <p>{error}</p>
          <Button type="button" size="sm" onClick={() => { setState("wait"); setAttempt((n) => n + 1); }}>Qayta ulanish</Button>
        </div>
      )}
    </div>
  );
}
