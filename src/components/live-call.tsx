"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, BellRing, FileText, PhoneIncoming, PhoneOutgoing, RotateCw, UserPlus, Volume2, VolumeX, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import type { CrmClientStatus } from "@/generated/prisma";
import type { LiveCall as Call } from "@/lib/pbx/live";
import { phone as softphone, usePhone } from "@/lib/pbx/phone";

/**
 * Kiruvchi / davom etayotgan qo'ng'iroq oynasi — butun ERP'da, o'ng tepada (onlinePBX webhook → `/api/pbx/stream`, SSE).
 * Jiringlayotgan kiruvchi qo'ng'iroqda ovoz chiqadi (tab orqa fonda bo'lsa ham; brauzer avval sahifada bir marta bosilishini
 * talab qiladi) va ruxsat berilgan bo'lsa — kompyuterning o'z bildirishnomasi. Bir nechta tab ochiq bo'lsa, faqat bittasi jiringlaydi.
 */

const MUTE_KEY = "pbx-mute";
const RING_LOCK = "pbx-ring-owner";
const tabId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* shaxsiy rejim */ } },
};

/** Faqat bitta tab jiringlasin: egasi har 2 s belgini yangilaydi, 5 s yangilanmasa boshqa tab oladi */
function ringOwner(): boolean {
  const [id, at] = (store.get(RING_LOCK) ?? "").split("|");
  if (!id || id === tabId || Date.now() - Number(at) > 5_000) { store.set(RING_LOCK, `${tabId}|${Date.now()}`); return true; }
  return false;
}

/**
 * Qo'ng'iroq ohanglari (fayl kerak emas — Web Audio): 10 ta, Call-markaz → «Ovoz va bildirishnoma» da tanlanadi (brauzerda saqlanadi).
 * `n` — [boshlanish s, chastota Hz, davomiyligi s]; `every` — takrorlash oralig'i (ms).
 */
type Tone = { id: string; name: string; wave: OscillatorType; vol: number; every: number; n: [number, number, number][] };
export const RINGTONES: Tone[] = [
  { id: "klassik", name: "Klassik", wave: "sine", vol: 0.18, every: 3000, n: [[0, 880, 0.16], [0.18, 660, 0.16], [0.5, 880, 0.16], [0.68, 660, 0.16]] },
  { id: "qongiroqcha", name: "Qo'ng'iroqcha", wave: "sine", vol: 0.22, every: 2600, n: [[0, 1318, 0.5], [0.25, 1046, 0.5], [0.5, 1318, 0.6]] },
  { id: "marimba", name: "Marimba", wave: "triangle", vol: 0.3, every: 2800, n: [[0, 523, 0.18], [0.15, 659, 0.18], [0.3, 784, 0.18], [0.45, 1046, 0.3], [0.9, 784, 0.18], [1.05, 1046, 0.35]] },
  { id: "telefon", name: "Ofis telefoni", wave: "sine", vol: 0.16, every: 4000, n: [[0, 440, 1], [0, 480, 1]] },
  { id: "arpedjio", name: "Arpedjio", wave: "triangle", vol: 0.28, every: 2400, n: [[0, 392, 0.14], [0.12, 523, 0.14], [0.24, 659, 0.14], [0.36, 784, 0.14], [0.48, 1046, 0.3]] },
  { id: "yumshoq", name: "Yumshoq", wave: "sine", vol: 0.2, every: 3500, n: [[0, 523, 0.7], [0.6, 659, 0.9]] },
  { id: "tezkor", name: "Tezkor", wave: "square", vol: 0.06, every: 2000, n: [[0, 1200, 0.08], [0.14, 1200, 0.08], [0.28, 1200, 0.08], [0.42, 1200, 0.08]] },
  { id: "kuy", name: "Kuy", wave: "triangle", vol: 0.28, every: 3200, n: [[0, 587, 0.2], [0.2, 659, 0.2], [0.4, 784, 0.2], [0.6, 880, 0.35], [1.0, 784, 0.2], [1.2, 659, 0.4]] },
  { id: "elektron", name: "Elektron", wave: "square", vol: 0.05, every: 2500, n: [[0, 700, 0.12], [0.15, 900, 0.12], [0.3, 700, 0.12], [0.45, 900, 0.12], [0.6, 700, 0.12], [0.75, 900, 0.12]] },
  { id: "tinch", name: "Tinch", wave: "triangle", vol: 0.25, every: 4000, n: [[0, 392, 0.9], [0.9, 523, 1.1]] },
];
const TONE_KEY = "pbx-ringtone";
export function ringtone(id?: string): Tone {
  const want = id ?? store.get(TONE_KEY) ?? "elektron";
  return RINGTONES.find((t) => t.id === want) ?? RINGTONES[0];
}
export const setRingtone = (id: string) => store.set(TONE_KEY, id);
function playTone(c: AudioContext, t: Tone) {
  const t0 = c.currentTime;
  for (const [at, f, d] of t.n) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = t.wave; o.frequency.value = f;
    g.gain.setValueAtTime(0, t0 + at);
    g.gain.linearRampToValueAtTime(t.vol, t0 + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + d);
    o.connect(g).connect(c.destination);
    o.start(t0 + at); o.stop(t0 + at + d + 0.02);
  }
}

