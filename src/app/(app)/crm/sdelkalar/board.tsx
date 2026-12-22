"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { AlarmClock, CalendarClock, CheckSquare, CircleDashed, ListTodo, ThumbsDown, Trash2, Trophy, X } from "lucide-react";
import { Button, FormError, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { moneyShort } from "@/lib/format";
import { tzDateTime } from "@/lib/crm/dates";
import { formatPhone } from "@/lib/phone";
import type { BoardColumn, BoardDeal } from "@/lib/crm/deals";
import { moveDealAction } from "./actions";
import { bulkDealsAction, bulkDeleteDealsAction, bulkTaskAction } from "../bulk-actions";
import { BulkTaskDialog } from "../bulk-ui";

const TOP: Record<string, string> = {
  slate: "border-t-slate-400", blue: "border-t-blue-500", violet: "border-t-violet-500", amber: "border-t-amber-500", green: "border-t-emerald-500", red: "border-t-red-500",
};

/**
 * Kanban doska: karta sichqoncha bilan sudraladi (telefonda — kartadagi bosqich tanlovi orqali, sdelka sahifasida).
 * Pastki «Muvaffaqiyatli» / «Rad etildi» zonalariga tashlansa sdelka yopiladi; rad — sababi so'raladi.
 */
export function DealBoard({ columns, canMove, reasons, wonStageId, lostStageId, canTask, manager, users, myId, canDelete = false }: {
  pipelineId: string; columns: BoardColumn[]; canMove: boolean; reasons: { id: string; label: string }[];
  wonStageId: string | null; lostStageId: string | null;
  canTask: boolean; manager: boolean; users: { id: string; label: string }[]; myId: string; canDelete?: boolean;
}) {
  const router = useRouter();
  const [cols, setCols] = useState(columns);
  useEffect(() => setCols(columns), [columns]);
  const [drag, setDrag] = useState<BoardDeal | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [lost, setLost] = useState<BoardDeal | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Belgilash (amoCRM kabi): kartadagi katakcha → pastda amallar paneli
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<"task" | "lost" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const toggle = (id: string) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const colAll = (c: BoardColumn) => c.deals.length > 0 && c.deals.every((d) => sel.has(d.id));
  const toggleCol = (c: BoardColumn) => setSel((x) => { const n = new Set(x); const on = colAll(c); for (const d of c.deals) if (on) n.delete(d.id); else n.add(d.id); return n; });
  const bulk = (fn: () => Promise<{ error?: string; note?: string } | undefined | void>) => start(async () => {
    setErr(null);
    const r = await fn();
    if (r && "error" in r && r.error) { setErr(r.error); return; }
    setNote((r && "note" in r && r.note) || "Saqlandi"); setSel(new Set()); setTimeout(() => setNote(null), 6000);
    router.refresh();
  });
  const ids = () => [...sel];

  const move = (d: BoardDeal, to: string, loss?: { reasonId: string; note?: string }) => start(async () => {
    setErr(null);
    const closing = to === wonStageId || to === lostStageId;
    // Optimistik: kartani yangi ustunga (yopilsa — doskadan olib tashlash)
    setCols((cs) => cs.map((c) => {
      if (c.id === d.stageId) return { ...c, count: c.count - 1, sum: c.sum - d.amount, deals: c.deals.filter((x) => x.id !== d.id) };
      if (c.id === to && !closing) return { ...c, count: c.count + 1, sum: c.sum + d.amount, deals: [{ ...d, stageId: to, days: 0 }, ...c.deals] };
      return c;
    }));
    const r = await moveDealAction(d.id, d.stageId, to, loss);
    if (r?.error) { setErr(r.error); setCols(columns); }
    router.refresh();
  });

  const drop = (to: string) => {
    const d = drag;
    setDrag(null); setOver(null);
    if (!d || d.stageId === to) return;
    if (to === lostStageId) { setLost(d); return; }
    move(d, to);
  };
  const zone = (id: string) => ({
    onDragOver: (e: React.DragEvent) => { if (drag) { e.preventDefault(); setOver(id); } },
    onDragLeave: () => setOver((o) => (o === id ? null : o)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); drop(id); },
  });

  return (
    <>
      {err && <div className="mb-2"><FormError error={err} /></div>}
      {note && <div role="status" className="mb-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{note}</div>}
      <div className={cn("flex gap-3 overflow-x-auto pb-3", pending && "opacity-90")}>
        {cols.map((c) => (
          <section key={c.id} aria-label={c.name} {...zone(c.id)}
            className={cn("flex w-72 shrink-0 flex-col rounded-xl border border-t-4 border-slate-200 bg-slate-50/70", TOP[c.color] ?? TOP.slate, over === c.id && "ring-2 ring-slate-400")}>
            <header className="px-3 pb-2 pt-2.5">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-slate-800">
                {c.deals.length > 0 && <input type="checkbox" aria-label={`Ustundagilarni belgilash: ${c.name}`} checked={colAll(c)} onChange={() => toggleCol(c)} className="h-3.5 w-3.5 shrink-0 accent-slate-900" />}
                {c.kind === "UNSORTED" && <CircleDashed size={14} className="text-slate-400" />}
                <span className="truncate">{c.name}</span>
              </div>
              <div className="mt-0.5 text-[12px] tabular text-slate-500">{c.count} ta · {moneyShort(c.sum)} so&apos;m</div>
            </header>
            <ol className="grid max-h-[calc(100vh-17rem)] min-h-24 content-start gap-2 overflow-y-auto px-2 pb-2">
              {c.deals.map((d) => (
                <li key={d.id} draggable={canMove} onDragStart={() => setDrag(d)} onDragEnd={() => { setDrag(null); setOver(null); }}
                  className={cn("rounded-lg border bg-white p-2.5 shadow-sm", sel.has(d.id) ? "border-blue-400 ring-1 ring-blue-300" : "border-slate-200", canMove && "cursor-grab active:cursor-grabbing", drag?.id === d.id && "opacity-40")}>
                  <div className="flex items-start justify-between gap-2 text-[12px] text-slate-600">
                    <label className="flex min-w-0 items-center gap-1.5">
                      <input type="checkbox" aria-label={`Belgilash: ${d.name}`} checked={sel.has(d.id)} onChange={() => toggle(d.id)} className="h-3.5 w-3.5 shrink-0 accent-slate-900" />
                      <span className="truncate">{d.customer}</span>
                    </label>
                    <span className="shrink-0 tabular text-slate-400">{tzDateTime(d.updatedAt)}</span>
                  </div>
                  <Link href={`/crm/sdelkalar/${d.id}`} prefetch={false} className="mt-0.5 block text-sm font-medium text-blue-700 hover:underline">{d.name}</Link>
                  {d.phone && <div className="text-[12px] tabular text-slate-600">{formatPhone(d.phone)}</div>}
                  {d.tags.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {d.tags.map((t) => <span key={t} className="rounded border border-violet-200 bg-violet-50 px-1.5 py-px text-[11px] text-violet-800">{t}</span>)}
                    </div>
                  )}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-slate-500">
                    {d.amount > 0 && <span className="font-semibold tabular text-slate-800">{moneyShort(d.amount)}</span>}
                    {d.product && <span>{d.product}</span>}
                    {d.owner && <span className="truncate">{d.owner}</span>}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px]">
                    {d.nextTaskAt ? (
                      <span className={cn("inline-flex items-center gap-1", d.lateTask ? "font-medium text-red-600" : "text-slate-500")}>
                        {d.lateTask ? <AlarmClock size={12} /> : <CalendarClock size={12} />} {tzDateTime(d.nextTaskAt)}
                      </span>
                    ) : <span className="text-amber-700">Vazifa yo&apos;q</span>}
                    <span className="tabular text-slate-400">{d.days} kun</span>
                  </div>
                </li>
              ))}
              {c.count > c.deals.length && <li className="py-1 text-center text-[12px] text-slate-500">yana {c.count - c.deals.length} ta — qidiruvdan toping</li>}
            </ol>
          </section>
        ))}
      </div>

      {canMove && drag && (
        <div className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-2 gap-3 border-t border-slate-200 bg-white/95 p-3 backdrop-blur">
          {wonStageId && (
            <div {...zone(wonStageId)} className={cn("flex h-16 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-emerald-300 text-sm font-semibold text-emerald-700", over === wonStageId && "bg-emerald-50")}>
              <Trophy size={18} /> Muvaffaqiyatli
            </div>
          )}
          {lostStageId && (
            <div {...zone(lostStageId)} className={cn("flex h-16 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-red-300 text-sm font-semibold text-red-700", over === lostStageId && "bg-red-50")}>
              <ThumbsDown size={18} /> Rad etildi
            </div>
          )}
        </div>
      )}

      {sel.size > 0 && !drag && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-blue-200 bg-white/95 px-3 py-2.5 shadow-lg backdrop-blur lg:left-[var(--sb-w)]">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900"><CheckSquare size={16} /> {sel.size} ta tanlandi</span>
            {canTask && <Button type="button" size="sm" disabled={pending} onClick={() => setDialog("task")}><ListTodo size={14} /> Vazifa qo&apos;yish</Button>}
            {canMove && (
              <>
                <Select aria-label="Bosqichga o'tkazish" value="" disabled={pending} className="h-9 w-auto"
                  onChange={(e) => { const v = e.target.value; if (v) bulk(() => bulkDealsAction(ids(), { stageId: v })); }}>
                  <option value="">Bosqichga o&apos;tkazish…</option>
                  {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
                {wonStageId && <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => bulk(() => bulkDealsAction(ids(), { close: "won" }))}><Trophy size={14} /> Muvaffaqiyatli</Button>}
                {lostStageId && <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setDialog("lost")}><ThumbsDown size={14} /> Rad etildi</Button>}
              </>
            )}
            {manager && canMove && (
              <Select aria-label="Mas'ulni almashtirish" value="" disabled={pending} className="h-9 w-auto"
                onChange={(e) => { const v = e.target.value; if (v) bulk(() => bulkDealsAction(ids(), { ownerId: v === "-" ? null : v })); }}>
                <option value="">Mas&apos;ulni almashtirish…</option>
                <option value="-">— mas&apos;ulsiz</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
              </Select>
            )}
            {canDelete && (
              <Button type="button" size="sm" variant="secondary" disabled={pending} className="text-red-600"
                onClick={() => { if (confirm(`${sel.size} ta sdelka butunlay o'chirilsinmi? Vazifa va izohlari mijozda qoladi.`)) bulk(() => bulkDeleteDealsAction(ids())); }}>
                <Trash2 size={14} /> O&apos;chirish
              </Button>
            )}
            <button type="button" onClick={() => setSel(new Set())} className="ml-auto inline-flex h-9 items-center gap-1 rounded-lg px-2 font-medium text-slate-500 hover:bg-slate-100"><X size={15} /> Bekor qilish</button>
          </div>
        </div>
      )}

      {dialog === "task" && (
        <BulkTaskDialog count={sel.size} manager={manager} users={users} myId={myId} onClose={() => setDialog(null)}
          onSave={async (input) => {
            const r = await bulkTaskAction({ dealIds: ids() }, input);
            if (!r?.error) { setNote(r?.note ?? "Saqlandi"); setSel(new Set()); setTimeout(() => setNote(null), 6000); router.refresh(); }
            return r;
          }} />
      )}
      {dialog === "lost" && (
        <LossDialog deal={{ name: `${sel.size} ta sdelka` }} reasons={reasons} onClose={() => setDialog(null)}
          onSave={(reasonId, n) => { setDialog(null); bulk(() => bulkDealsAction(ids(), { close: "lost", reasonId, note: n })); }} />
      )}

      {lost && lostStageId && (
        <LossDialog deal={lost} reasons={reasons} onClose={() => setLost(null)}
          onSave={(reasonId, note) => { const d = lost; setLost(null); move(d, lostStageId, { reasonId, note }); }} />
      )}
    </>
  );
}

/** Rad sababi oynasi (doska va sdelka sahifasi uchun) */
export function LossDialog({ deal, reasons, onClose, onSave, error }: {
  deal: { name: string }; reasons: { id: string; label: string }[]; onClose: () => void; onSave: (reasonId: string, note: string) => void; error?: string | null;
}) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Rad sababi" onMouseDown={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <h2 className="text-base font-semibold text-slate-900">Sdelkani yopish: rad etildi</h2>
        <p className="mt-1 text-sm text-slate-600">{deal.name}</p>
        <div className="mt-4 grid gap-3">
          <Select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Rad sababi" autoFocus>
            <option value="">— rad sababini tanlang —</option>
            {reasons.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Izoh (ixtiyoriy)" aria-label="Izoh" className="min-h-16" />
          <FormError error={error ?? undefined} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>Bekor qilish</Button>
            <Button type="button" variant="danger" size="sm" disabled={!reason} onClick={() => onSave(reason, note)}>Yopish</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
