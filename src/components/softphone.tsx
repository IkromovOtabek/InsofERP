"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Delete, Grid3x3, Mic, MicOff, Pause, Phone, PhoneIncoming, PhoneOff, PhoneOutgoing, Play, RotateCw, X } from "lucide-react";
import { Badge, Button, FormError, Input, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { phone, usePhone, type PhoneCall } from "@/lib/pbx/phone";
import { GROUP_COLOR, RESULT_SECTIONS, STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import { addDaysIso, skipSunday, todayIso } from "@/lib/crm/dates";
import type { CrmClientStatus, CrmResultGroup } from "@/generated/prisma";
import { callWrapData, lastCallRecord, saveCallResultAction, type WrapData } from "@/app/(app)/crm/callcenter/actions";
import { useRinger } from "./live-call";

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
  const ringer = useRinger();

  useEffect(() => { void phone.start(); }, []);

  // Boshqa joydan (mijoz kartasi, jurnal) qo'ng'iroq boshlansa — klaviatura yopiladi
  const live = st.calls.filter((c) => c.state !== "ended");
  const ringing = live.some((c) => c.direction === "in" && c.state === "ringing");
  useEffect(() => { if (ringing) ringer.start(); else ringer.stop(); }, [ringing, ringer]);
  useEffect(() => { if (live.length) setOpen(false); }, [live.length]);

  if (st.status === "off") return null;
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
        <div className="fixed inset-x-3 top-16 z-[60] grid gap-2 sm:inset-x-auto sm:right-4 sm:w-96 print:hidden">
          {st.calls.map((c) => (c.state === "ended" ? <WrapUp key={c.id} call={c} /> : <CallCard key={c.id} call={c} />))}
        </div>
      )}

      {/* Telefon tugmasi va klaviatura */}
      <div className="fixed bottom-24 right-4 z-[45] flex flex-col items-end gap-2 lg:bottom-6 print:hidden">
        {open && (
          <div className="w-[min(18rem,calc(100vw-2rem))] max-h-[calc(100vh-8rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl" role="dialog" aria-label="Telefon">
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">
              <span className={cn("h-2 w-2 rounded-full", dot)} />
              <span className="min-w-0 flex-1 truncate">{statusText}</span>
              {(st.status === "error" || st.status === "kicked") && (
                <button type="button" onClick={() => phone.reconnect()} className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-slate-900"><RotateCw size={12} /> Qayta ulash</button>
              )}
              <button type="button" aria-label="Yopish" onClick={() => setOpen(false)} className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X size={15} /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void dial(); }} className="grid gap-2">
              <div className="flex items-center gap-1">
                <input value={num} onChange={(e) => setNum(e.target.value.replace(/[^\d+*#\s()-]/g, ""))} inputMode="tel" autoFocus
                  placeholder="Raqam" aria-label="Telefon raqami"
                  className="h-12 min-w-0 flex-1 rounded-lg border border-slate-200 px-3 text-center text-xl font-semibold tabular tracking-wide text-slate-900 outline-none focus:border-slate-400" />
                {num && <button type="button" aria-label="O'chirish" onClick={() => setNum((v) => v.slice(0, -1))} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><Delete size={20} /></button>}
              </div>
              <Keypad onKey={(k) => setNum((v) => v + k)} />
              <button type="submit" disabled={st.status !== "ready" || !num.trim()}
                className="flex h-12 items-center justify-center gap-2 rounded-xl bg-emerald-500 font-semibold text-white transition hover:bg-emerald-600 disabled:opacity-50">
                <Phone size={18} /> Qo&apos;ng&apos;iroq
              </button>
              {err && <p className="text-xs text-red-600">{err}</p>}
            </form>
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

function CallCard({ call }: { call: PhoneCall }) {
  const data = useWrap(call.number);
  const [now, setNow] = useState(() => Date.now());
  const [pad, setPad] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const In = call.direction === "in";
  const ringing = In && call.state === "ringing";
  const who = data?.customer?.name ?? call.name ?? fmtNum(call.number);
  const label = ringing ? "Kiruvchi qo'ng'iroq" : call.state === "active" ? (call.held ? "Kutishda" : "Gaplashilmoqda") : "Chaqirilmoqda…";
  const btn = "flex flex-col items-center gap-1 text-[11px] font-medium text-slate-600";
  const circle = "flex h-11 w-11 items-center justify-center rounded-full ring-1 ring-slate-200 transition hover:bg-slate-100";
  return (
    <div className={cn("rounded-xl border bg-white p-3 shadow-xl ring-1", In ? "border-emerald-200 ring-emerald-100" : "border-blue-200 ring-blue-100")} role="status" aria-live="polite">
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white", In ? "bg-emerald-500" : "bg-blue-500", ringing && "animate-pulse")}>
          {In ? <PhoneIncoming size={18} /> : <PhoneOutgoing size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500">{label}{call.answeredAt ? ` · ${clock(now - call.answeredAt)}` : ""}</div>
          <div className="truncate font-semibold text-slate-900">{who}</div>
          {who !== fmtNum(call.number) && <div className="text-[13px] text-slate-500">{fmtNum(call.number)}</div>}
          {data?.customer?.status && <div className="mt-1"><Badge color={STATUS_COLOR[data.customer.status as CrmClientStatus]}>{STATUS_LABEL[data.customer.status as CrmClientStatus]}</Badge></div>}
          {data && !data.customer && <div className="text-[13px] text-slate-500">Bazada yo&apos;q — yangi raqam</div>}
          {data?.customer && <Link href={`/crm/mijozlar/${data.customer.id}`} className="mt-1 inline-block text-[13px] font-medium text-slate-700 underline">Kartani ochish</Link>}
        </div>
      </div>

      {ringing ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={async () => { setErr(await phone.answer(call.id)); }}
            className="flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-500 font-semibold text-white hover:bg-emerald-600">
            <Phone size={17} /> Javob berish
          </button>
          <button type="button" onClick={() => void phone.hangup(call.id)}
            className="flex h-11 items-center justify-center gap-2 rounded-xl bg-red-500 font-semibold text-white hover:bg-red-600">
            <PhoneOff size={17} /> Rad etish
          </button>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-end justify-around">
            <button type="button" className={btn} disabled={call.state !== "active"} onClick={() => phone.toggleMute(call.id)}>
              <span className={cn(circle, call.muted && "bg-slate-900 text-white hover:bg-slate-800")}>{call.muted ? <MicOff size={18} /> : <Mic size={18} />}</span>
              {call.muted ? "Ovoz yoqish" : "Mikrofon"}
            </button>
            <button type="button" className={btn} disabled={call.state !== "active"} onClick={() => void phone.toggleHold(call.id)}>
              <span className={cn(circle, call.held && "bg-amber-500 text-white hover:bg-amber-600")}>{call.held ? <Play size={18} /> : <Pause size={18} />}</span>
              {call.held ? "Davom" : "Kutish"}
            </button>
            <button type="button" className={btn} onClick={() => setPad((v) => !v)}>
              <span className={cn(circle, pad && "bg-slate-100")}><Grid3x3 size={18} /></span>
              Tugmalar
            </button>
            <button type="button" className={btn} onClick={() => void phone.hangup(call.id)}>
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-red-500 text-white hover:bg-red-600"><PhoneOff size={18} /></span>
              Tugatish
            </button>
          </div>
          {pad && <div className="mt-3"><Keypad onKey={(k) => phone.dtmf(call.id, k)} /></div>}
        </>
      )}
      {err && <p className="mt-2 text-xs text-red-600">{err}</p>}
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
  const today = todayIso();
  const talked = call.answeredAt && call.endedAt ? clock(call.endedAt - call.answeredAt) : null;
  const res = useMemo(() => data?.results.find((r) => r.id === resultId), [data, resultId]);

  // Javobsiz chiquvchi — «Telefon ko'tarmadi» oldindan tanlanadi
  useEffect(() => {
    if (!data || resultId || call.answeredAt) return;
    const na = data.results.find((r) => r.label.startsWith("Telefon ko'tarmadi"));
    if (na) pick(na.id);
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

  const save = async () => {
    if (!resultId) { setMsg({ error: "Natijani tanlang" }); return; }
    setSaving(true); setMsg(null);
    try {
      const r = await saveCallResultAction({
        phone: call.number, direction: call.direction, customerId: data?.customer?.id ?? null, newName: newName || null,
        resultId, note, next: res?.nextRule === "NONE" ? null : next || null, clientToken: token.current,
      });
      if (r?.error) setMsg({ error: r.error, field: r.field });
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
      {!data ? <p className="mt-3 text-sm text-slate-500">Yuklanmoqda…</p> : (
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
            <Button type="button" onClick={save} disabled={saving || (!data.customer && !data.canClient)} className="flex-1">{saving ? "Saqlanmoqda…" : "Saqlash"}</Button>
            <Button type="button" variant="secondary" onClick={() => phone.dismiss(call.id)}>Keyinroq</Button>
          </div>
        </div>
      )}
    </div>
  );
}
