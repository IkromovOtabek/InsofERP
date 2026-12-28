"use client";

import { useEffect, useRef, useState } from "react";
import { Cctv, VideoOff } from "lucide-react";
import { Badge, Callout } from "@/components/ui";
import { cn } from "@/lib/utils";
import { LiveDialog } from "./live-dialog";
import { useCameraStatus } from "./status";
import type { Cam, CamCaps } from "./types";

export function CameraGrid({ cams, caps }: { cams: Cam[]; caps: CamCaps }) {
  const ids = cams.map((c) => c.id).join();
  const [open, setOpen] = useState<Cam | null>(null);
  const list = useRef<HTMLUListElement>(null);
  /** Hozir ekranda turgan kameralar — surat faqat shular uchun so'raladi */
  const seen = useRef(new Set<string>());
  // Jonli video ochiq turganda orqadagi suratlar kerak emas — zavod interneti videoga qolsin
  const { status, failed, agentDown, refresh } = useCameraStatus(() => (open ? [] : [...seen.current]));

  useEffect(() => {
    const onScreen = seen.current;
    const watch = new IntersectionObserver((entries) => {
      let added = false;
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.cam!;
        if (!e.isIntersecting) onScreen.delete(id);
        else if (!onScreen.has(id)) { onScreen.add(id); added = true; }
      }
      // Yangi ko'ringan kamera keyingi navbatni kutmasin (aylantirish tugagach bitta so'rov)
      if (added) refresh.now(200);
    }, { rootMargin: "150px" });
    for (const li of list.current?.children ?? []) watch.observe(li);
    return () => { watch.disconnect(); onScreen.clear(); };
  }, [ids, refresh]);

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
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-slate-900">{c.name}</span>
                    {(c.site || c.location) && <span className="block truncate text-xs text-slate-500">{[c.site, c.location].filter(Boolean).join(" · ")}</span>}
                  </span>
                  {off ? <Badge color="red">Aloqa yo&apos;q</Badge> : st?.shot ? <Badge color="green">Ishlayapti</Badge> : <Badge>Kutilmoqda</Badge>}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {open && <LiveDialog cam={open} shot={status[open.id]?.shot ?? null} caps={caps} onClose={() => setOpen(null)} />}
    </>
  );
}
