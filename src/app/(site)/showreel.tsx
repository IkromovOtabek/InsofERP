"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Volume2, VolumeX } from "lucide-react";

export type Clip = { src: string; poster: string; title: string; text: string; meta: string };

/**
 * Zavod lentasi. Sahifa ochilishi og'ir bo'lmasin uchun video bosilmaguncha
 * (yoki sichqoncha ustiga kelmaguncha) yuklanmaydi — ekranda faqat surat turadi.
 * Izohlar kadr ustiga emas, ostiga chiqarilgan: surat to'sib qo'yilmaydi va
 * matn nakladnoy yozuvidek o'qiladi.
 */
export function Showreel({ clips }: { clips: Clip[] }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {clips.map((c, i) => <ClipCard key={c.src} clip={c} index={i + 1} />)}
    </div>
  );
}

/** «Biz haqimizda» bo'limidagi bitta katta video: bosilmaguncha faqat surat va «Videoni ko'rish» tugmasi. */
export function FeatureVideo({ src, poster, label = "Videoni ko'rish" }: { src: string; poster: string; label?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const start = () => {
    const v = ref.current;
    if (!v) return;
    setStarted(true);
    v.play().catch(() => setStarted(false));
  };
  return (
    <div className="relative overflow-hidden rounded-2xl bg-insof-900 shadow-[0_24px_48px_-24px_rgba(27,42,76,0.45)]">
      <video ref={ref} src={src} poster={poster} preload="none" playsInline controls={started} className="aspect-video w-full object-cover" />
      {!started && (
        <button type="button" onClick={start} className="group absolute inset-0 flex items-center justify-center bg-insof-900/25 transition-colors hover:bg-insof-900/10" aria-label={label}>
          <span className="inline-flex items-center gap-3 rounded-full bg-insof-900/70 py-2 pr-5 pl-2 text-[15px] font-semibold text-white backdrop-blur-sm transition-transform group-hover:scale-105">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white text-insof-900"><Play size={18} fill="currentColor" /></span>
            {label}
          </span>
        </button>
      )}
    </div>
  );
}

function ClipCard({ clip, index }: { clip: Clip; index: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);

  const play = () => {
    const v = ref.current;
    if (!v) return;
    v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const pause = () => {
    const v = ref.current;
    if (!v) return;
    v.pause();
    setPlaying(false);
  };

  // Ish stolida sichqoncha ustiga kelganda ovozsiz o'ynaydi — lenta jonli ko'rinadi.
  // Harakatni kamaytirish yoqilgan bo'lsa tegmaymiz.
  const hoverPlay = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!playing && ref.current?.muted !== false) play();
  };
  const hoverStop = () => {
    if (playing && ref.current?.muted) pause();
  };

  return (
    <figure className="group overflow-hidden rounded-3xl bg-white/5 ring-1 ring-white/10 transition-shadow duration-300 hover:shadow-[0_32px_64px_-32px_rgba(0,0,0,0.6)]" onMouseEnter={hoverPlay} onMouseLeave={hoverStop}>
      <div className="relative overflow-hidden">
        <video
          ref={ref}
          src={clip.src}
          poster={clip.poster}
          preload="none"
          muted={muted}
          loop
          playsInline
          onClick={() => (playing ? pause() : play())}
          className="aspect-9/16 w-full cursor-pointer object-cover brightness-[0.92] transition duration-700 group-hover:brightness-100"
        />

        {!playing && (
          <button
            type="button"
            onClick={play}
            className="absolute inset-0 flex items-end bg-insof-900/25 p-5 transition-colors hover:bg-insof-900/10"
            aria-label={`${clip.title} — videoni ko'rish`}
          >
            <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-signal text-white ring-8 ring-white/10 transition-transform duration-300 group-hover:scale-105">
              <Play size={18} fill="currentColor" />
            </span>
          </button>
        )}

        {playing && (
          <button
            type="button"
            onClick={() => { const v = ref.current; if (!v) return; v.muted = !v.muted; setMuted(v.muted); }}
            className="absolute right-4 bottom-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-insof-900/70 text-white backdrop-blur-xs transition-colors hover:bg-signal hover:text-white"
            aria-label={muted ? "Ovozni yoqish" : "Ovozni o'chirish"}
          >
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
        )}
      </div>

      <figcaption className="flex gap-4 px-5 py-5">
        <span className="pt-1 font-mono text-[11px] text-signal tabular-nums">{String(index).padStart(2, "0")}</span>
        <div>
          <div className="font-display text-[15px] font-semibold text-white">{clip.title}</div>
          <div className="mt-1 text-sm leading-relaxed text-white/50">{clip.text}</div>
          <div className="mt-3 font-mono text-[10px] tracking-[0.14em] text-white/30 uppercase">{clip.meta}</div>
        </div>
      </figcaption>
    </figure>
  );
}

/**
 * «Zavod jonli» kartasidagi video: ovozsiz, takrorlanadi va faqat ekranda ko'rinib turganda o'ynaydi
 * (sahifa ochilganda uchta video birdan yuklanmasin — mobil internet tejaladi). Harakat kamaytirilgan
 * bo'lsa umuman o'ynamaydi, faqat surat turadi.
 */
export function AutoClip({ src, poster, className }: { src: string; poster: string; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) v.play().catch(() => {});
      else v.pause();
    }, { threshold: 0.25 });
    io.observe(v);
    return () => io.disconnect();
  }, []);
  return <video ref={ref} src={src} poster={poster} muted loop playsInline preload="none" aria-hidden className={className} />;
}
