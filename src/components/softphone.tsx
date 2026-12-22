"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Ban, Delete, Grid3x3, ListTodo, Mic, MicOff, Pause, Phone, PhoneIncoming, PhoneOff, PhoneOutgoing, Play, RotateCw, X } from "lucide-react";
import { Badge, Button, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { phone, usePhone, type PhoneCall } from "@/lib/pbx/phone";
import { GROUP_COLOR, RESULT_SECTIONS, STATUS_COLOR, STATUS_LABEL, TASK_KIND_LABEL } from "@/lib/crm/labels";
import { addDaysIso, skipSunday, todayIso } from "@/lib/crm/dates";
import type { CrmClientStatus, CrmResultGroup } from "@/generated/prisma";
import { callWrapData, dialSearchAction, lastCallRecord, saveCallResultAction, type DialHit, type WrapData } from "@/app/(app)/crm/callcenter/actions";
import { bulkTaskAction } from "@/app/(app)/crm/bulk-actions";
import { useRinger } from "./live-call";
import { LiveAssist } from "./live-assist";

/**
 * Brauzer telefoni (amoCRM'dagi onlinePBX vidjeti kabi): pastki o'ng burchakda telefon tugmasi → klaviatura bilan raqam terish;
 * kiruvchi qo'ng'iroqda o'ng tepada «Javob berish» / «Rad etish»; gaplashuvda mikrofon, kutish, tugmalar (DTMF), tugatish;
 * qo'ng'iroq tugagach — natijani saqlash oynasi (mijoz bo'lmasa — nomi bilan yangi mijoz). Ulanish — `lib/pbx/phone.ts`.
 */

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
const SUB: Record<string, string> = { "2": "ABC", "3": "DEF", "4": "GHI", "5": "JKL", "6": "MNO", "7": "PQRS", "8": "TUV", "9": "WXYZ", "0": "+" };
const fmtNum = (n: string) => (/^998\d{9}$/.test(n) ? formatPhone(`+${n}`) : /^\d{9}$/.test(n) ? formatPhone(`+998${n}`) : n);
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function Keypad({ onKey }: { onKey: (k: string) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {KEYS.map((k) => (
        <button key={k} type="button" onClick={() => onKey(k)}
          className="flex h-12 flex-col items-center justify-center rounded-xl bg-slate-50 text-lg font-semibold text-slate-900 ring-1 ring-slate-200 transition hover:bg-slate-100 active:bg-slate-200">
          {k}
          {SUB[k] && <span className="-mt-1 text-[9px] font-medium tracking-widest text-slate-400">{SUB[k]}</span>}
        </button>
      ))}
    </div>
  );
}

export function Softphone() {
  const st = usePhone();
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState("");
  const [err, setErr] = useState<string | null>(null);
  // Terish paytida takliflar: bazadagi mijozlar va qo'ng'iroqlar jurnalidagi raqamlar (Samsung telefonidagi kabi)
  const [hits, setHits] = useState<DialHit[]>([]);
  useEffect(() => {
    const q = num.trim();
    if (q.replace(/\D/g, "").length < 3 && q.length < 2) { setHits([]); return; }
    let off = false;
    const t = setTimeout(() => { dialSearchAction(q).then((h) => { if (!off) setHits(h); }).catch(() => {}); }, 200);
    return () => { off = true; clearTimeout(t); };
  }, [num]);
  const ringer = useRinger();

  useEffect(() => { phone.start(); return () => phone.stop(); }, []);

  // Kompyuter ekranidagi kartochka (service worker bildirishnomasi): ERP oynasi orqada bo'lsa ham «Javob berish» / «Rad etish»
  const [perm, setPerm] = useState<NotificationPermission | "none">("none");
  const swReg = useRef<ServiceWorkerRegistration | null>(null);
  useEffect(() => {
    setPerm(typeof Notification === "undefined" ? "none" : Notification.permission);
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/pbx-sw.js").then((r) => { swReg.current = r; }).catch(() => {});
    const onMsg = (e: MessageEvent) => {
      const m = e.data as { pbx?: string; id?: string };
      if (!m?.pbx || !m.id) return;
      if (m.pbx === "answer" || m.pbx === "open") { if (m.pbx === "answer") void phone.answer(m.id); }
      else if (m.pbx === "reject") void phone.hangup(m.id);
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, []);
  const ringIds = st.calls.filter((c) => c.direction === "in" && c.state === "ringing");
  const ringKey = ringIds.map((c) => c.id).join(",");
  useEffect(() => {
    const reg = swReg.current;
    if (!reg || perm !== "granted") return;
    const live = new Set(ringKey ? ringKey.split(",") : []);
    void reg.getNotifications().then((ns) => ns.forEach((n) => { if (n.tag.startsWith("pbx-") && !live.has(n.tag.slice(4))) n.close(); }));
    // ERP oynasi oldinda va faol bo'lsa — kartochka shu yerda ko'rinib turibdi, ekranga chiqarilmaydi
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    for (const c of phone.getSnapshot().calls) {
      if (!live.has(c.id)) continue;
      const who = c.name ?? fmtNum(c.number);
      void reg.showNotification(`Kiruvchi qo'ng'iroq — ${who}`, {
        body: `${fmtNum(c.number)}\nInsof ERP · ichki ${st.ext ?? ""}`, tag: `pbx-${c.id}`, requireInteraction: true, silent: true,
        icon: "/pwa/icon-192.png", data: { id: c.id, url: "/crm" },
        actions: [{ action: "answer", title: "Javob berish" }, { action: "reject", title: "Rad etish" }],
      } as NotificationOptions);
    }
  }, [ringKey, perm, st.ext]);
  const askPerm = async () => { if (typeof Notification !== "undefined") setPerm(await Notification.requestPermission()); };

  // Gaplashuv paytida tab sarlavhasi: «● 1:05 · Ism» (Chrome o'zi qizil mikrofon belgisini ham qo'yadi — mikrofon faqat qo'ng'iroqda ochiq)
  const talking = st.calls.find((c) => c.state === "active" || c.state === "calling" || c.state === "early");
  useEffect(() => {
    if (!talking) return;
    const base = document.title.replace(/^● [^·]*· [^—]*— /, "");
    const tick = () => {
      const t = talking.answeredAt ? clock(Date.now() - talking.answeredAt) : "qo'ng'iroq";
      document.title = `● ${t} · ${talking.name ?? fmtNum(talking.number)} — ${base}`;
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => { clearInterval(id); document.title = base; };
  }, [talking]);

  // Kompyuterga ilova sifatida o'rnatish (Chrome/Edge taklifi)
  const [install, setInstall] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  useEffect(() => {
    const on = (e: Event) => { e.preventDefault(); setInstall(e as Event & { prompt: () => Promise<void> }); };
    window.addEventListener("beforeinstallprompt", on);
    return () => window.removeEventListener("beforeinstallprompt", on);
  }, []);

  // Gaplashuv oynasini surish: joyi eslab qolinadi (brauzerda), ekrandan chiqib ketmaydi
  const boxRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem("pbx-card-pos") ?? "null"); if (v && typeof v.x === "number") setPos({ x: Math.min(Math.max(8, v.x), window.innerWidth - 400), y: Math.min(Math.max(8, v.y), window.innerHeight - 160) }); } catch { /* yo'q */ }
  }, []);
  const clamp = (x: number, y: number) => {
    const el = boxRef.current;
    const w = el?.offsetWidth ?? 384, h = el?.offsetHeight ?? 200;
    return { x: Math.min(Math.max(8, x), window.innerWidth - w - 8), y: Math.min(Math.max(8, y), window.innerHeight - Math.min(h, 120)) };
  };
  const startDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("a,button")) return;
    const el = boxRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    let p = { x: r.left, y: r.top };
    const move = (ev: PointerEvent) => { p = clamp(ev.clientX - dx, ev.clientY - dy); setPos(p); };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      try { localStorage.setItem("pbx-card-pos", JSON.stringify(p)); } catch { /* shaxsiy rejim */ }
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    e.preventDefault();
  };

  // Boshqa joydan (mijoz kartasi, jurnal) qo'ng'iroq boshlansa — klaviatura yopiladi
  const live = st.calls.filter((c) => c.state !== "ended");
  const ringing = live.some((c) => c.direction === "in" && c.state === "ringing");
  useEffect(() => { if (ringing) ringer.start(); else ringer.stop(); }, [ringing, ringer]);
  useEffect(() => { if (live.length) setOpen(false); }, [live.length]);

  if (st.status === "off" || st.status === "init") return null;
  const dot = st.status === "ready" ? "bg-emerald-500" : st.status === "connecting" ? "bg-amber-400 animate-pulse" : "bg-red-500";
  const statusText = st.status === "ready" ? `Ulangan · ichki ${st.ext}` : st.status === "connecting" ? "Ulanmoqda…" : st.error ?? "Ulanmagan";

  const dial = async () => {
    setErr(null);
    if (!num.replace(/[^\d]/g, "")) return;
    const e = await phone.call(num);
    if (e) setErr(e); else setNum("");
  };

  // Portal: ota elementlarning overflow/transform'i oynani kesmasin
  return createPortal(
    <>
      {/* Qo'ng'iroq oynalari — o'ng tepada (kiruvchi oynadan yuqorida) */}
      {st.calls.length > 0 && (
        <div ref={boxRef} style={pos ? { left: pos.x, top: pos.y, right: "auto" } : undefined}
          className="fixed inset-x-3 top-16 z-[60] grid gap-2 sm:inset-x-auto sm:right-4 sm:w-96 print:hidden">
          {st.calls.map((c) => (c.state === "ended" ? <WrapUp key={c.id} call={c} /> : <CallCard key={c.id} call={c} onDrag={startDrag} />))}
        </div>
      )}

      {/* Telefon tugmasi va klaviatura */}
      <div className="fixed bottom-24 right-4 z-[45] flex flex-col items-end gap-2 lg:bottom-6 print:hidden">
        {open && (
          <div className="w-[min(18rem,calc(100vw-2rem))] max-h-[calc(100vh-8rem)] overflow-y-auto overflow-x-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl" role="dialog" aria-label="Telefon">
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">
              <span className={cn("h-2 w-2 rounded-full", dot)} />
              <span className="min-w-0 flex-1 break-words" role="status">{statusText}</span>
              {st.status === "error" && (
                <button type="button" onClick={() => phone.reconnect()} className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-slate-900"><RotateCw size={12} /> Qayta ulash</button>
              )}
              <button type="button" aria-label="Yopish" onClick={() => setOpen(false)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={15} /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void dial(); }} className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <div className="flex items-center gap-1">
                <input value={num} onChange={(e) => setNum(e.target.value.slice(0, 40))} inputMode="tel" autoFocus
                  placeholder="Raqam yoki ism" aria-label="Telefon raqami yoki mijoz nomi" size={1}
                  className="h-12 w-0 min-w-0 flex-1 rounded-lg border border-slate-200 px-3 text-center text-xl font-semibold tabular tracking-wide text-slate-900 outline-none focus:border-slate-400" />
                {num && <button type="button" aria-label="O'chirish" onClick={() => setNum((v) => v.slice(0, -1))} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><Delete size={20} /></button>}
              </div>
              {hits.length > 0 && (
                <ul className="max-h-48 overflow-y-auto rounded-lg border border-slate-100" aria-label="Mos raqamlar">
                  {hits.map((h) => (
                    <li key={h.phone}>
                      <button type="button" onClick={async () => { setErr(null); const e = await phone.call(h.phone, h.name); if (e) setErr(e); else { setNum(""); setHits([]); } }}
                        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-slate-50">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium text-slate-900">{h.name ?? "Saqlanmagan raqam"}{h.blocked && <span className="ml-1 text-[11px] font-semibold text-red-600">· blokda</span>}</span>
                          <span className="block truncate text-[12px] tabular text-slate-500">{fmtNum(h.phone.replace(/\D/g, ""))}{h.last ? ` · oxirgi ${h.last}` : ""}</span>
                        </span>
                        <Phone size={15} className="shrink-0 text-emerald-600" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Keypad onKey={(k) => setNum((v) => v + k)} />
              <button type="submit" disabled={st.status !== "ready" || !num.trim()} aria-label="Qo'ng'iroq qilish" title="Qo'ng'iroq qilish"
                className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-white shadow-md transition hover:bg-emerald-600 disabled:opacity-50">
                <Phone size={24} />
              </button>
              {err && <p className="text-xs text-red-600">{err}</p>}
            </form>
            {(perm === "default" || install) && (
              <div className="mt-2 grid gap-1 border-t border-slate-100 pt-2 text-[12px]">
                {perm === "default" && <button type="button" onClick={askPerm} className="text-left font-medium text-slate-700 underline">Qo&apos;ng&apos;iroq kartochkasini kompyuter ekranida ko&apos;rsatish</button>}
                {install && <button type="button" onClick={() => { void install.prompt().finally(() => setInstall(null)); }} className="text-left font-medium text-slate-700 underline">Kompyuterga ilova sifatida o&apos;rnatish</button>}
              </div>
            )}
            {perm === "denied" && <p className="mt-2 text-[11px] text-slate-500">Kompyuter bildirishnomalari brauzerda taqiqlangan — manzil qatoridagi belgidan ruxsat bering.</p>}
          </div>
        )}
        <button type="button" onClick={() => setOpen((v) => !v)} aria-label={open ? "Telefonni yopish" : "Telefon — raqam terish"} title={statusText}
          className={cn("relative flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition", open ? "bg-slate-700" : "bg-emerald-500 hover:bg-emerald-600")}>
          {open ? <X size={22} /> : <Phone size={22} />}
          <span className={cn("absolute right-1 top-1 h-3 w-3 rounded-full ring-2 ring-white", dot)} />
        </button>
      </div>
    </>,
    document.body,
  );
}

/** Raqam bo'yicha mijoz va natijalar (bir qo'ng'iroqqa bir marta) */
function useWrap(number: string) {
  const [data, setData] = useState<WrapData | null>(null);
  useEffect(() => {
    let off = false;
    callWrapData(number).then((d) => { if (!off) setData(d); }).catch(() => {});
    return () => { off = true; };
  }, [number]);
  return data;
}

/** Ovoz diagrammasi: so'nggi ~3 soniya darajasi ustunchalar bilan (suhbatdosh + o'z mikrofoni); ovoz bo'lmasa — tekis chiziq */
function Wave({ id, active }: { id: string; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext("2d");
    if (!g) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr; g.scale(dpr, dpr);
    const bars = Math.floor(W / 5);
    const hist: number[] = Array(bars).fill(0);
    const buf = new Uint8Array(512);
    let raf = 0, last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 60) return;
      last = t;
      let v = 0;
      const an = active ? phone.meter(id) : null;
      if (an) {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < an.fftSize; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
        v = Math.min(1, Math.sqrt(sum / an.fftSize) * 4);
      }
      hist.push(v); hist.shift();
      g.clearRect(0, 0, W, H);
      g.fillStyle = active ? "#10b981" : "#cbd5e1";
      hist.forEach((lv, i) => { const h = Math.max(2, lv * H); g.fillRect(i * 5, (H - h) / 2, 3, h); });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [id, active]);
  return <canvas ref={ref} className="h-9 w-full" aria-hidden="true" />;
}

/** Gaplashuv oynasi (1-shablon): ixcham karta — kim, vaqt, yozilmoqda belgisi, ovoz diagrammasi, tugmalar; sarlavhasidan suriladi */
function CallCard({ call, onDrag }: { call: PhoneCall; onDrag: (e: React.PointerEvent) => void }) {
  const data = useWrap(call.number);
  const { liveAi, liveOpts } = usePhone();
  const [now, setNow] = useState(() => Date.now());
  const [pad, setPad] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const In = call.direction === "in";
  const ringing = In && call.state === "ringing";
  const active = call.state === "active";
  const who = data?.customer?.name ?? call.name ?? fmtNum(call.number);
  const label = ringing ? (call.backup ? "Mas'ul 10 soniyada javob bermadi" : "Kiruvchi qo'ng'iroq") : active ? (call.held ? "Kutishda" : "Gaplashilmoqda") : call.state === "early" ? "Jiringlayapti…" : "Chaqirilmoqda…";
  const round = "flex h-10 w-10 items-center justify-center rounded-full ring-1 ring-slate-200 transition hover:bg-slate-100 disabled:opacity-40";
  return (
    <div className={cn("rounded-xl border bg-white p-3 shadow-xl ring-1", data?.customer?.blocked ? "border-red-300 ring-red-200" : In ? "border-emerald-200 ring-emerald-100" : "border-blue-200 ring-blue-100")} role="status" aria-live="polite">
      <div className="flex cursor-grab touch-none select-none items-center gap-3 active:cursor-grabbing" onPointerDown={onDrag} title="Surish uchun ushlab torting">
        <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full", In ? "bg-emerald-50 text-emerald-600" : "bg-blue-50 text-blue-600", ringing && "animate-pulse")}>
          {In ? <PhoneIncoming size={18} /> : <PhoneOutgoing size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500">{label}{call.answeredAt ? <> · <span className="tabular">{clock(now - call.answeredAt)}</span></> : !ringing ? <> · <span className="tabular">{clock(now - call.startedAt)}</span></> : null}</div>
          <div className="truncate font-semibold text-slate-900">{who}</div>
          {who !== fmtNum(call.number) && <div className="text-[12px] text-slate-500">{fmtNum(call.number)}</div>}
        </div>
        {active && <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-red-600"><span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />yozilmoqda</span>}
      </div>
      {data?.customer?.blocked && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[13px] text-red-700">
          <Ban size={16} className="mt-0.5 shrink-0" />
          <span><b>BLOKDAGI MIJOZ</b> · {data.customer.blocked}</span>
        </div>
      )}
      {data?.customer && !data.restricted && <CustomerInfo c={data.customer} />}
      {data && !data.customer && <div className="mt-1.5 pl-[3.25rem] text-[12px] text-slate-500">Bazada yo&apos;q — yangi raqam</div>}

      {ringing ? (
        <div className="mt-4 flex items-start justify-around pb-1">
          <button type="button" onClick={() => void phone.hangup(call.id)} className="flex flex-col items-center gap-1.5 text-[13px] font-medium text-slate-700" aria-label="Rad etish">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500 text-white shadow-lg shadow-red-500/30 transition hover:bg-red-600 active:scale-95"><PhoneOff size={26} /></span>
            Rad etish
          </button>
          <button type="button" onClick={async () => { setErr(await phone.answer(call.id)); }} className="flex flex-col items-center gap-1.5 text-[13px] font-medium text-slate-700" aria-label="Javob berish">
            <span className="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 transition hover:bg-emerald-600 active:scale-95"><Phone size={26} /></span>
            Javob berish
          </button>
        </div>
      ) : (
        <>
          <div className="my-2"><Wave id={call.id} active={active && !call.held} /></div>
          <div className="flex items-center justify-around">
            <button type="button" className={cn(round, call.muted && "bg-slate-900 text-white ring-slate-900 hover:bg-slate-800")} disabled={!active}
              onClick={() => phone.toggleMute(call.id)} aria-label={call.muted ? "Mikrofonni yoqish" : "Mikrofonni o'chirish"} title={call.muted ? "Mikrofonni yoqish" : "Mikrofonni o'chirish"}>
              {call.muted ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <button type="button" className={cn(round, call.held && "bg-amber-500 text-white ring-amber-500 hover:bg-amber-600")} disabled={!active}
              onClick={() => void phone.toggleHold(call.id)} aria-label={call.held ? "Davom ettirish" : "Kutishga qo'yish"} title={call.held ? "Davom ettirish" : "Kutishga qo'yish"}>
              {call.held ? <Play size={18} /> : <Pause size={18} />}
            </button>
            <button type="button" className={cn(round, pad && "bg-slate-100")} onClick={() => setPad((v) => !v)} aria-label="Raqam tugmalari" title="Raqam tugmalari (tonal terish)">
              <Grid3x3 size={18} />
            </button>
            <button type="button" className="flex h-10 w-10 items-center justify-center rounded-full bg-red-500 text-white hover:bg-red-600"
              onClick={() => void phone.hangup(call.id)} aria-label="Tugatish" title="Tugatish">
              <PhoneOff size={18} />
            </button>
          </div>
          {pad && <div className="mt-3"><Keypad onKey={(k) => phone.dtmf(call.id, k)} /></div>}
          {liveAi && <LiveAssist call={call} subtitles={liveOpts?.subtitles !== false} />}
        </>
      )}
      {err && <p className="mt-2 text-xs text-red-600">{err}</p>}
    </div>
  );
}

/** Qo'ng'iroq oynasidagi mijoz ma'lumotlari: holat, mas'ul, hudud, oxirgi aloqa, keyingi aloqa, zayavkalar soni */
function CustomerInfo({ c }: { c: NonNullable<WrapData["customer"]> }) {
  const rows: [string, string | null][] = [
    ["Mas'ul", c.owner], ["Hudud", c.region], ["Aloqa shaxsi", c.contactPerson],
    ["Oxirgi aloqa", c.lastNote ? `${c.lastAt ? `${c.lastAt} · ` : ""}${c.lastNote}` : null], ["Keyingi aloqa", c.next],
    ["Zayavkalar", c.orders ? `${c.orders} ta` : null],
  ];
  return (
    <div className="mt-2 grid gap-1 rounded-lg bg-slate-50 px-2.5 py-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        {c.status && <Badge color={STATUS_COLOR[c.status as CrmClientStatus]}>{STATUS_LABEL[c.status as CrmClientStatus]}</Badge>}
        <Link href={`/crm/mijozlar/${c.id}`} prefetch={false} className="ml-auto font-medium text-slate-700 underline">Kartani ochish</Link>
      </div>
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="flex gap-2"><span className="w-24 shrink-0 text-slate-500">{k}</span><span className="line-clamp-2 min-w-0 text-slate-800">{v}</span></div>
      ))}
    </div>
  );
}

/** Qo'ng'iroqdan keyin vazifa (amoCRM kabi «доб. задачу»): turi, matni, muddati — mijozga darhol qo'yiladi */
function TaskInline({ customerId, onDone }: { customerId: string; onDone: (note: string) => void }) {
  const [kind, setKind] = useState("CALL");
  const [text, setText] = useState("Qayta qo'ng'iroq qilish");
  const [due, setDue] = useState(`${addDaysIso(todayIso(), 1)}T10:00`);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await bulkTaskAction({ customerIds: [customerId] }, { kind, text, due });
      if (r?.error) setErr(r.error); else onDone(`Vazifa qo'yildi: ${due.slice(0, 10).split("-").reverse().join(".")} ${due.slice(11)}`);
    } catch { setErr("Saqlanmadi — qayta urinib ko'ring"); }
    setBusy(false);
  };
  return (
    <div className="grid gap-2 rounded-lg border border-slate-200 p-2.5">
      <div className="flex gap-1.5">
        <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Vazifa turi" className="w-auto">
          {Object.entries(TASK_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Muddat" className="min-w-0 flex-1" />
      </div>
      <div className="flex flex-wrap gap-1">
        {([["Bugun", 0, "17:00"], ["Ertaga", 1, "10:00"], ["3 kun", 3, "10:00"], ["Hafta", 7, "10:00"]] as const).map(([l, d, h]) => (
          <button key={l} type="button" onClick={() => setDue(`${addDaysIso(todayIso(), d)}T${h}`)} className="rounded-md border border-slate-200 px-2 py-0.5 text-[12px] text-slate-600 hover:bg-slate-50">{l}</button>
        ))}
      </div>
      <Input value={text} onChange={(e) => setText(e.target.value)} aria-label="Vazifa" placeholder="Nima qilish kerak?" />
      <FormError error={err ?? undefined} />
      <Button type="button" size="sm" onClick={save} disabled={busy || !text.trim()}>{busy ? "Saqlanmoqda…" : "Vazifa qo'yish"}</Button>
    </div>
  );
}

/** Suhbat yozuvi: onlinePBX bir necha soniyada beradi — 5 s da bir, ko'pi bilan 2 daqiqa so'raladi (huquqi yo'q bo'lsa — ko'rinmaydi) */
function CallRecord({ number }: { number: string }) {
  const [rec, setRec] = useState<{ uuid: string } | null | "wait">("wait");
  useEffect(() => {
    let off = false, n = 0;
    const tick = async () => {
      const r = await lastCallRecord(number).catch(() => null);
      if (off) return;
      if (r === "denied") { setRec(null); return; }
      if (r) { setRec(r); return; }
      if (++n >= 24) { setRec(null); return; }
      setTimeout(tick, 5_000);
    };
    void tick();
    return () => { off = true; };
  }, [number]);
  if (rec === null) return null;
  if (rec === "wait") return <p className="text-[12px] text-slate-400">Audiozapis tayyorlanmoqda…</p>;
  return <audio controls preload="metadata" src={`/api/pbx/record/${rec.uuid}`} className="h-9 w-full" />;
}

/** Qo'ng'iroq tugagach: natija, izoh, keyingi aloqa — bir oynada saqlanadi (mijoz bo'lmasa — yangi mijoz nomi) */
function WrapUp({ call }: { call: PhoneCall }) {
  const data = useWrap(call.number);
  const [resultId, setResultId] = useState("");
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; field?: string } | null>(null);
  const token = useRef(`call-${call.id}`);
  // Qo'ng'iroqdan keyin darhol vazifa: saqlangan mijozga (yangi bo'lsa — saqlangach ochilgan id) vazifa oynasi
  const [taskFor, setTaskFor] = useState<string | null>(null);
  const [taskNote, setTaskNote] = useState<string | null>(null);
  const holdRef = useRef(false);
  const today = todayIso();
  const talked = call.answeredAt && call.endedAt ? clock(call.endedAt - call.answeredAt) : null;
  const res = useMemo(() => data?.results.find((r) => r.id === resultId), [data, resultId]);

  // Javobsiz chiquvchi — «Telefon ko'tarmadi»: mijoz bazada bo'lsa aloqa avtomatik yoziladi (amoCRM'dagi «Клиент не ответил» kabi),
  // bo'lmasa — oldindan tanlanadi. Darhol (3 soniyadan kam) uzilgan qo'ng'iroq hisobga olinmaydi.
  const [auto, setAuto] = useState<"idle" | "saving" | "done">("idle");
  useEffect(() => {
    if (!data || data.restricted || resultId || call.answeredAt || call.direction !== "out") return;
    const na = data.results.find((r) => r.label.startsWith("Telefon ko'tarmadi"));
    if (!na) return;
    pick(na.id);
    const long = (call.endedAt ?? 0) - call.startedAt >= 3_000;
    if (!data.customer || !long) return;
    setAuto("saving");
    saveCallResultAction({
      phone: call.number, direction: "out", customerId: data.customer.id, newName: null, resultId: na.id, note: "",
      next: na.nextRule !== "NONE" && na.defaultDays != null ? skipSunday(addDaysIso(today, na.defaultDays)) : null, clientToken: token.current,
    }).then((r) => {
      if (r?.error) { setAuto("idle"); setMsg({ error: r.error }); return; }
      setAuto("done");
      setTimeout(() => { if (!holdRef.current) phone.dismiss(call.id); }, 8_000);
    }).catch(() => setAuto("idle"));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  function pick(id: string) {
    setResultId(id);
    const r = data?.results.find((x) => x.id === id);
    setNext(r && r.nextRule !== "NONE" && r.defaultDays != null ? skipSunday(addDaysIso(today, r.defaultDays)) : "");
  }

  if (call.error) {
    return (
      <div className="rounded-xl border border-red-200 bg-white p-3 shadow-xl">
        <div className="flex items-start gap-2">
          <p className="flex-1 text-sm text-red-700">{call.error}</p>
          <button type="button" aria-label="Yopish" onClick={() => phone.dismiss(call.id)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>
      </div>
    );
  }
  // Rad etilgan / javobsiz kiruvchi — saqlash shart emas (navbatga onlinePBX orqali tushadi)
  if (call.direction === "in" && !call.answeredAt) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
        <div className="flex items-center gap-2 text-sm text-slate-600">
          <PhoneOff size={16} className="text-red-500" />
          <span className="flex-1">{call.cause === "CALL_REJECTED" ? "Rad etildi" : "Javob berilmadi"} · {fmtNum(call.number)}</span>
          <button type="button" aria-label="Yopish" onClick={() => phone.dismiss(call.id)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>
      </div>
    );
  }

  if (auto !== "idle" && data?.customer) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
        <div className="flex items-start gap-2">
          <PhoneOff size={16} className="mt-0.5 text-red-500" />
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-medium text-slate-900">Mijoz javob bermadi · {data.customer.name}</div>
            <div className="text-[13px] text-slate-500">{auto === "saving" ? "Aloqa yozilmoqda…" : `«${res?.label ?? "Telefon ko'tarmadi"}» yozildi${next ? `, keyingi aloqa ${next.split("-").reverse().join(".")}` : ""}`}</div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-[13px]">
              <Link href={`/crm/mijozlar/${data.customer.id}`} prefetch={false} className="font-medium text-slate-700 underline">Kartani ochish</Link>
              {data.canTask && !taskFor && !taskNote && (
                <button type="button" onClick={() => { holdRef.current = true; setTaskFor(data.customer!.id); }} className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline">
                  <ListTodo size={14} /> Vazifa qo&apos;yish
                </button>
              )}
            </div>
            {taskNote && <div className="mt-1 text-[13px] font-medium text-emerald-700">{taskNote}</div>}
          </div>
          <button type="button" aria-label="Yopish" onClick={() => phone.dismiss(call.id)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>
        {taskFor && <div className="mt-2"><TaskInline customerId={taskFor} onDone={(n) => { setTaskFor(null); setTaskNote(n); setTimeout(() => phone.dismiss(call.id), 4_000); }} /></div>}
      </div>
    );
  }

  // Natija saqlangach — vazifa qo'yish oynasi
  if (taskFor || taskNote) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
        <div className="mb-2 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-emerald-700">Natija saqlandi</div>
            <div className="truncate font-semibold text-slate-900">{data?.customer?.name ?? (newName || fmtNum(call.number))}</div>
          </div>
          <button type="button" aria-label="Yopish" onClick={() => phone.dismiss(call.id)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>
        {taskNote ? <p className="text-[13px] font-medium text-emerald-700">{taskNote}</p>
          : <TaskInline customerId={taskFor!} onDone={(n) => { setTaskFor(null); setTaskNote(n); setTimeout(() => phone.dismiss(call.id), 3_000); }} />}
      </div>
    );
  }

  const save = async (withTask = false) => {
    if (!resultId) { setMsg({ error: "Natijani tanlang" }); return; }
    setSaving(true); setMsg(null);
    try {
      const r = await saveCallResultAction({
        phone: call.number, direction: call.direction, customerId: data?.customer?.id ?? null, newName: newName || null,
        resultId, note, next: res?.nextRule === "NONE" ? null : next || null, clientToken: token.current,
      });
      if (r?.error) setMsg({ error: r.error, field: r.field });
      else if (withTask && r?.customerId) setTaskFor(r.customerId);
      else phone.dismiss(call.id);
    } catch { setMsg({ error: "Saqlanmadi — qayta urinib ko'ring" }); }
    setSaving(false);
  };

  return (
    <div className="max-h-[calc(100vh-6rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500">
            Qo&apos;ng&apos;iroq yakunlandi · {call.direction === "in" ? "kiruvchi" : "chiquvchi"} · {talked ? `${talked} gaplashildi` : "javob bo'lmadi"}
          </div>
          <div className="truncate font-semibold text-slate-900">{data?.customer?.name ?? fmtNum(call.number)}</div>
          {data?.customer && <div className="text-[13px] text-slate-500">{fmtNum(call.number)}</div>}
        </div>
        <button type="button" aria-label="Saqlamasdan yopish" title="Saqlamasdan yopish" onClick={() => phone.dismiss(call.id)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={16} /></button>
      </div>

      {call.answeredAt && <div className="mt-2"><CallRecord number={call.number} /></div>}
      {!data ? <p className="mt-3 text-sm text-slate-500">Yuklanmoqda…</p> : data.restricted ? (
        <p className="mt-3 text-sm text-slate-600">Bu mijoz boshqa xodimga biriktirilgan. Kartaga o&apos;zgartirish kiritish huquqingiz yo&apos;q.</p>
      ) : (
        <div className="mt-3 grid gap-3">
          {!data.customer && (
            data.canClient
              ? <label className="grid gap-1 text-[13px] font-medium text-slate-700">Yangi mijoz nomi
                  <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Masalan: Akmal aka, Yunusobod obyekt" aria-invalid={msg?.field === "newName"} />
                </label>
              : <p className="text-[13px] text-slate-500">Raqam bazada yo&apos;q — mijoz qo&apos;shish huquqi yo&apos;q.</p>
          )}
          <div className="grid gap-2">
            {RESULT_SECTIONS.map((sec) => {
              const items = data.results.filter((r) => sec.groups.includes(r.group as CrmResultGroup));
              if (!items.length) return null;
              return (
                <div key={sec.label}>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{sec.label}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {items.map((r) => (
                      <button key={r.id} type="button" onClick={() => pick(r.id)}
                        className={cn("rounded-lg border px-2.5 py-1.5 text-[13px] font-medium transition",
                          resultId === r.id ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-700 hover:bg-slate-50")}>
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {res && <div><Badge color={GROUP_COLOR[res.group as CrmResultGroup]}>{res.label}</Badge></div>}
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Izoh: nima kelishildi" aria-label="Izoh" className="min-h-16" />
          {res && res.nextRule !== "NONE" && (
            <label className="grid gap-1 text-[13px] font-medium text-slate-700">
              Keyingi aloqa{res.nextRule === "REQUIRED" ? " *" : ""}
              <Input type="date" value={next} min={today} onChange={(e) => setNext(e.target.value)} />
            </label>
          )}
          <FormError error={msg?.error} />
          <div className="flex gap-2">
            <Button type="button" onClick={() => save()} disabled={saving || (!data.customer && !data.canClient)} className="flex-1">{saving ? "Saqlanmoqda…" : "Saqlash"}</Button>
            {data.canTask && (
              <Button type="button" variant="secondary" onClick={() => save(true)} disabled={saving || (!data.customer && !data.canClient)} title="Natijani saqlab, darhol vazifa qo'yish">
                <ListTodo size={15} /> + Vazifa
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={() => phone.dismiss(call.id)}>Keyinroq</Button>
          </div>
        </div>
      )}
    </div>
  );
}
