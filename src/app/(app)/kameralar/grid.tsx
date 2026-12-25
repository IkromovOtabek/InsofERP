"use client";

import { useEffect, useRef, useState } from "react";
import { Cctv, History, Radio, VideoOff, X } from "lucide-react";
import { Badge, Button, Callout, IconButton } from "@/components/ui";
import { cn } from "@/lib/utils";
import { ArchivePlayer } from "./archive";
import { LivePlayer } from "./player";

type Cam = { id: string; name: string; online: boolean | null };
type Status = { id: string; online: boolean | null; shot: number | null; agent: boolean };

const EVERY_MS = 5_000;

export function CameraGrid({ cams }: { cams: Cam[] }) {
  const ids = cams.map((c) => c.id).join();
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Cam | null>(null);
  const list = useRef<HTMLUListElement>(null);
  /** Hozir ekranda turgan kameralar — surat faqat shular uchun so'raladi */
  const seen = useRef(new Set<string>());
  const live = useRef(false);

  // Sahifa ko'rinib turgandagina so'raladi — shu so'rov to'xtasa, zavod ham surat yuborishni to'xtatadi
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const onScreen = seen.current;
    const shown = () => { if (!document.hidden) void tick(); };
    const tick = async () => {
      clearTimeout(timer);
      if (!document.hidden) {
        try {
          const r = await fetch(`/api/kamera/holat?k=${live.current ? "" : [...onScreen].join(",")}`, { cache: "no-store" });
          if (!r.ok) throw new Error();
          const list = (await r.json()) as Status[];
          if (stop) return;
          setStatus(Object.fromEntries(list.map((x) => [x.id, x])));
          setFailed(false);
        } catch { if (!stop) setFailed(true); }
      }
      if (!stop) timer = setTimeout(tick, EVERY_MS);
    };
    const watch = new IntersectionObserver((entries) => {
      let added = false;
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.cam!;
        if (!e.isIntersecting) onScreen.delete(id);
        else if (!onScreen.has(id)) { onScreen.add(id); added = true; }
      }
      // Yangi ko'ringan kamera keyingi navbatni kutmasin (aylantirish tugagach bitta so'rov)
      if (added) { clearTimeout(timer); timer = setTimeout(tick, 200); }
    }, { rootMargin: "150px" });
    for (const li of list.current?.children ?? []) watch.observe(li);
    document.addEventListener("visibilitychange", shown);
    return () => { stop = true; watch.disconnect(); onScreen.clear(); clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
  }, [ids]);
  // Jonli video ochiq turganda orqadagi suratlar kerak emas — zavod interneti videoga qolsin
  useEffect(() => { live.current = !!open; }, [open]);

  const known = Object.values(status);
  const agentDown = known.length > 0 && known.every((x) => !x.agent);
  return (
    <>
      {failed && <div className="mb-4"><Callout tone="warning">Holatni yangilab bo&apos;lmadi — internet aloqasini tekshiring.</Callout></div>}
      {!failed && agentDown && <div className="mb-4"><Callout tone="warning" title="Zavoddagi dastur bilan aloqa yo'q">Kamera dasturi o&apos;rnatilgan kompyuter yoniq va internetga ulanganini tekshiring.</Callout></div>}
      <ul ref={list} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {cams.map((c) => {
          const st = status[c.id];
          const off = (st ? st.online : c.online) === false;
          return (
            <li key={c.id} data-cam={c.id}>
              <button type="button" onClick={() => setOpen(c)} disabled={off}
                className="group block w-full overflow-hidden rounded-(--radius-card) border border-slate-200/70 bg-white text-left shadow-xs transition enabled:hover:border-slate-400 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-500/40">
                <div className="relative aspect-video bg-neutral-900">
                  {st?.shot
                    // eslint-disable-next-line @next/next/no-img-element -- jonli surat, optimizatsiya kerak emas
                    ? <img src={`/api/kamera/${c.id}/surat?t=${st.shot}`} alt={c.name} className={cn("size-full object-cover", off && "opacity-40")} />
                    : <span className="absolute inset-0 grid place-items-center text-neutral-500">{off ? <VideoOff className="size-8" /> : <Cctv className="size-8" />}</span>}
                </div>
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <span className="truncate text-sm font-semibold text-slate-900">{c.name}</span>
                  {off ? <Badge color="red">Aloqa yo&apos;q</Badge> : st?.shot ? <Badge color="green">Ishlayapti</Badge> : <Badge>Kutilmoqda</Badge>}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {open && <LiveDialog cam={open} shot={status[open.id]?.shot ?? null} onClose={() => setOpen(null)} />}
    </>
  );
}

function LiveDialog({ cam, shot, onClose }: { cam: Cam; shot: number | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [main, setMain] = useState(false);
  /** Ko'rinib turgan sifat: yangisi tayyor bo'lguncha eskisi o'ynab turadi */
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Yozuv rejimi: qaysi paytdan (null — jonli) */
  const [archive, setArchive] = useState<number | null>(null);
  const [poster] = useState(() => (shot ? `/api/kamera/${cam.id}/surat?t=${shot}` : undefined));
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-label={cam.name}
      className="m-auto w-[min(72rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/70">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="truncate font-semibold text-slate-900">{cam.name}</h2>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setArchive((a) => (a ? null : Date.now() - 5 * 60_000))}>
            {archive ? <><Radio className="size-4" />Jonli</> : <><History className="size-4" />Yozuv</>}
          </Button>
          {!archive && <div className="flex rounded-xl border border-slate-200 p-0.5" role="group" aria-label="Video sifati">
            {([[false, "Tez"], [true, "Tiniq"]] as const).map(([v, label]) => (
              <button key={label} type="button" aria-pressed={main === v} onClick={() => { setMain(v); setFailed(false); }}
                className={cn("h-8 rounded-lg px-3 text-sm font-medium", main === v ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900")}>{label}</button>
            ))}
          </div>}
          <IconButton icon={X} label="Yopish" onClick={onClose} />
        </div>
      </div>
      {archive ? <ArchivePlayer cams={[cam]} at={archive} /> : <div className="relative aspect-video max-h-[80vh] w-full bg-black">
        {(main === shown ? [shown] : [shown, main]).map((q) => (
          <LivePlayer key={String(q)} id={cam.id} main={q} poster={poster} over={q !== shown}
            onReady={q === main ? () => setShown(q) : undefined}
            onFail={q !== shown ? () => { setMain(shown); setFailed(true); } : undefined} />
        ))}
        {failed && <p role="alert" className="absolute bottom-3 left-3 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white">Bu sifatda ochilmadi — oldingisi ko&apos;rsatilmoqda</p>}
      </div>}
    </dialog>
  );
}