/** Jiringlash ovozi (tanlangan ohang, takror) */
export function useRinger() {
  const ctx = useRef<AudioContext | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const ensure = useCallback(() => {
    if (!ctx.current) {
      const A = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!A) return null;
      ctx.current = new A();
    }
    if (ctx.current.state === "suspended") void ctx.current.resume().catch(() => {});
    return ctx.current;
  }, []);

  const play = useCallback((c: AudioContext, id?: string) => playTone(c, ringtone(id)), []);

  const burst = useCallback((id?: string) => {
    const c = ensure();
    if (!c) return;
    if (c.state === "running") play(c, id);
    else void c.resume().then(() => { if (c.state === "running") play(c, id); }).catch(() => {});
  }, [ensure, play]);

  const start = useCallback(() => {
    if (timer.current) return;
    const tick = () => { if (ringOwner()) burst(); };
    tick();
    timer.current = setInterval(tick, ringtone().every);
  }, [burst]);

  const stop = useCallback(() => {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
    const [id] = (store.get(RING_LOCK) ?? "").split("|");
    if (id === tabId) store.set(RING_LOCK, null);
  }, []);

  // Brauzer ovozni faqat foydalanuvchi sahifada biror narsa bosgandan keyin ruxsat beradi — birinchi bosishda tayyorlab qo'yamiz
  useEffect(() => {
    const unlock = () => { ensure(); };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); stop(); };
  }, [ensure, stop]);

  return useMemo(() => ({ start, stop, burst }), [start, stop, burst]);
}

