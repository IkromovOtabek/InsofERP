"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, History, Maximize, Move, Radio, Volume2, VolumeX, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ArchivePlayer } from "./archive";
import { darkBtn } from "./badge";
import { LivePlayer } from "./player";
import { PtzPad } from "./ptz";
import { snapshot } from "./save";
import type { Cam, CamCaps } from "./types";

/** Bitta kamera katta oynada: jonli (tez/tiniq), ovoz, burish, surat, to'liq ekran va registratordagi yozuv. */
export function LiveDialog({ cam, shot, caps, sharp = false, onClose }: {
  cam: Cam; shot: number | null; caps: CamCaps;
  /** Darhol tiniq (asosiy) oqim: tez oqim ko'rinib turganda ustida ochiladi */
  sharp?: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null), stage = useRef<HTMLDivElement>(null), video = useRef<HTMLVideoElement>(null);
  const [main, setMain] = useState(sharp);
  /** Ko'rinib turgan sifat: yangisi tayyor bo'lguncha eskisi o'ynab turadi */
  const [shown, setShown] = useState(false);
  const [sound, setSound] = useState(false);
  const [ptz, setPtz] = useState(false);
  const [note, setNote] = useState("");
  /** Yozuv rejimi: qaysi paytdan (null — jonli) */
  const [archive, setArchive] = useState<number | null>(null);
  const [poster] = useState(() => (shot ? `/api/kamera/${cam.id}/surat?t=${shot}` : undefined));
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(""), 5_000); return () => clearTimeout(t); }, [note]);

  const noSound = cam.info.audio === false ? "Bu kamerada mikrofon yo'q yoki ovoz o'chirilgan" : cam.info.audio == null ? "Kamerada ovoz bor-yo'qligi aniqlanmagan" : null;
  const full = () => {
    if (document.fullscreenElement === stage.current) void document.exitFullscreen();
    else if (stage.current?.requestFullscreen) stage.current.requestFullscreen().catch(() => setNote("To'liq ekran ochilmadi"));
    else setNote("Bu brauzer to'liq ekranni ochmaydi");
  };
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-label={cam.name}
      className="m-auto w-[min(80rem,calc(100vw-1rem))] max-w-none overflow-y-auto rounded-2xl bg-neutral-950 p-0 text-neutral-100 shadow-xl modal-fon">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="min-w-0 pl-1">
          <h2 className="truncate font-semibold">{cam.name}</h2>
          {(cam.site || cam.location) && <p className="truncate text-xs text-neutral-400">{[cam.site, cam.location].filter(Boolean).join(" · ")}</p>}
        </div>
        <div className="flex items-center gap-1">
          {caps.archive && (
            <button type="button" className={darkBtn} onClick={() => { setSound(false); setPtz(false); setArchive((a) => (a ? null : Date.now() - 5 * 60_000)); }}>
              {archive ? <><Radio className="size-4" />Jonli</> : <><History className="size-4" />Yozuv</>}
            </button>
          )}
          <button type="button" aria-label="Yopish" title="Yopish" className={darkBtn} onClick={onClose}><X className="size-5" /></button>
        </div>
      </div>
      {archive ? <ArchivePlayer cams={[cam]} at={archive} canDownload={caps.download} /> : (
        <div ref={stage} className="flex flex-col bg-neutral-950">
          <div className="relative aspect-video max-h-[75vh] min-h-0 w-full bg-black in-[:fullscreen]:aspect-auto in-[:fullscreen]:max-h-none in-[:fullscreen]:flex-1">
            {(main === shown ? [shown] : [shown, main]).map((q) => (
              <LivePlayer key={String(q)} id={cam.id} main={q} poster={poster} over={q !== shown} sound={sound} videoRef={q === shown ? video : undefined}
                onSilent={() => { setSound(false); setNote("Kamera ovoz yubormayapti"); }}
                onReady={q === main ? () => setShown(q) : undefined}
                onFail={q !== shown ? () => { setMain(shown); setNote("Bu sifatda ochilmadi — oldingisi ko'rsatilmoqda"); } : undefined} />
            ))}
            {note && <p role="status" className="absolute bottom-3 right-3 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white">{note}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1 px-3 py-2">
            <div className="mr-1 flex" role="group" aria-label="Video sifati">
              {([[false, "Tez"], [true, "Tiniq"]] as const).map(([v, label]) => <button key={label} type="button" aria-pressed={main === v} onClick={() => setMain(v)} className={cn(darkBtn, "px-3")}>{label}</button>)}
            </div>
            <button type="button" className={darkBtn} disabled={!!noSound} aria-pressed={sound} title={noSound ?? undefined} onClick={() => setSound((v) => !v)}>
              {sound ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}Ovoz
            </button>
            <button type="button" className={darkBtn} onClick={async () => { if (!(await snapshot(video.current, cam.name, Date.now()))) setNote("Hali tasvir kelmadi"); }}><Camera className="size-4" />Surat</button>
            {caps.ptz && cam.info.ptz === true && <button type="button" className={darkBtn} aria-pressed={ptz} onClick={() => setPtz((v) => !v)}><Move className="size-4" />Burish</button>}
            <button type="button" className={darkBtn} onClick={full}><Maximize className="size-4" />To&apos;liq ekran</button>
            {noSound && <span className="px-1 text-xs text-neutral-400">{noSound}</span>}
            {ptz && <PtzPad id={cam.id} />}
          </div>
        </div>
      )}
    </dialog>
  );
}
