"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ThumbsDown, Trash2, Trophy } from "lucide-react";
import { Button, FormError, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { LossDialog } from "../board";
import { changePipelineAction, closeDealAction, moveDealAction } from "../actions";
import { bulkDeleteDealsAction } from "../../bulk-actions";

type Stage = { id: string; name: string; kind: string };

/** Bosqich chizig'i: bosqich bosilsa — o'sha bosqichga; «Muvaffaqiyatli» / «Rad etildi» — yopish; voronkani almashtirish */
export function StageBar({ dealId, name, stageId, stages, canMove, reasons, pipelines, pipelineId }: {
  dealId: string; name: string; stageId: string; stages: Stage[]; canMove: boolean; reasons: { id: string; label: string }[];
  pipelines: { id: string; name: string }[]; pipelineId: string;
}) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ error?: string } | undefined | void>) => start(async () => {
    const r = await fn();
    setErr((r && "error" in r && r.error) || null);
    router.refresh();
  });
  const open = stages.filter((s) => s.kind !== "WON" && s.kind !== "LOST");
  const cur = stages.find((s) => s.id === stageId);
  const idx = open.findIndex((s) => s.id === stageId);
  const closed = cur?.kind === "WON" || cur?.kind === "LOST";
  return (
    <div className="grid gap-3">
      <div className="flex gap-1 overflow-x-auto" role="group" aria-label="Bosqich">
        {open.map((s, i) => (
          <button key={s.id} type="button" disabled={!canMove || pending || s.id === stageId} title={s.name}
            onClick={() => run(() => moveDealAction(dealId, stageId, s.id))}
            className={cn("min-w-24 flex-1 truncate rounded-md px-2 py-2 text-[12px] font-medium transition",
              s.id === stageId ? "bg-slate-900 text-white" : !closed && i < idx ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600",
              canMove && s.id !== stageId && "hover:bg-slate-200")}>
            {s.name}
          </button>
        ))}
      </div>
      {canMove && (
        <div className="flex flex-wrap items-center gap-2">
          {cur?.kind !== "WON" && <Button type="button" size="sm" disabled={pending} onClick={() => run(() => closeDealAction(dealId, true))} className="bg-emerald-600 hover:bg-emerald-700"><Trophy size={14} /> Muvaffaqiyatli</Button>}
          {cur?.kind !== "LOST" && <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setLost(true)}><ThumbsDown size={14} /> Rad etildi</Button>}
          {pipelines.length > 1 && (
            <Select aria-label="Voronka" value={pipelineId} disabled={pending} className="ml-auto h-9 w-auto"
              onChange={(e) => { const v = e.target.value; run(() => changePipelineAction(dealId, v)); }}>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}
        </div>
      )}
      <FormError error={err ?? undefined} />
      {lost && <LossDialog deal={{ name }} reasons={reasons} onClose={() => setLost(false)}
        onSave={(reasonId, note) => { setLost(false); run(() => closeDealAction(dealId, false, reasonId, note)); }} />}
    </div>
  );
}

/** Sdelkani o'chirish (tasdiq bilan) — o'chgach voronka doskasiga qaytadi */
export function DeleteDeal({ dealId, name, backHref }: { dealId: string; name: string; backHref: string }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="inline-flex flex-col items-end">
      <Button type="button" variant="secondary" size="sm" disabled={pending} className="text-red-600"
        onClick={() => {
          if (!confirm(`«${name}» sdelkasi butunlay o'chirilsinmi? Vazifa va izohlari mijozda qoladi.`)) return;
          start(async () => {
            const r = await bulkDeleteDealsAction([dealId]);
            if (r?.error) setErr(r.error); else router.replace(backHref);
          });
        }}>
        <Trash2 size={14} /> {pending ? "O'chirilmoqda…" : "O'chirish"}
      </Button>
      <FormError error={err ?? undefined} />
    </div>
  );
}
