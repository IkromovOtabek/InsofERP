"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { clock, DAY, dayStart, hhmm } from "./tz";

export type Segment = { from: number; to: number };
const H = 3_600_000, MIN = 60_000;
const ZOOMS = [{ span: 24 * H, label: "24 soat", tick: 2 * H }, { span: 6 * H, label: "6 soat", tick: H / 2 }, { span: H, label: "1 soat", tick: 5 * MIN }];
const KEYS: Record<string, number> = { ArrowLeft: -10_000, ArrowRight: 10_000, ArrowDown: -MIN, ArrowUp: MIN, PageDown: -10 * MIN, PageUp: 10 * MIN };

/** Kunlik yozuvlar chizig'i (Toshkent kuni): bosish yoki surish — shu paytga o'tish. `segments` null — hali noma'lum. */
export function Timeline({ now, max, segments, range, zoom: first = 0, onSeek }: {
  now: number; max: number; segments: Segment[] | null;
  /** Yuklab olish uchun belgilangan oraliq */
  range?: Segment | null;
  zoom?: 0 | 1 | 2;
  onSeek: (ms: number) => void;
}) {
  const [zoom, setZoom] = useState<number>(first);
  /** Qo'lda surilgan oyna boshi (shu kun uchun); null — ko'rilayotgan paytga ergashadi */
  const [pan, setPan] = useState<{ start: number; day: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null), drag = useRef(false);

  const day = dayStart(now), { span, tick } = ZOOMS[zoom]!;
  const clamp = (v: number) => Math.min(Math.max(v, day), day + DAY - span);
  // Oyna har soniyada emas, payt keyingi yarimga o'tganda siljiydi
  const start = pan?.day === day ? clamp(pan.start) : clamp(day + Math.floor((now - day - span / 4) / (span / 2)) * (span / 2));
  const end = start + span, pct = (ms: number) => ((ms - start) / span) * 100;

  const seek = (x: number) => {
    const r = bar.current!.getBoundingClientRect();
    // Kun oxiridan bir soniya oldin: aks holda payt ertangi kunga o'tib, chiziq almashib ketardi
    onSeek(Math.min(start + Math.min(Math.max((x - r.left) / r.width, 0), 1) * span, max, day + DAY - 1000));
  };
  const block = (s: Segment) => ({ left: `${Math.max(0, pct(s.from))}%`, width: `${Math.min(100, pct(s.to)) - Math.max(0, pct(s.from))}%` });
  const inView = (s: Segment) => s.to > start && s.from < end;
  const btn = "inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-xs font-medium text-neutral-300 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-30 aria-pressed:bg-white/15 aria-pressed:text-white pointer-coarse:h-11 pointer-coarse:min-w-11";

  return (
    <div data-nav="off">
      <div ref={bar} role="slider" tabIndex={0} aria-label="Yozuv vaqti" aria-valuemin={0} aria-valuemax={DAY / 1000} aria-valuenow={Math.round((now - day) / 1000)} aria-valuetext={clock(now)}
        onPointerDown={(e) => { if (e.button) return; drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); setPan({ start, day }); seek(e.clientX); }}
        onPointerMove={(e) => { if (drag.current) seek(e.clientX); }}
        onPointerUp={() => { drag.current = false; setPan(null); }} onPointerCancel={() => { drag.current = false; setPan(null); }}
        onKeyDown={(e) => { const d = KEYS[e.key]; if (d) { e.preventDefault(); setPan(null); onSeek(Math.min(now + d, max)); } }}
        className="relative h-14 cursor-pointer touch-none select-none overflow-hidden rounded-lg bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
        {segments?.filter(inView).map((s) => <span key={s.from} aria-hidden className="absolute top-0 h-8 min-w-px bg-emerald-600/70" style={block(s)} />)}
        {max < end && <span aria-hidden className="absolute inset-y-0 right-0 bg-black/50" style={{ left: `${Math.max(0, pct(max))}%` }} />}
        {range && range.to > range.from && inView(range) && <span aria-hidden className="absolute top-0 h-8 border-x-2 border-sky-300 bg-sky-400/40" style={block(range)} />}
        {Array.from({ length: Math.round(span / tick) }, (_, i) => start + i * tick).map((t, i) => (
          <span key={t} aria-hidden className={cn("absolute bottom-0 border-l border-white/20 pl-1 text-[11px] leading-5 tabular text-neutral-300", i % 2 && "max-sm:text-transparent")} style={{ left: `${pct(t)}%` }}>{hhmm(t)}</span>
        ))}
        {now >= start && now <= end && <span aria-hidden className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-brand-500" style={{ left: `${pct(now)}%` }} />}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <div className="flex" role="group" aria-label="Chiziq kengligi">
          {ZOOMS.map((z, i) => <button key={z.label} type="button" className={btn} aria-pressed={zoom === i} onClick={() => { setZoom(i); setPan(null); }}>{z.label}</button>)}
        </div>
        {span < DAY && <>
          <button type="button" className={btn} aria-label="Chiziqni oldinga surish" disabled={start <= day} onClick={() => setPan({ start: start - span / 2, day })}><ChevronLeft className="size-4" /></button>
          <button type="button" className={btn} aria-label="Chiziqni keyinga surish" disabled={end >= day + DAY} onClick={() => setPan({ start: start + span / 2, day })}><ChevronRight className="size-4" /></button>
          {pan && <button type="button" className={btn} onClick={() => setPan(null)}>Ko&apos;rilayotgan joy</button>}
        </>}
        {segments && <span className="ml-auto flex items-center gap-1.5 text-xs text-neutral-400"><span aria-hidden className="size-2.5 rounded-sm bg-emerald-600/70" />yozuv bor</span>}
      </div>
    </div>
  );
}
