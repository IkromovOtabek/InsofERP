"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { money } from "@/lib/format";
import { phone, type PhoneCall } from "@/lib/pbx/phone";
import type { LiveAnalysis, LiveLine } from "@/lib/crm/live-ai";

/**
 * Jonli AI yordamchi (brauzer telefoni): suhbat paytida ikki tomon ovozi alohida ~8 soniyalik bo'laklarda matnga o'giriladi,
 * mijoz gapirgandan keyin AI tahlil qiladi — narx (katalog bo'yicha, kod hisoblaydi), mijoz savoli, nima deyish, nimani aniqlash.
 * Jim bo'lak yuborilmaydi (xarajat). Matn faqat shu brauzerda — qo'ng'iroq tugagach yo'qoladi (yakuniy tahlil — `lib/crm/call-ai.ts`).
 */

const SEG_MS = 8_000;
const SILENCE = 0.015; // RMS chegarasi: bundan past — jimlik
const ANALYZE_GAP_MS = 8_000;

type Line = LiveLine & { at: number };

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
}

/** Bir tomon (operator yoki mijoz) ovozini bo'laklab yozib, matnga o'girish */
function sideLoop(stream: MediaStream, who: LiveLine["who"], onText: (l: Line) => void, onError: (e: string) => void, skip: () => boolean): () => void {
  let stopped = false;
  let rec: MediaRecorder | null = null;
  const mimeType = pickMime();
  const A = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = A ? new A() : null;
  const an = ctx ? ctx.createAnalyser() : null;
  if (ctx && an) { an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an); void ctx.resume().catch(() => {}); }
  const buf = new Float32Array(1024);

  const segment = () => {
    if (stopped) return;
    const started = Date.now();
    let peak = an ? 0 : 1;
    const meter = an ? setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      peak = Math.max(peak, Math.sqrt(sum / buf.length));
    }, 150) : null;
    const chunks: Blob[] = [];
    try { rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); }
    catch { onError("Brauzer ovoz yozishni qo'llamaydi"); return; }
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      if (meter) clearInterval(meter);
      segment(); // keyingi bo'lak darhol
      if (peak < SILENCE || skip() || !chunks.length) return;
      const blob = new Blob(chunks, { type: rec?.mimeType || mimeType || "audio/webm" });
      const fd = new FormData();
      fd.append("audio", blob, "seg");
      fetch("/api/crm/live-ai/stt", { method: "POST", body: fd })
        .then(async (r) => {
          const j = (await r.json().catch(() => ({}))) as { text?: string; error?: string };
          if (!r.ok) { if (r.status !== 429) onError(j.error ?? "Ovoz matnga o'girilmadi"); return; }
          if (j.text?.trim()) onText({ who, text: j.text.trim(), at: started });
        })
        .catch(() => onError("Ulanish xatosi"));
    };
    rec.start();
    setTimeout(() => { if (rec?.state === "recording") rec.stop(); }, SEG_MS);
  };
  segment();
  return () => {
    stopped = true;
    if (rec?.state === "recording") rec.stop();
    void ctx?.close().catch(() => {});
  };
}

function useLiveAssist(call: PhoneCall, on: boolean) {
  const [lines, setLines] = useState<Line[]>([]);
  const [analysis, setAnalysis] = useState<LiveAnalysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = useRef({ call });
  useEffect(() => { state.current.call = call; }, [call]);
  const recording = on && call.state === "active";

  // Ikki tomonni yozish (ovoz oqimi paydo bo'lguncha kutadi)
  useEffect(() => {
    if (!recording) return;
    let stops: (() => void)[] = [];
    let tries = 0;
    const add = (l: Line) => setLines((prev) => [...prev, l].sort((a, b) => a.at - b.at).slice(-80));
    const err = (e: string) => setError(e);
    const boot = setInterval(() => {
      const s = phone.streams(call.id);
      if ((s.cl && s.op) || ++tries > 20) {
        clearInterval(boot);
        if (s.op) stops.push(sideLoop(s.op, "op", add, err, () => state.current.call.muted || state.current.call.held));
        if (s.cl) stops.push(sideLoop(s.cl, "cl", add, err, () => state.current.call.held));
        if (!s.op && !s.cl) setError("Ovoz oqimi topilmadi");
      }
    }, 500);
    return () => { clearInterval(boot); stops.forEach((f) => f()); stops = []; };
  }, [recording, call.id]);

  const linesRef = useRef<Line[]>([]);
  useEffect(() => { linesRef.current = lines; }, [lines]);

  // Tahlil: mijozning yangi gapidan keyin, ko'pi bilan har 8 soniyada bir marta
  const lastRun = useRef(0);
  const inFlight = useRef(false);
  const lastCl = lines.filter((l) => l.who === "cl").length;
  useEffect(() => {
    if (!on || !lastCl || inFlight.current) return;
    const wait = Math.max(1_500, lastRun.current + ANALYZE_GAP_MS - Date.now());
    const t = setTimeout(() => {
      inFlight.current = true;
      lastRun.current = Date.now();
      setBusy(true);
      fetch("/api/crm/live-ai/analyze", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: state.current.call.number, lines: linesRef.current.map(({ who, text }) => ({ who, text })) }),
      })
        .then(async (r) => {
          const j = (await r.json().catch(() => ({}))) as { analysis?: LiveAnalysis; error?: string };
          if (j.analysis) { setAnalysis(j.analysis); setError(null); } else if (r.status !== 429) setError(j.error ?? "Tahlil bo'lmadi");
        })
        .catch(() => setError("Ulanish xatosi"))
        .finally(() => { inFlight.current = false; setBusy(false); });
    }, wait);
    return () => clearTimeout(t);
  }, [lastCl, on]);
  return { lines, analysis, busy, error, recording };
}

