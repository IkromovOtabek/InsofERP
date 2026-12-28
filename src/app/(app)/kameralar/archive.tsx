"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Download, Pause, Play, SkipForward, VideoOff } from "lucide-react";
import { Input, Select } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import { darkBtn } from "./badge";
import { LivePlayer } from "./player";
import { fileName, saveBlob, snapshot } from "./save";
import { Timeline, type Segment } from "./timeline";
import type { CamInfo } from "./types";
import { clock, DAY, day, dayStart, hhmm, isoDay, parseDay, span } from "./tz";

const MIN = 60_000;
const RATES = [0.5, 1, 2, 4];
const STEPS = [[-5 * MIN, "−5 daq"], [-MIN, "−1 daq"], [-10_000, "−10 s"], [10_000, "+10 s"], [MIN, "+1 daq"], [5 * MIN, "+5 daq"]] as const;
const MAX_CLIP = 10 * MIN;
/** Pauza bundan uzoq bo'lsa oqim shu joydan qayta so'raladi: server kutib turmaydi, orada kadrlar tashlangan bo'ladi */
const LONG_PAUSE = 45_000;
/** Bugungi kun chizig'i shuncha vaqtda yangilanadi — yozuv davom etyapti */
const REFRESH_MS = 2 * MIN;
/** Registrator oxirgi soniyalarni hali yozib ulgurmagan bo'ladi */
const newest = () => Date.now() - 15_000;

/** Kunlik yozuvlar ro'yxati. `error` bo'lsa chiziq bo'sh turadi, lekin vaqtni tanlab ko'rish mumkin. */
function useSegments(cam: string, start: number, off: boolean) {
  const key = `${cam}:${start}`;
  const [got, setGot] = useState<{ key: string; list: Segment[] | null; error?: string } | null>(null);
  useEffect(() => {
    if (off) return;
    const cut = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const to = Math.min(start + DAY, Date.now());
      if (!document.hidden) try {
        const r = await fetch(`/api/kamera/${cam}/yozuvlar?dan=${start}&gacha=${to}`, { cache: "no-store", signal: cut.signal });
        const d = await r.json().catch(() => null) as { segments?: Segment[]; error?: string } | null;
        if (cut.signal.aborted) return;
        // 403 — reys videosini ko'radigan, lekin «Arxiv» oynasi berilmagan xodim: chiziqsiz ham ishlaydi
        setGot({ key, list: d?.segments ?? null, error: d?.segments || r.status === 403 ? undefined : d?.error ?? "Yozuvlar ro'yxati kelmadi" });
      } catch { if (!cut.signal.aborted) setGot({ key, list: null, error: "Yozuvlar ro'yxati kelmadi" }); }
      if (!cut.signal.aborted && to < start + DAY) timer = setTimeout(load, REFRESH_MS);
    };
    // Kunlar tez almashtirilsa registratordan faqat oxirgisi so'raladi
    timer = setTimeout(load, 300);
    return () => { cut.abort(); clearTimeout(timer); };
  }, [key, cam, start, off]);
  return got?.key === key ? got : null;
}

/** Vaqt maydoni: yozib bo'lingach (Enter yoki maydondan chiqqach) qo'llanadi */
function ClockInput({ label, value, onCommit }: { label: string; value: number; onCommit: (ms: number) => void }) {
  const commit = (v: string) => {
    const [h, m, s = 0] = v.split(":").map(Number);
    const ms = dayStart(value) + ((h! * 60 + m!) * 60 + s) * 1000;
    if (v && Number.isFinite(ms) && clock(ms) !== clock(value)) onCommit(ms);
  };
  return <Input key={clock(value)} type="time" step={1} aria-label={label} defaultValue={clock(value)} className="w-32" onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(e.currentTarget.value); } }} />;
}

