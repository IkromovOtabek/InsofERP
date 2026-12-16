"use client";

import { useCallback, useState } from "react";
import { Button } from "@/components/ui";
import { HardHat, History, Plus, Split, X } from "lucide-react";
import { YardMovesDialog, type YardMovesQuery } from "@/components/yard-moves-dialog";
import { fmtNum, numText } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BrigadeStockOpt } from "@/lib/brigade-stock-source";
import { brigadeMovesInfo } from "./brigade-source-actions";

/**
 * Zayavka qatoridagi «Brigadadan olish» belgisi — faqat dona mahsulot (plita, ustun, blok…) uchun. Belgilansa qatorga
 * «Brigada omboridan» ustuni chiqadi (`BrigadeSourceCell`). Brigada omborlarida bu mahsulot bo'lmasa — bosilmaydi.
 */
export function BrigadeSourceToggle({ checked, onChange, options, className }: { checked: boolean; onChange: (on: boolean) => void; options: BrigadeStockOpt[] | undefined; className?: string }) {
  const none = !options?.length;
  const total = (options ?? []).reduce((a, o) => a + o.free, 0);
  return (
    <label className={cn("inline-flex items-center gap-1.5 text-xs select-none", none ? "cursor-not-allowed text-slate-400" : "cursor-pointer text-slate-700", className)}
      title={none ? "Brigada omborlarida bu mahsulot yo'q" : `Brigadalarda erkin: ${fmtNum(total, 3)}`}>
      <input type="checkbox" checked={checked} disabled={none && !checked} onChange={(e) => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[#25236b]" />
      <HardHat size={13} className={none ? "text-slate-300" : "text-amber-600"} />
      Brigadadan olish{!none && <span className="text-slate-500 tabular">· erkin {fmtNum(total, 3)}</span>}
    </label>
  );
}

/**
 * «Brigada omboridan» katagi: brigadalar ro'yxati — nomi va erkin turgan jami miqdori (boshqa ochiq zayavkalarga shu brigadadan
 * olinadigani ayirilgan, shu formadagi boshqa qatorlar olgani ham). Bittasi tanlanadi; nom yonidagi soat belgisi — shu brigada
 * omboridagi harakatlar oynasi (kim, qachon kiritgan/chiqargan). Kerakli miqdor erkinidan ko'p bo'lsa — qolganini boshqa
 * brigadadan olish uchun qatorni bo'lish taklif qilinadi.
 */
export function BrigadeSourceCell({ productId, options, unit, need, value, onChange, taken, onSplit }: {
  productId: string;
  options: BrigadeStockOpt[] | undefined;
  unit: string;
  /** Qatordagi miqdor */ need: number;
  value: string;
  onChange: (brigadeId: string) => void;
  /** Shu formaning boshqa qatorlari shu mahsulotdan brigadalar bo'yicha olgani */ taken: Record<string, number>;
  /** Qolganini boshqa brigadadan — qator ostiga yangi qator (shu mahsulot, `qty`, `brigadeId`) */ onSplit?: (brigadeId: string, qty: number) => void;
}) {
  const [moves, setMoves] = useState<YardMovesQuery | null>(null);
  const close = useCallback(() => setMoves(null), []);
  const list = (options ?? []).map((o) => ({ ...o, left: Math.max(0, Math.round((o.free - (taken[o.brigadeId] ?? 0)) * 1000) / 1000) }));
  if (!list.length) return <p className="py-1 text-xs text-slate-400">Brigada omborlarida bu mahsulot yo&apos;q</p>;
  const sel = list.find((o) => o.brigadeId === value) ?? null;
  const short = sel ? Math.max(0, Math.round((need - sel.left) * 1000) / 1000) : 0;
  const next = short > 0 ? list.filter((o) => o.brigadeId !== value && o.left > 0).sort((a, b) => b.left - a.left)[0] : undefined;
  return (
    <div className="space-y-1">
      <ul role="radiogroup" aria-label="Qaysi brigada omboridan" className="space-y-0.5">
        {list.map((o) => {
          const on = o.brigadeId === value;
          return (
            <li key={o.brigadeId} className={cn("flex items-center gap-1 rounded-md border px-1.5 py-1", on ? "border-amber-400 bg-amber-50" : "border-transparent hover:bg-slate-50")}>
              <button type="button" role="radio" aria-checked={on} onClick={() => onChange(o.brigadeId)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px]">
                <span className={cn("grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border", on ? "border-amber-600" : "border-slate-300")}>{on && <span className="h-1.5 w-1.5 rounded-full bg-amber-600" />}</span>
                <span className={cn("line-clamp-2 min-w-0 flex-1 leading-tight break-words", on ? "font-semibold text-slate-900" : "text-slate-700")} title={o.name}>{o.name}</span>
                <span className={cn("shrink-0 tabular", o.left > 0 ? "font-semibold text-emerald-700" : "text-slate-400")} title={`Omborda ${fmtNum(o.qty, 3)}${o.band > 0 ? `, boshqa zayavkalarga band ${fmtNum(o.band, 3)}` : ""}${taken[o.brigadeId] ? `, shu zayavkaning boshqa qatorlarida ${fmtNum(taken[o.brigadeId]!, 3)}` : ""}`}>
                  {fmtNum(o.left, 3)} <span className="font-normal text-slate-400">{unit}</span>
                </span>
              </button>
              <button type="button" onClick={() => setMoves({ productId, owner: o.brigadeId, dir: "all" })} aria-label={`${o.name} — ombordagi harakatlar`} title="Ombordagi harakatlar: kim, qachon kiritgan / chiqargan"
                className="grid h-6 w-6 shrink-0 place-items-center rounded text-slate-400 hover:bg-white hover:text-slate-800"><History size={13} /></button>
            </li>
          );
        })}
      </ul>
      {sel && short > 0 && (
        <div className="rounded-md bg-amber-50 px-1.5 py-1 text-[11.5px] leading-snug text-amber-800">
          {sel.name} omborida {fmtNum(short, 3)} {unit} yetmaydi — qolgani ishlab chiqariladi yoki hovlidan beriladi.
          {next && onSplit && (
            <button type="button" onClick={() => onSplit(next.brigadeId, Math.min(short, next.left))}
              className="mt-0.5 flex items-center gap-1 font-medium text-amber-900 underline-offset-2 hover:underline">
              <Split size={12} /> {fmtNum(Math.min(short, next.left), 3)} {unit} — «{next.name}» dan
            </button>
          )}
        </div>
      )}
      {moves && <YardMovesDialog query={moves} load={brigadeMovesInfo} onClose={close} periodLabel="Brigada omboridagi barcha harakatlar (oxirgi 300 ta)" />}
    </div>
  );
}

/** Qator taqsimotining bir bo'lagi: `src` — dona mahsulotda brigada id ("" — umumiy: sex / hovli), betonda BRU id */
export type SplitPart = { key: number; src: string; qty: string };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
export const partsSum = (parts: SplitPart[]) => r3(parts.reduce((a, p) => a + (Number(p.qty) || 0), 0));

/**
 * «Qayerdan chiqadi» — bitta mahsulot qatorini bir nechta manbaga bo'lish: masalan 10 ta plitadan 3 tasi bir brigada omboridan,
 * 7 tasi boshqasidan; beton — har BRU dan necha m³. Saqlanganda har bo'lak alohida zayavka qatori bo'ladi (o'z `stockBrigadeId` /
 * `bruId` si bilan), shuning uchun reys, ishlab chiqarish va BRU varag'i o'zgarishsiz ishlaydi. Qator «Soni» — bo'laklar jami.
 */
export function SourceSplitEditor({ kind, unit, parts, onChange, brigades, brus, taken }: {
  kind: "piece" | "concrete";
  unit: string;
  parts: SplitPart[];
  onChange: (parts: SplitPart[]) => void;
  /** Dona mahsulot: shu mahsulot bor brigada omborlari (erkin qoldiq bilan) */ brigades: BrigadeStockOpt[] | undefined;
  /** Beton: faol BRU lar */ brus: { id: string; name: string }[];
  /** Shu formaning boshqa qatorlari brigadalardan olgani */ taken: Record<string, number>;
}) {
  const left = (id: string, selfKey: number) => {
    const o = brigades?.find((b) => b.brigadeId === id);
    if (!o) return 0;
    const inRow = parts.filter((p) => p.key !== selfKey && p.src === id).reduce((a, p) => a + (Number(p.qty) || 0), 0);
    return Math.max(0, r3(o.free - (taken[id] ?? 0) - inRow));
  };
  const set = (key: number, patch: Partial<SplitPart>) => onChange(parts.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const add = () => {
    const used = new Set(parts.map((p) => p.src));
    const next = kind === "concrete" ? brus.find((b) => !used.has(b.id))?.id ?? "" : (brigades ?? []).find((b) => !used.has(b.brigadeId) && left(b.brigadeId, -1) > 0)?.brigadeId ?? "";
    onChange([...parts, { key: Date.now(), src: next, qty: "" }]);
  };
  const sel = "h-7 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 text-xs text-slate-900 focus:border-[#25236b] focus:outline-none";
  return (
    <div className="mt-1 space-y-1 rounded-md border border-indigo-200 bg-indigo-50/40 p-1.5" data-nav="off">
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-indigo-900">
        <span className="inline-flex items-center gap-1"><Split size={12} /> {kind === "concrete" ? "Qaysi BRU dan" : "Qaysi brigadadan"} chiqadi</span>
        <span className="tabular">jami {fmtNum(partsSum(parts), 3)} {unit}</span>
      </div>
      {parts.map((p) => {
        const free = kind === "piece" && p.src ? left(p.src, p.key) : null;
        const over = free != null && (Number(p.qty) || 0) > free;
        return (
          <div key={p.key}>
            <div className="flex items-center gap-1">
              <select value={p.src} onChange={(e) => set(p.key, { src: e.target.value })} aria-label={kind === "concrete" ? "BRU" : "Brigada"} required={kind === "concrete"}
                className={cn(sel, kind === "concrete" && !p.src && "border-amber-400 bg-amber-50")}>
                {kind === "concrete" ? (<>
                  <option value="">BRU tanlang *</option>
                  {brus.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </>) : (<>
                  <option value="">Umumiy — sex / hovli</option>
                  {(brigades ?? []).map((b) => <option key={b.brigadeId} value={b.brigadeId}>{b.name} · erkin {fmtNum(left(b.brigadeId, p.key), 3)}</option>)}
                </>)}
              </select>
              <input type="number" value={p.qty} onChange={(e) => set(p.key, { qty: e.target.value })} required placeholder="0" aria-label="Soni"
                step={kind === "concrete" ? "0.5" : "1"} min={kind === "concrete" ? "0.5" : "1"}
                className="h-7 w-20 shrink-0 rounded-md border border-slate-300 bg-white px-1.5 text-right text-xs tabular focus:border-[#25236b] focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
              <button type="button" onClick={() => onChange(parts.filter((x) => x.key !== p.key))} aria-label="Bo'lakni olib tashlash"
                className="grid h-6 w-6 shrink-0 place-items-center rounded text-slate-400 hover:bg-white hover:text-red-600"><X size={13} /></button>
            </div>
            {over && <p className="mt-0.5 text-[11px] leading-tight text-amber-700">Omborda erkin {fmtNum(free!, 3)} {unit} — qolgani ishlab chiqariladi yoki hovlidan beriladi</p>}
          </div>
        );
      })}
      <button type="button" onClick={add} className="inline-flex items-center gap-1 text-[11.5px] font-medium text-indigo-800 hover:underline">
        <Plus size={12} /> Yana {kind === "concrete" ? "BRU" : "brigada"}
      </button>
    </div>
  );
}

/**
 * «Bo'lib berish» tugmasi: avval tugma, bosilsa taqsimot (joriy manba + yana biri). «Qo'llash» — qator ostiga bo'laklar.
 * Excel varag'i va tahrir formasida ishlatiladi.
 */
export function SplitLauncher({ kind, unit, qty, src, brigades, brus, taken, onApply, minFirst = 0, className }: {
  kind: "piece" | "concrete"; unit: string; qty: string; src: string;
  brigades: BrigadeStockOpt[] | undefined; brus: { id: string; name: string }[]; taken: Record<string, number>;
  onApply: (parts: SplitPart[]) => void;
  /** Birinchi bo'lak (shu qator) kamida shuncha — brigadaga berilgan qator (tahrir) */ minFirst?: number;
  className?: string;
}) {
  const [parts, setParts] = useState<SplitPart[] | null>(null);
  const start = () => {
    const second = kind === "concrete"
      ? brus.find((b) => b.id !== (src || brus[0]?.id))?.id ?? ""
      : (brigades ?? []).find((b) => b.brigadeId !== src && b.free > 0)?.brigadeId ?? "";
    setParts([{ key: 1, src, qty: qty ? String(Number(numText(qty)) || "") : "" }, { key: 2, src: second, qty: "" }]);
  };
  if (!parts) return (
    <button type="button" onClick={start} className={cn("inline-flex items-center gap-1 px-1 text-xs font-medium text-indigo-700 hover:underline", className)}>
      <Split size={12} /> Bo&apos;lib berish — {kind === "concrete" ? "bir nechta BRU dan" : "bir nechta brigadadan"}
    </button>
  );
  const lowFirst = (Number(parts[0]?.qty) || 0) < minFirst - 0.0005;
  const ok = parts.length > 1 && !lowFirst && parts.every((x) => Number(x.qty) > 0 && (kind === "piece" || x.src));
  return (
    <div>
      <SourceSplitEditor kind={kind} unit={unit} parts={parts} onChange={setParts} brigades={brigades} brus={brus} taken={taken} />
      <div className="mt-1.5 flex items-center gap-2">
        <Button type="button" size="sm" disabled={!ok} onClick={() => { onApply(parts); setParts(null); }}>Qo&apos;llash</Button>
        <button type="button" onClick={() => setParts(null)} className="text-xs text-slate-500 hover:underline">Bekor</button>
        {lowFirst ? <span className="text-[11px] text-red-600">1-bo&apos;lak kamida {fmtNum(minFirst, 3)} — brigadaga berilgan</span> : !ok && <span className="text-[11px] text-slate-400">har bo&apos;lakka soni{kind === "concrete" ? " va BRU" : ""}</span>}
      </div>
    </div>
  );
}
