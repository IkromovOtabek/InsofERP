"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui";

type MS = typeof MediaSource;
/** iPhone'da oddiy MediaSource yo'q — iOS 17.1+ da `ManagedMediaSource` */
const mediaSource = (): MS | undefined => (window as unknown as { ManagedMediaSource?: MS }).ManagedMediaSource ?? window.MediaSource;
const KEEP_SEC = 20;
const MAX_LAG = 4;

/** Jonli video: server oqimi (fMP4) → MediaSource. Uzilsa o'zi qayta ulanadi; H.265 ochilmasa zavod H.264 ga o'girib beradi. */
export function LivePlayer({ id, main }: { id: string; main: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"wait" | "play" | "error">("wait");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const video = ref.current!;
    const abort = new AbortController();
    let h264 = false, tries = 0, url = "";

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
          h264 = true;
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
          setState("play");
          tries = 0;
          if (end - b.start(0) > KEEP_SEC * 2) { buf.remove(0, end - KEEP_SEC); await settled(); }
        }
        throw new Error("Kamera aloqasi uzildi");
      } catch (e) {
        if (!abort.signal.aborted && video.error && !h264) { h264 = true; return; } // brauzer «ochaman» degan, lekin ocholmagan
        throw e;
      } finally { abort.signal.removeEventListener("abort", stop); cut.abort(); }
    };

    void (async () => {
      while (!abort.signal.aborted) {
        try { await once(); } catch (e) {
          if (abort.signal.aborted) return;
          const err = e as Error & { fatal?: boolean };
          if (err.fatal || ++tries >= 4) { setError(err.message); setState("error"); return; }
          setState("wait");
          await new Promise((ok) => setTimeout(ok, 1500 * tries));
        }
      }
    })();
    return () => { abort.abort(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); };
  }, [id, main, attempt]);

  return (
    <div className="relative aspect-video max-h-[80vh] w-full bg-black">
      <video ref={ref} muted playsInline autoPlay className="size-full object-contain" />
      {state === "wait" && <p role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-neutral-300"><Loader2 className="size-5 animate-spin" />Kameraga ulanmoqda…</p>}
      {state === "error" && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center text-sm text-neutral-200">
          <p>{error}</p>
          <Button type="button" size="sm" onClick={() => { setState("wait"); setAttempt((n) => n + 1); }}>Qayta ulanish</Button>
        </div>
      )}
    </div>
  );
}