/** Registratordagi yozuv: kunlik chiziq, surish, pauza, tezlik, surat, yuklab olish. Bir nechta kamera bo'lsa — o'sha paytning o'zida almashadi. */
export function ArchivePlayer({ cams, at, canDownload = false, zoom = 2 }: {
  cams: { id: string; name: string; info?: CamInfo }[]; at: number; canDownload?: boolean;
  /** Chiziqning boshlang'ich kengligi: 0 — 24 soat, 1 — 6 soat, 2 — 1 soat */
  zoom?: 0 | 1 | 2;
}) {
  const [camId, setCam] = useState(cams[0]!.id);
  const cam = cams.find((c) => c.id === camId) ?? cams[0]!;
  /** Ekrandagi payt; `from` — oqim so'ralgan payt (surish tugagach yangilanadi) */
  const [now, setNow] = useState(at);
  const [from, setFrom] = useState(at);
  const [target, setTarget] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  /** Oqim oxiriga yetdi (registratorda shu joydan keyin yozuv yo'q yoki hozirgi vaqtga yetildi) */
  const [over, setOver] = useState(false);
  const [take, setTake] = useState(0);
  const [main, setMain] = useState(false);
  const [rate, setRate] = useState(1);
  const [note, setNote] = useState("");
  const [clip, setClip] = useState<Segment | null>(null);
  const video = useRef<HTMLVideoElement>(null), pausedAt = useRef(0);
  const none = cam.info?.archive === false;
  const segs = useSegments(cam.id, dayStart(now), none);
  const list = segs?.list ?? null;

  const open = (ms: number) => { const v = Math.min(Math.round(ms), newest()); setFrom(v); setNow(v); setTake((n) => n + 1); setPaused(false); setOver(false); };
  // Ketma-ket bosish va surishda registratordan faqat oxirgi vaqt so'raladi
  useEffect(() => {
    if (target === null) return;
    const t = setTimeout(() => { open(target); setTarget(null); }, 450);
    return () => clearTimeout(t);
  }, [target]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(""), 6_000); return () => clearTimeout(t); }, [note]);

  const go = (ms: number) => { const v = Math.min(ms, newest()); setNow(v); setTarget(v); };
  /** Kamera, sifat yoki tezlik almashsa — ko'rilayotgan joydan davom etadi */
  const keep = () => open(now);
  const inside = (ms: number) => !!list?.some((s) => s.from <= ms && ms < s.to);
  const next = (ms: number) => list?.find((s) => s.from > ms);
  const gap = list && !inside(now) ? next(now) : undefined;

  const toggle = () => {
    if (over) return keep();
    if (!paused) { pausedAt.current = Date.now(); return setPaused(true); }
    if (Date.now() - pausedAt.current > LONG_PAUSE) keep(); else setPaused(false);
  };
  const ended = (ms: number) => {
    const n = !inside(ms + 3_000) && next(ms);
    if (n) open(n.from);
    else if (ms - from > 5_000 && ms < newest() - 5_000) open(ms);
    else { setPaused(true); setOver(true); }
  };

  return (
    <div className="bg-neutral-950 text-neutral-100" data-nav="off">
      <div className="relative aspect-video max-h-[70vh] w-full bg-black">
        {none ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-neutral-300">
            <VideoOff className="size-8 text-neutral-500" />Bu kamerada yozuv saqlanmaydi (registrator yoki SD karta yo&apos;q)
          </div>
        ) : <>
          <LivePlayer key={`${cam.id}-${take}-${main}`} id={cam.id} main={main} at={from} paused={paused} rate={rate} videoRef={video}
            onTime={(ms) => { if (target === null) setNow(ms); }} onEnd={ended}
            onSlow={() => { setRate(1); setNote("Registrator tez uzatmayapti — oddiy tezlikka qaytildi"); keep(); }} />
          <span className="absolute right-3 top-3 rounded-lg bg-black/70 px-2.5 py-1 text-sm font-medium tabular text-white">{day(now)} {clock(now)}</span>
          {note && <p role="status" className="absolute bottom-3 right-3 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white">{note}</p>}
        </>}
      </div>
      <div className="space-y-3 p-3">
        {!none && <>
          <Timeline now={now} max={newest()} segments={list} range={clip} zoom={zoom} onSeek={go} />
          <div role="status" className="flex min-h-5 flex-wrap items-center gap-2 text-xs text-neutral-400">
            {!segs ? "Yozuvlar ro'yxati olinmoqda…" : segs.error ? `${segs.error}. Vaqtni tanlab ko'rishingiz mumkin.` : list?.length === 0 ? "Bu kunda yozuv yo'q" : list && !inside(now) ? "Bu vaqtda yozuv yo'q" : ""}
            {gap && <button type="button" className={darkBtn} onClick={() => go(gap.from)}><SkipForward className="size-4" />Keyingi yozuv {hhmm(gap.from)}</button>}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className={cn(darkBtn, "bg-white/10")} onClick={toggle}>{paused ? <><Play className="size-4" />Davom</> : <><Pause className="size-4" />Pauza</>}</button>
            {STEPS.map(([d, label]) => <button key={label} type="button" className={cn(darkBtn, "tabular")} onClick={() => go(now + d)}>{label}</button>)}
            <div className="flex" role="group" aria-label="Tezlik">
              {RATES.map((r) => <button key={r} type="button" aria-pressed={rate === r} className={cn(darkBtn, "tabular")} onClick={() => { if (r !== rate) { setRate(r); keep(); } }}>{fmtNum(r, 1)}×</button>)}
            </div>
            <div className="flex" role="group" aria-label="Video sifati">
              {([[false, "Tez"], [true, "Tiniq"]] as const).map(([v, label]) => <button key={label} type="button" aria-pressed={main === v} className={darkBtn} onClick={() => { if (v !== main) { setMain(v); keep(); } }}>{label}</button>)}
            </div>
            <button type="button" className={darkBtn} onClick={async () => { if (!(await snapshot(video.current, cam.name, now))) setNote("Hali tasvir kelmadi"); }}><Camera className="size-4" />Surat</button>
            {canDownload && <button type="button" className={darkBtn} aria-pressed={!!clip} onClick={() => setClip((c) => (c ? null : { from: now, to: Math.min(now + MIN, newest()) }))}><Download className="size-4" />Yuklab olish</button>}
          </div>
        </>}
        <div className="flex flex-wrap items-center gap-2">
          {cams.length > 1 && (
            <Select aria-label="Kamera" value={cam.id} className="w-56" onChange={(e) => { setCam(e.target.value); setClip(null); keep(); }}>
              {cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          )}
          {!none && <>
            <Input type="date" aria-label="Sana" value={isoDay(now)} className="w-40"
              onChange={(e) => { const d = parseDay(e.target.value); if (d !== null && d > Date.now() - 366 * DAY && d < Date.now()) go(d + (now - dayStart(now))); }} />
            <ClockInput label="Vaqt" value={from} onCommit={go} />
          </>}
        </div>
        {clip && !none && <ClipPanel key={cam.id} cam={cam} clip={clip} now={now} onChange={setClip} />}
      </div>
    </div>
  );
}

