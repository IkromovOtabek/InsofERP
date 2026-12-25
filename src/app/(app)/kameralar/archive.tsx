"use client";

import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { date } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LivePlayer } from "./player";

const MIN = 60_000;
/** Surgich markazdan ikki tomonga shuncha */
const SPAN = 30 * MIN;
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** Registrator oxirgi soniyalarni hali yozib ulgurmagan bo'ladi */
const newest = () => Date.now() - 15_000;

/** Registratordagi yozuv: vaqtni tanlash, surish, pauza. Bir nechta kamera bo'lsa — o'sha paytning o'zida almashadi. */
export function ArchivePlayer({ cams, at }: { cams: { id: string; name: string }[]; at: number }) {
  const [cam, setCam] = useState(cams[0]!.id);
  const [center, setCenter] = useState(at);
  /** Ekrandagi payt; `from` — oqim so'ralgan payt (surish tugagach yangilanadi) */
  const [now, setNow] = useState(at);
  const [from, setFrom] = useState(() => Math.min(at, newest()));
  const [target, setTarget] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  /** Oqim oxiriga yetdi (registratorda shu joydan keyin yozuv yo'q yoki hozirgi vaqtga yetildi) */
  const [over, setOver] = useState(false);
  const [take, setTake] = useState(0);
  const open = (ms: number) => { setFrom(Math.min(Math.round(ms), newest())); setTake((n) => n + 1); setPaused(false); setOver(false); };
  const [main, setMain] = useState(false);

  // Ketma-ket bosish va surishda registratordan faqat oxirgi vaqt so'raladi
  useEffect(() => {
    if (target === null) return;
    const t = setTimeout(() => { open(target); setTarget(null); }, 450);
    return () => clearTimeout(t);
  }, [target]);

  const go = (ms: number) => {
    const v = Math.min(ms, newest());
    setNow(v); setTarget(v);
    if (Math.abs(v - center) > SPAN) setCenter(v);
  };
  /** Kamera yoki sifat almashsa — ko'rilayotgan joydan davom etadi */
  const keep = () => open(now);
  const pill = (on: boolean) => cn("h-8 rounded-lg px-3 text-sm font-medium", on ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900");

  return (
    <div>
      <div className="relative aspect-video max-h-[70vh] w-full bg-black">
        <LivePlayer key={`${cam}-${take}-${main}`} id={cam} main={main} at={from} paused={paused}
          onTime={(ms) => { if (target === null) setNow(ms); }}
          onEnd={(ms) => { if (ms - from > 5_000 && ms < newest() - 5_000) open(ms); else { setPaused(true); setOver(true); } }} />
        <span className="absolute right-3 top-3 rounded-lg bg-black/70 px-2.5 py-1 text-sm font-medium tabular text-white">{date(new Date(now))} {clock(now)}</span>
      </div>
      <div className="space-y-3 px-4 py-3">
        <div className="flex items-center gap-3 text-xs tabular text-slate-500">
          <span>{clock(center - SPAN).slice(0, 5)}</span>
          <input type="range" aria-label="Vaqtni surish" aria-valuetext={clock(now)} min={center - SPAN} max={center + SPAN} step={5_000} value={now} onChange={(e) => go(Number(e.target.value))} className="w-full accent-slate-900" />
          <span>{clock(center + SPAN).slice(0, 5)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => (over ? keep() : setPaused((p) => !p))}>{paused ? <><Play className="size-4" />Davom</> : <><Pause className="size-4" />Pauza</>}</Button>
          {([[-5 * MIN, "−5 daq"], [-MIN, "−1 daq"], [-10_000, "−10 s"], [10_000, "+10 s"], [MIN, "+1 daq"], [5 * MIN, "+5 daq"]] as const).map(([d, label]) => (
            <Button key={label} type="button" size="sm" variant="secondary" onClick={() => go(now + d)}>{label}</Button>
          ))}
          <Input key={center} type="datetime-local" aria-label="Sana va vaqt" defaultValue={local(center)} max={local(newest())} className="w-52"
            onChange={(e) => { const v = new Date(e.target.value).getTime(); if (v > Date.now() - 366 * 1440 * MIN && v < Date.now()) go(v); }} />
          <div className="flex rounded-xl border border-slate-200 p-0.5" role="group" aria-label="Video sifati">
            {([[false, "Tez"], [true, "Tiniq"]] as const).map(([v, label]) => <button key={label} type="button" aria-pressed={main === v} onClick={() => { keep(); setMain(v); }} className={pill(main === v)}>{label}</button>)}
          </div>
          {cams.length > 1 && (
            <div className="flex flex-wrap rounded-xl border border-slate-200 p-0.5" role="group" aria-label="Kamera">
              {cams.map((c) => <button key={c.id} type="button" aria-pressed={cam === c.id} onClick={() => { keep(); setCam(c.id); }} className={pill(cam === c.id)}>{c.name}</button>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