const ddmm = (iso: string) => iso.split("-").reverse().join(".");

/** Gaplashuv oynasi ostidagi panel. `subtitles` o'chiq — suhbat matni ko'rsatilmaydi (tahlil uchun baribir yoziladi) */
export function LiveAssist({ call, subtitles = true }: { call: PhoneCall; subtitles?: boolean }) {
  const [open, setOpen] = useState(true);
  const { lines, analysis: a, busy, error, recording } = useLiveAssist(call, true);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => { feed.current?.scrollTo({ top: feed.current.scrollHeight }); }, [lines.length]);
  if (call.state !== "active" && !lines.length) return null;

  return (
    <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50/40">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] font-medium text-violet-800">
        <Sparkles size={14} className={cn(busy && "animate-pulse")} />
        <span className="flex-1">AI yordamchi{a?.topic ? ` · ${a.topic}` : recording ? " · tinglanmoqda…" : ""}</span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <div className="grid max-h-[45vh] gap-2 overflow-y-auto border-t border-violet-100 px-2.5 py-2 text-[13px]">
          {a && a.rows.length > 0 && (
            <div className="rounded-md bg-white p-2 ring-1 ring-slate-200">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Narx{a.priceAsked ? " — mijoz so'radi" : ""}</div>
              <ul className="grid gap-1">
                {a.rows.map((r, i) => (
                  <li key={i} className="grid gap-0.5">
                    <div className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate text-slate-900">{r.name}{r.qty ? <span className="tabular text-slate-500"> · {r.qty} {r.unit ?? ""}</span> : null}</span>
                      <span className="tabular font-semibold text-slate-900">
                        {r.total != null ? money(r.total) : r.price != null ? `${money(r.price)} / ${r.unit ?? "birlik"}` : "katalogda yo'q"}
                      </span>
                    </div>
                    {r.lastPrice != null && r.lastDate && (
                      <div className="text-[11px] text-slate-500">Oxirgi zayavkada ({ddmm(r.lastDate)}): {money(r.lastPrice)} / {r.unit ?? "birlik"}</div>
                    )}
                  </li>
                ))}
              </ul>
              {a.sum != null && (
                <div className="mt-1.5 grid gap-0.5 border-t border-slate-100 pt-1.5 text-[12px]">
                  <div className={cn("flex justify-between", a.payment === "TRANSFER" && "text-slate-500")}><span>Naqd</span><span className="tabular font-semibold">{money(a.sum)}</span></div>
                  <div className={cn("flex justify-between", a.payment === "CASH" && "text-slate-500")}><span>Perechisleniye (QQS 12%)</span><span className="tabular font-semibold">{money(a.sumNds ?? a.sum)}</span></div>
                  <div className="text-[11px] text-slate-500">Bazaviy narx bo&apos;yicha, dostavka qo&apos;shilmagan{a.delivery ? ` · manzil: ${a.delivery}` : ""}</div>
                </div>
              )}
            </div>
          )}
          {a?.clientAsks && <div><span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Mijoz so&apos;rayapti</span><p className="text-slate-800">{a.clientAsks}</p></div>}
          {a?.suggestion && <div className="rounded-md bg-emerald-50 p-2 ring-1 ring-emerald-200"><span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Ayting</span><p className="text-emerald-900">{a.suggestion}</p></div>}
          {a && a.questions.length > 0 && (
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Aniqlang</span>
              <ul className="mt-0.5 list-disc pl-4 text-slate-700">{a.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
            </div>
          )}
          {subtitles && <div ref={feed} className="max-h-32 overflow-y-auto rounded-md bg-white p-2 text-[12px] ring-1 ring-slate-200">
            {lines.length === 0 ? <p className="text-slate-400">{recording ? "Suhbat matni shu yerda chiqadi…" : "Matn yo'q"}</p>
              : lines.slice(-30).map((l, i) => (
                <p key={i} className="leading-snug"><b className={l.who === "op" ? "text-blue-700" : "text-emerald-700"}>{l.who === "op" ? "Siz" : "Mijoz"}:</b> <span className="text-slate-700">{l.text}</span></p>
              ))}
          </div>}
          {error && <p className="text-[11px] text-red-600">{error}</p>}
          <p className="text-[10px] text-slate-400">AI xato qilishi mumkin — narx va shartlarni tekshirib ayting.</p>
        </div>
      )}
    </div>
  );
}
