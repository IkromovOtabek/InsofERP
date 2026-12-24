"use client";

import { useEffect, useRef, useState } from "react";
import { Cctv, VideoOff, X } from "lucide-react";
import { Badge, Callout, IconButton } from "@/components/ui";
import { cn } from "@/lib/utils";
import { LivePlayer } from "./player";

type Cam = { id: string; name: string; online: boolean | null };
type Status = { id: string; online: boolean | null; shot: number | null; agent: boolean };

const EVERY_MS = 5_000;

export function CameraGrid({ cams }: { cams: Cam[] }) {
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Cam | null>(null);

  // Sahifa ko'rinib turgandagina so'raladi — shu so'rov to'xtasa, zavod ham surat yuborishni to'xtatadi
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const shown = () => { if (!document.hidden) void tick(); };
    const tick = async () => {
      clearTimeout(timer);
      if (!document.hidden) {
        try {
          const r = await fetch("/api/kamera/holat", { cache: "no-store" });
          if (!r.ok) throw new Error();
          const list = (await r.json()) as Status[];
          if (stop) return;
          setStatus(Object.fromEntries(list.map((x) => [x.id, x])));
          setFailed(false);
        } catch { if (!stop) setFailed(true); }
      }
      if (!stop) timer = setTimeout(tick, EVERY_MS);
    };
    void tick();
    document.addEventListener("visibilitychange", shown);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
  }, []);

  const known = Object.values(status);
  const agentDown = known.length > 0 && known.every((x) => !x.agent);
  return (
    <>
      {failed && <div className="mb-4"><Callout tone="warning">Holatni yangilab bo&apos;lmadi — internet aloqasini tekshiring.</Callout></div>}
      {!failed && agentDown && <div className="mb-4"><Callout tone="warning" title="Zavoddagi dastur bilan aloqa yo'q">Kamera dasturi o&apos;rnatilgan kompyuter yoniq va internetga ulanganini tekshiring.</Callout></div>}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {cams.map((c) => {
          const st = status[c.id];
          const off = (st ? st.online : c.online) === false;
          return (
            <li key={c.id}>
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
      {open && <LiveDialog cam={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function LiveDialog({ cam, onClose }: { cam: Cam; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [main, setMain] = useState(false);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-label={cam.name}
      className="m-auto w-[min(72rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/70">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="truncate font-semibold text-slate-900">{cam.name}</h2>
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-slate-200 p-0.5" role="group" aria-label="Video sifati">
            {([[false, "Tez"], [true, "Tiniq"]] as const).map(([v, label]) => (
              <button key={label} type="button" aria-pressed={main === v} onClick={() => setMain(v)}
                className={cn("h-8 rounded-lg px-3 text-sm font-medium", main === v ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900")}>{label}</button>
            ))}
          </div>
          <IconButton icon={X} label="Yopish" onClick={onClose} />
        </div>
      </div>
      <LivePlayer key={String(main)} id={cam.id} main={main} />
    </dialog>
  );
}
