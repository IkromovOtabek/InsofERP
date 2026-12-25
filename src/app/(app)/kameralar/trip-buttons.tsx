"use client";

import { useEffect, useRef, useState } from "react";
import { Play, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { ArchivePlayer } from "./archive";

type Spot = { label: string; at: number; cams: { id: string; name: string }[] };

export function TripVideoButtons({ spots }: { spots: Spot[] }) {
  const [open, setOpen] = useState<Spot | null>(null);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {spots.map((s) => <Button key={s.label} type="button" variant="secondary" onClick={() => setOpen(s)}><Play className="size-4" />{s.label} · <span className="tabular">{dateTime(new Date(s.at))}</span></Button>)}
      </div>
      {open && <VideoDialog spot={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function VideoDialog({ spot, onClose }: { spot: Spot; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-label={spot.label}
      className="m-auto w-[min(72rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/70">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="truncate font-semibold text-slate-900">{spot.label}</h2>
        <IconButton icon={X} label="Yopish" onClick={onClose} />
      </div>
      <ArchivePlayer cams={spot.cams} at={spot.at - 60_000} />
    </dialog>
  );
}
