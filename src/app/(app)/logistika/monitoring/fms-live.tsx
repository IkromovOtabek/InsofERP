"use client";

import { useEffect, useMemo, useState } from "react";
import { Satellite } from "lucide-react";
import { Badge, Card, CardHeader } from "@/components/ui";
import { PlateNo, plateHtml } from "@/components/ui/plate";
import type { FmsLivePoint } from "@/lib/fms";
import { LiveMap, type MapTrip } from "../../trips/live-map";

const POLL_MS = 15_000;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ageMin = (iso: string | null) => (iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)) : null);
function ago(m: number | null) {
  if (m == null) return "—";
  if (m < 1) return "hozir";
  if (m < 60) return `${m} daq oldin`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} soat oldin` : `${Math.floor(h / 24)} kun oldin`;
}

/** FMS GPS-trekerlari (mashinaga o'rnatilgan qurilma) — jonli xarita va ro'yxat. Manba: `/api/fms/positions`. */
export function FmsLive({ silentMin }: { silentMin: number }) {
  const [points, setPoints] = useState<FmsLivePoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/fms/positions", { cache: "no-store" });
        const j = (await res.json()) as { points?: FmsLivePoint[] };
        if (!alive) return;
        setPoints(j.points ?? []);
        setError(res.ok ? null : "FMS joylashuvini olib bo'lmadi");
      } catch {
        if (alive) setError("FMS joylashuvini olib bo'lmadi");
      }
    };
    void tick();
    const id = setInterval(tick, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const marks: MapTrip[] = useMemo(() => (points ?? []).map((p) => {
    const label = p.vehiclePlate ?? p.plate ?? p.name;
    return {
      ref: p.imei, lat: p.lat, lng: p.lng, label: plateHtml(label) ?? esc(label),
      popup: `<b>${plateHtml(label) ?? esc(label)}</b><br/>${esc(p.name)}<br/>Tezlik: ${p.speedKmh ?? "—"} km/s<br/>Signal: ${ago(ageMin(p.fixAt))}`,
    };
  }), [points]);

  return (
    <Card padded={false} className="mt-5">
      <div className="px-5 pt-5"><CardHeader title="FMS GPS qurilmalar" icon={Satellite} info="Mashinaga o'rnatilgan FMS trekerlari, 15 soniyada yangilanadi. Qurilmalarni ulash — Logistika → GPS integratsiya" /></div>
      <div className="grid gap-0 lg:grid-cols-[1fr_20rem]">
        <div className="h-[420px]"><LiveMap trips={marks} track={null} focus={focus} onSelect={setFocus} /></div>
        <div className="max-h-[420px] overflow-y-auto border-t border-slate-100 lg:border-l lg:border-t-0">
          {points === null && <p className="p-4 text-sm text-slate-500">Yuklanmoqda…</p>}
          {points?.length === 0 && <p className="p-4 text-sm text-slate-500">Koordinatasi bor qurilma yo&apos;q</p>}
          {error && <p className="px-4 pt-3 text-xs text-amber-700">{error}</p>}
          <ul className="divide-y divide-slate-100">
            {points?.map((p) => {
              const m = ageMin(p.fixAt);
              return (
                <li key={p.imei}>
                  <button type="button" onClick={() => setFocus(p.imei)} className={`flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-slate-50 ${focus === p.imei ? "bg-slate-50" : ""}`}>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium tabular"><PlateNo plate={p.vehiclePlate ?? p.plate ?? p.name} /></span>
                      <span className="block truncate text-xs text-slate-500">{p.name} · {p.speedKmh ?? 0} km/s</span>
                    </span>
                    <Badge color={m != null && m < silentMin ? "green" : "red"}>{ago(m)}</Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Card>
  );
}
