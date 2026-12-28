"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Camera, ChevronLeft, ChevronRight, Expand, GripVertical, Maximize, Minimize, VideoOff } from "lucide-react";
import { Callout, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { darkBtn, LiveBadge, type LiveState } from "./badge";
import { LiveDialog } from "./live-dialog";
import { savePrefs, useWallPrefs } from "./prefs";
import { snapshot } from "./save";
import { useCameraStatus } from "./status";
import type { Cam, CamCaps, CamStatus } from "./types";
import { WallClient } from "./wall-client";

const SIZES = [1, 4, 9, 16] as const;
const COLS = { 1: "grid-cols-1", 4: "grid-cols-1 sm:grid-cols-2", 9: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3", 16: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" };
const NO_SITE = "-";

/** Jonli devor: 1/4/9/16 katak, bitta so'rovdan (`wall-client.ts`). Katak bosilsa — tiniq oqim alohida oynada, devor shu payt to'xtaydi. */
export function LiveWall({ cams, caps }: { cams: Cam[]; caps: CamCaps }) {
  const prefs = useWallPrefs();
  const [site, setSite] = useState("");
  const [place, setPlace] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Cam | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  /** Joy almashtirish: tanlangan birinchi kamera */
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [visible, setVisible] = useState<string[]>([]);
  const [hidden, setHidden] = useState(false);
  const [client, setClient] = useState<WallClient | null>(null);
  const stage = useRef<HTMLDivElement>(null), grid = useRef<HTMLUListElement>(null);

  // Tartib: saqlangan ro'yxat, keyin yangi kameralar o'z tartibida
  const rank = new Map(prefs.order.map((id, i) => [id, i]));
  const all = [...cams].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
  const inSite = site ? all.filter((c) => (c.siteId ?? NO_SITE) === site) : all;
  const places = [...new Set(inSite.map((c) => c.location).filter((x): x is string => !!x))].sort();
  const list = place && places.includes(place) ? inSite.filter((c) => c.location === place) : inSite;
  const pages = Math.max(1, Math.ceil(list.length / prefs.size)), at = Math.min(page, pages - 1);
  const shown = list.slice(at * prefs.size, (at + 1) * prefs.size);
  const ids = shown.map((c) => c.id).join();
  const sites = [...new Map(cams.map((c) => [c.siteId ?? NO_SITE, c.site ?? "Obyektsiz"])).entries()];

  // Faqat aloqa holati: suratlar so'ralmaydi, tasvir devor oqimining o'zidan keladi
  const { status, failed, agentDown } = useCameraStatus(() => []);

  useEffect(() => {
    const c = new WallClient(setError);
    setClient(c);
    return () => c.destroy();
  }, []);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    const onFull = () => setFull(!!document.fullscreenElement && document.fullscreenElement === stage.current);
    on();
    document.addEventListener("visibilitychange", on);
    document.addEventListener("fullscreenchange", onFull);
    return () => { document.removeEventListener("visibilitychange", on); document.removeEventListener("fullscreenchange", onFull); };
  }, []);
  // Ekrandan chiqib ketgan kataklar (telefonda bitta ustun) uzatilmaydi
  useEffect(() => {
    const seen = new Set<string>();
    const watch = new IntersectionObserver((entries) => {
      for (const e of entries) { const id = (e.target as HTMLElement).dataset.cam!; if (e.isIntersecting) seen.add(id); else seen.delete(id); }
      setVisible([...seen]);
    }, { rootMargin: "100px" });
    for (const li of grid.current?.children ?? []) watch.observe(li);
    return () => watch.disconnect();
  }, [ids]);
  useEffect(() => {
    const now = new Set(ids.split(","));
    client?.want(hidden || open ? [] : visible.filter((id) => now.has(id)));
  }, [client, ids, visible, hidden, open]);
  useEffect(() => {
    if (!picked) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setPicked(null); setSaid("Bekor qilindi"); } };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [picked]);

  const swap = (a: string, b: string) => {
    setPicked(null);
    if (a === b) return setSaid("");
    const order = all.map((c) => c.id), i = order.indexOf(a), j = order.indexOf(b);
    if (i < 0 || j < 0) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    savePrefs({ ...prefs, order });
    setSaid(`${all[i]!.name} va ${all[j]!.name} joyi almashdi`);
  };
  const pick = (c: Cam) => { if (picked) swap(picked, c.id); else { setPicked(c.id); setSaid(`${c.name} tanlandi — qaysi kamera bilan almashtirishni bosing`); } };
  const toggleFull = () => {
    if (full) void document.exitFullscreen();
    else if (stage.current?.requestFullscreen) stage.current.requestFullscreen().catch(() => setSaid("To'liq ekran ochilmadi"));
    else setSaid("Bu brauzer to'liq ekranni ochmaydi");
  };

  return (
    <>
      {failed && <Callout tone="warning">Holatni yangilab bo&apos;lmadi — internet aloqasini tekshiring.</Callout>}
      {!failed && agentDown && <Callout tone="warning" title="Zavoddagi dastur bilan aloqa yo'q">Kamera dasturi o&apos;rnatilgan kompyuter yoniq va internetga ulanganini tekshiring.</Callout>}
      <div ref={stage} data-nav="off" className={cn("bg-neutral-950 p-2 text-neutral-100", full ? "flex flex-col" : "rounded-(--radius-card)")}>
        <div className="flex flex-wrap items-center gap-2 px-1 pb-2">
          <div className="flex" role="group" aria-label="Katak soni">
            {SIZES.map((n) => <button key={n} type="button" aria-pressed={prefs.size === n} aria-label={`${n} ta katak`} onClick={() => { savePrefs({ ...prefs, size: n }); setPage(0); }} className={cn(darkBtn, "tabular")}>{n}</button>)}
          </div>
          {sites.length > 1 && (
            <Select aria-label="Obyekt" value={site} onChange={(e) => { setSite(e.target.value); setPlace(""); setPage(0); }} className="w-44">
              <option value="">Hamma obyekt</option>{sites.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          )}
          {places.length > 1 && (
            <Select aria-label="Joylashuvi" value={place} onChange={(e) => { setPlace(e.target.value); setPage(0); }} className="w-44">
              <option value="">Hamma joy</option>{places.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          )}
          <div className="ml-auto flex items-center gap-1">
            {pages > 1 && (
              <div className="flex items-center" role="group" aria-label="Sahifalar">
                <button type="button" aria-label="Oldingi kameralar" className={darkBtn} disabled={at === 0} onClick={() => setPage(at - 1)}><ChevronLeft className="size-5" /></button>
                <span className="text-sm tabular text-neutral-300">{at + 1} / {pages}</span>
                <button type="button" aria-label="Keyingi kameralar" className={darkBtn} disabled={at === pages - 1} onClick={() => setPage(at + 1)}><ChevronRight className="size-5" /></button>
              </div>
            )}
            <button type="button" className={darkBtn} onClick={toggleFull}>
              {full ? <Minimize className="size-4" /> : <Maximize className="size-4" />}<span className="max-sm:sr-only">{full ? "Kichraytirish" : "To'liq ekran"}</span>
            </button>
          </div>
        </div>
        {error && <p role="alert" className="mb-2 rounded-lg bg-amber-500/15 px-3 py-2 text-sm text-amber-200">{error}</p>}
        <p role="status" className={cn("px-1 text-sm text-neutral-300", said && "pb-2")}>{said}</p>
        <ul ref={grid} className={cn("grid gap-1.5", COLS[prefs.size], full && "min-h-0 flex-1 auto-rows-fr overflow-y-auto")}>
          {shown.map((c) => (
            <Tile key={c.id} cam={c} client={client} status={status[c.id]} full={full} single={prefs.size === 1} picked={picked} movable={list.length > 1}
              onOpen={() => (picked ? swap(picked, c.id) : setOpen(c))} onPick={() => pick(c)} onDrop={(id) => swap(id, c.id)} onNote={setSaid} />
          ))}
        </ul>
        {list.length === 0 && <p className="py-16 text-center text-sm text-neutral-400">Bu tanlov bo&apos;yicha kamera yo&apos;q</p>}
        {open && <LiveDialog cam={open} shot={status[open.id]?.shot ?? null} caps={caps} sharp onClose={() => setOpen(null)} />}
      </div>
    </>
  );
}

const DRAG = "application/x-insof-kamera";

function Tile({ cam, client, status, full, single, picked, movable, onOpen, onPick, onDrop, onNote }: {
  cam: Cam; client: WallClient | null; status?: CamStatus; full: boolean; single: boolean; picked: string | null; movable: boolean;
  onOpen: () => void; onPick: () => void; onDrop: (id: string) => void; onNote: (text: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null), still = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState<{ state: LiveState; note?: string }>({ state: "wait" });
  const [target, setTarget] = useState(false);
  useEffect(() => client?.attach(cam.id, video.current!, still.current!, (state, note) => setLive({ state, note })), [client, cam.id]);

  const online = status ? status.online : cam.online;
  const state: LiveState = live.state !== "live" && online === false ? "off" : live.state;
  return (
    <li data-cam={cam.id} draggable={movable}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG, cam.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={(e) => { if (!e.dataTransfer.types.includes(DRAG)) return; e.preventDefault(); setTarget(true); }}
      onDragLeave={() => setTarget(false)}
      onDrop={(e) => { setTarget(false); const id = e.dataTransfer.getData(DRAG); if (id) { e.preventDefault(); onDrop(id); } }}
      className={cn("group relative overflow-hidden rounded-lg bg-neutral-900", full ? "min-h-40" : cn("aspect-video", single && "max-h-[75vh] w-full"), (target || picked === cam.id) && "outline-2 -outline-offset-2 outline-brand-500")}>
      {/* Pastda oxirgi kadr, ustida video: qayta ulanishda katak qora bo'lib qolmaydi */}
      <canvas ref={still} width={0} height={0} aria-hidden className={cn("absolute inset-0 size-full object-contain", state !== "live" && "opacity-50")} />
      <video ref={video} muted playsInline autoPlay disablePictureInPicture className="absolute inset-0 size-full object-contain" />
      {state !== "live" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-neutral-300">
          {state === "wait" && <span aria-hidden className="absolute inset-0 animate-pulse bg-neutral-800/60 motion-reduce:animate-none" />}
          {state === "off" && <VideoOff className="size-7 text-neutral-500" />}
          {live.note && state !== "wait" && <p className="relative line-clamp-3">{live.note}</p>}
        </div>
      )}
      {/* Butun katak sichqoncha/barmoq bilan bosiladi; klaviatura uchun pastdagi tugma (tugma bo'lsa Firefox sudrashni boshlamaydi) */}
      <div onClick={onOpen} className="absolute inset-0 cursor-pointer" />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-1.5">
        <span className="flex min-w-0 items-center gap-1 rounded-md bg-black/70 px-2 py-1 text-xs font-medium text-white">
          {movable && <GripVertical aria-hidden className="size-3.5 shrink-0 text-neutral-400 pointer-coarse:hidden" />}<span className="truncate">{cam.name}</span>
        </span>
        <LiveBadge state={state} />
      </div>
      <div className="absolute bottom-1.5 right-1.5 flex rounded-lg bg-black/70 transition-opacity motion-reduce:transition-none pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
        <button type="button" className={darkBtn} aria-label={picked && picked !== cam.id ? `${cam.name} bilan almashtirish` : `${cam.name} — kattalashtirish`} title="Kattalashtirish" onClick={onOpen}><Expand className="size-4" /></button>
        <button type="button" className={darkBtn} aria-label={`${cam.name} — surat olish`} title="Surat olish" onClick={async () => { onNote((await snapshot(video.current, cam.name, Date.now())) ? "Surat yuklab olindi" : "Hali tasvir kelmadi"); }}><Camera className="size-4" /></button>
        {movable && <button type="button" className={darkBtn} aria-label={`${cam.name} — joyini almashtirish`} title="Joyini almashtirish" aria-pressed={picked === cam.id} onClick={onPick}><ArrowLeftRight className="size-4" /></button>}
      </div>
    </li>
  );
}