const mmssSince = (iso: string, now: number) => {
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function LiveCall() {
  const router = useRouter();
  const [calls, setCalls] = useState<Call[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [muted, setMuted] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission | "none">("none");
  const [now, setNow] = useState(() => Date.now());
  const ringer = useRinger();
  const notes = useRef(new Map<string, Notification>());

  useEffect(() => {
    setMuted(store.get(MUTE_KEY) === "1");
    setPerm(typeof Notification === "undefined" ? "none" : Notification.permission);
  }, []);

  // SSE: webhook kelishi bilan darhol; uzilsa brauzer o'zi qayta ulanadi
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource("/api/pbx/stream");
    es.onmessage = (e) => { try { setCalls(JSON.parse(e.data) as Call[]); } catch { /* buzilgan xabar */ } };
    return () => es.close();
  }, []);

  // Kiruvchi jiringlayotgan qo'ng'iroq faqat telefon qila oladigan xodimga (ichki raqami — brauzer telefoni bor) chiqadi:
  //  • ichki raqami yo'q — umuman jiringlamaydi (ko'tara olmaydi);
  //  • telefon ulangan — «Javob berish / Rad etish» oynasi va ovoz softfonda (faqat shu xodimga kelgan qo'ng'iroqda), bu yerda takrorlanmaydi;
  //  • ichki raqami bor, lekin ulanmagan — shu oyna jiringlaydi va «Qayta ulash» tugmasini ko'rsatadi.
  const ph = usePhone();
  const own = new Set(ph.calls.filter((c) => c.state !== "ended").map((c) => c.number.replace(/\D/g, "").slice(-9)));
  const hasPhone = ph.status !== "off" && ph.status !== "init";
  const phoneReady = ph.status === "ready";
  const shown = calls.filter((c) => !hidden.includes(c.uuid) && !(c.phone && own.has(c.phone.replace(/\D/g, "").slice(-9)))
    && !(c.direction === "IN" && c.state === "RINGING" && (!hasPhone || phoneReady)));
  const ringing = useMemo(() => shown.filter((c) => c.direction === "IN" && c.state === "RINGING"), [shown]);
  const ringKey = ringing.map((c) => c.uuid).join(",");

  // Ovoz
  useEffect(() => {
    if (ringKey && !muted) ringer.start(); else ringer.stop();
  }, [ringKey, muted, ringer]);

  // Kompyuter bildirishnomasi: yangi jiringlayotgan qo'ng'iroq — sahifa ko'rinmayotgan yoki fokusda bo'lmaganda
  useEffect(() => {
    if (perm !== "granted") return;
    const live = new Set(ringing.map((c) => c.uuid));
    for (const [uuid, n] of notes.current) if (!live.has(uuid)) { n.close(); notes.current.delete(uuid); }
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    for (const c of ringing) {
      if (notes.current.has(c.uuid)) continue;
      const phone = c.phone ? formatPhone(c.phone) : "Raqam yashirin";
      try {
        const n = new Notification(`Kiruvchi qo'ng'iroq${c.ext ? ` · ${c.ext}` : ""}`, {
          body: c.customer ? `${c.customer.name}\n${phone}${c.customer.lastNote ? `\nOxirgi aloqa: ${c.customer.lastNote}` : ""}` : `${phone}\nBazada yo'q — yangi raqam`,
          tag: `pbx-${c.uuid}`, requireInteraction: true, silent: true,
        });
        n.onclick = () => {
          window.focus();
          router.push(c.customer ? `/crm/mijozlar/${c.customer.id}` : `/crm/callcenter/${c.uuid}`);
          n.close();
        };
        notes.current.set(c.uuid, n);
      } catch { /* ba'zi brauzerlarda faqat service worker orqali */ }
    }
  }, [ringKey, perm, ringing, router]);

  // Gaplashuv soati
  const talking = shown.some((c) => c.state === "TALKING");
  useEffect(() => {
    if (!talking) return;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [talking]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    store.set(MUTE_KEY, next ? "1" : null);
  };
  const askPerm = async () => {
    ringer.burst();
    if (typeof Notification === "undefined") return;
    setPerm(await Notification.requestPermission());
  };

  if (!shown.length) return null;
  return (
    <div className="fixed inset-x-3 top-16 z-50 grid gap-2 sm:inset-x-auto sm:right-4 sm:w-96 print:hidden" role="status" aria-live="polite">
      {shown.map((c) => {
        const In = c.direction === "IN";
        const ring = c.state === "RINGING";
        const phone = c.phone ? formatPhone(c.phone) : "Raqam yashirin";
        return (
          <div key={c.uuid} className={cn("rounded-xl border bg-white p-3 shadow-xl ring-1", In ? "border-emerald-200 ring-emerald-100" : "border-blue-200 ring-blue-100")}>
            <div className="flex items-start gap-3">
              <span className={cn("mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white", In ? "bg-emerald-500" : "bg-blue-500", ring && "animate-pulse")}>
                {In ? <PhoneIncoming size={18} /> : <PhoneOutgoing size={18} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium text-slate-500">
                  {In ? "Kiruvchi qo'ng'iroq" : "Chiquvchi qo'ng'iroq"} · {ring ? "jiringlayapti" : `gaplashilmoqda ${mmssSince(c.startedAt, now)}`}{c.ext ? ` · ${c.ext}` : ""}
                </div>
                <div className="truncate font-semibold text-slate-900">{c.customer?.name ?? phone}</div>
                {c.customer && <div className="truncate text-[13px] text-slate-500">{[phone, c.customer.owner].filter(Boolean).join(" · ")}</div>}
                {c.customer?.blocked && <div className="mt-1 rounded-md bg-red-50 px-2 py-1 text-[12px] font-medium text-red-700">Blokda: {c.customer.blocked}</div>}
                {c.customer?.status && <div className="mt-1"><Badge color={STATUS_COLOR[c.customer.status as CrmClientStatus]}>{STATUS_LABEL[c.customer.status as CrmClientStatus]}</Badge></div>}
                {c.customer?.lastNote && <p className="mt-1 line-clamp-2 text-[13px] text-slate-600">Oxirgi aloqa: {c.customer.lastNote}</p>}
                {!c.customer && <p className="mt-0.5 text-[13px] text-slate-500">Bazada yo&apos;q — yangi raqam</p>}
                {In && ring && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-800">
                    <span className="min-w-0 flex-1">{ph.status === "connecting" ? "Telefon ulanmoqda…" : ph.error ?? "Telefon ulanmagan"} — javob berish uchun ulang</span>
                    {ph.status !== "connecting" && (
                      <button type="button" onClick={() => softphone.reconnect()} className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-900 hover:underline">
                        <RotateCw size={12} /> Qayta ulash
                      </button>
                    )}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.customer ? (
                    <>
                      <Link href={`/crm/mijozlar/${c.customer.id}`} prefetch={false} className="rounded-lg bg-slate-900 px-3 py-1.5 text-[13px] font-medium text-white">Kartani ochish</Link>
                      <Link href={`/crm/mijozlar/${c.customer.id}/aloqa`} prefetch={false} className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-700">Aloqa yozish</Link>
                    </>
                  ) : c.phone ? (
                    <Link href={`/crm/mijozlar/new?phone=${encodeURIComponent(c.phone)}`} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[13px] font-medium text-white">
                      <UserPlus size={14} /> Mijoz yaratish
                    </Link>
                  ) : null}
                  <Link href={`/crm/callcenter/${c.uuid}`} prefetch={false} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[13px] font-medium text-slate-700" title="Qo'ng'iroq sahifasi">
                    <FileText size={14} /> Batafsil
                  </Link>
                </div>
              </div>
              <div className="flex flex-col items-center gap-1">
                <button type="button" aria-label="Yopish" onClick={() => setHidden((h) => [...h, c.uuid])} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                  <X size={16} />
                </button>
                <button type="button" aria-label={muted ? "Ovozni yoqish" : "Ovozni o'chirish"} title={muted ? "Ovozni yoqish" : "Ovozni o'chirish"} onClick={toggleMute}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                  {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
                {perm === "default" && (
                  <button type="button" aria-label="Kompyuter bildirishnomalarini yoqish" title="Kompyuter bildirishnomalarini yoqish" onClick={askPerm}
                    className="rounded-md p-1 text-amber-500 hover:bg-amber-50">
                    <Bell size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Call-markazdagi «Ovoz va bildirishnoma» sozlamasi: ruxsat so'rash (faqat bosish bilan mumkin) va ovozni sinash */
export function CallAlerts() {
  const [perm, setPerm] = useState<NotificationPermission | "none">("none");
  const [muted, setMuted] = useState(false);
  const [tone, setTone] = useState("elektron");
  const ringer = useRinger();
  useEffect(() => {
    setPerm(typeof Notification === "undefined" ? "none" : Notification.permission);
    setMuted(store.get(MUTE_KEY) === "1");
    setTone(ringtone().id);
  }, []);
  const enable = async () => {
    ringer.burst();
    store.set(MUTE_KEY, null); setMuted(false);
    if (typeof Notification !== "undefined" && Notification.permission === "default") setPerm(await Notification.requestPermission());
  };
  const ok = perm === "granted" && !muted;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className={cn("inline-flex items-center gap-1.5", ok ? "text-emerald-700" : "text-amber-700")}>
        {ok ? <BellRing size={15} /> : <Bell size={15} />}
        {perm === "granted" ? (muted ? "Bildirishnoma yoqilgan, ovoz o'chirilgan" : "Ovoz va kompyuter bildirishnomasi yoqilgan")
          : perm === "denied" ? "Brauzer bildirishnomani taqiqlagan — manzil qatoridagi qulf belgisidan ruxsat bering"
          : perm === "none" ? "Bu brauzer bildirishnomani qo'llamaydi" : "Kompyuter bildirishnomasi yoqilmagan"}
      </span>
      {(perm === "default" || muted) && (
        <button type="button" onClick={enable} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-[13px] font-medium text-white">
          <BellRing size={14} /> Yoqish
        </button>
      )}
      <div className="w-full">
        <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Qo&apos;ng&apos;iroq ohangi — bosib eshiting va tanlang</div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
          {RINGTONES.map((t) => (
            <button key={t.id} type="button" aria-pressed={tone === t.id}
              onClick={() => { setTone(t.id); setRingtone(t.id); ringer.burst(t.id); }}
              className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition",
                tone === t.id ? "border-emerald-500 bg-emerald-50 text-emerald-800" : "border-slate-200 text-slate-700 hover:bg-slate-50")}>
              <Volume2 size={14} /> {t.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