/** Yozuv bo'lagini fayl qilib olish (≤ 10 daqiqa) */
function ClipPanel({ cam, clip, now, onChange }: { cam: { id: string; name: string }; clip: Segment; now: number; onChange: (c: Segment) => void }) {
  const [got, setGot] = useState<number | null>(null);
  const [error, setError] = useState("");
  const cut = useRef<AbortController | null>(null);
  useEffect(() => () => cut.current?.abort(), []);
  const len = clip.to - clip.from;
  const bad = len <= 0 ? "Tugash vaqti boshlanishidan keyin bo'lsin" : len > MAX_CLIP ? "Bir martada 10 daqiqagacha yuklab olinadi" : "";

  const load = async () => {
    const stop = cut.current = new AbortController();
    setError(""); setGot(0);
    try {
      const r = await fetch(`/api/kamera/${cam.id}/yuklab?dan=${Math.round(clip.from)}&gacha=${Math.round(clip.to)}`, { cache: "no-store", signal: stop.signal });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => null) as { error?: string } | null)?.error ?? "Yuklab olinmadi");
      let size = 0, shown = 0;
      const count = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({ transform(c, ctl) { size += c.length; if (Date.now() - shown > 500) { shown = Date.now(); setGot(size); } ctl.enqueue(c); } });
      const blob = await new Response(r.body.pipeThrough(count), { headers: { "Content-Type": "video/mp4" } }).blob();
      if (!blob.size) throw new Error("Bu vaqtda yozuv topilmadi");
      saveBlob(blob, fileName(cam.name, clip.from, "mp4"));
    } catch (e) { if (!stop.signal.aborted) setError(e instanceof TypeError ? "Aloqa uzildi — qayta urinib ko'ring" : (e as Error).message); }
    if (cut.current === stop) setGot(null);
  };
  return (
    <div className="space-y-2 rounded-lg bg-white/5 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
        <ClockInput label="Boshlanishi" value={clip.from} onCommit={(from) => onChange({ ...clip, from })} />—
        <ClockInput label="Tugashi" value={clip.to} onCommit={(to) => onChange({ ...clip, to })} />
        <button type="button" className={darkBtn} onClick={() => onChange({ ...clip, from: now })}>Boshi — shu joy</button>
        <button type="button" className={darkBtn} onClick={() => onChange({ ...clip, to: now })}>Oxiri — shu joy</button>
        {[1, 5, 10].map((m) => <button key={m} type="button" className={darkBtn} onClick={() => onChange({ from: clip.from, to: Math.min(clip.from + m * MIN, newest()) })}>{m} daq</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {got === null
          ? <button type="button" className={cn(darkBtn, "bg-white/10")} disabled={!!bad} onClick={load}><Download className="size-4" />Faylni olish{!bad && ` · ${span(len)}`}</button>
          : <><span role="status" className="tabular text-neutral-300">Yuklanmoqda… {fmtNum(got / 1_048_576, 1)} MB</span><button type="button" className={darkBtn} onClick={() => { cut.current?.abort(); setGot(null); }}>Bekor qilish</button></>}
        {(bad || error) && <span role="alert" className="text-red-300">{bad || error}</span>}
      </div>
    </div>
  );
}
