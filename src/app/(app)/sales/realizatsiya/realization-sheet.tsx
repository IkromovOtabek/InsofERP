"use client";

import { useCallback, useMemo, useState } from "react";
import { FilterX } from "lucide-react";
import { fmtJami, fmtNum, fmtTiyin } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button, ColumnFilter, Sheet, SheetFoot, SheetHead, SheetTd, SheetTh, SheetTr, type FilterOption, type SheetTone, type SortDir } from "@/components/ui";
import { ExcelButton } from "@/app/(app)/logistika/excel-button";
import { RealizationRow, dmy, type RealCan, type RealRow } from "./realization-row";

export type RealColKind = "date" | "num" | "text";
/** Ustun: `title` — filtr oynasidagi to'liq nomi, `short` — sarlavhadagi qisqa nomi, `frac` — son ustunining kasr xonasi. */
export type RealCol = { key: string; title: string; short: string; kind: RealColKind; tone?: SheetTone; right?: boolean; frac?: number };
/** Filtr qiymati (sana — YYYY-MM-DD, son — 3 xonagacha yaxlitlangan matn, 0 va bo'sh — ""). */
const val = (r: RealRow, key: string, pays: RealCan["pays"]): string => {
  if (key === "date") return r.iso;
  if (key === "pay") return pays[r.pay];
  const v = r[key as keyof RealRow];
  return typeof v === "number" ? (Math.abs(v) < 0.0005 ? "" : String(Number(v.toFixed(3)))) : typeof v === "string" ? v : "";
};
/** Excel — varaqdagi ustunlar tartibida, to'liq nomlar bilan. */
const excelOf = (r: RealRow, pays: RealCan["pays"]): Record<string, string | number | null> => ({
  "Sana": dmy(r.iso), "To'lov turi": pays[r.pay], "Sotuvchi": r.seller, "Xaridor": r.customer, "Mahsulot": r.product,
  "TTN №": r.ttn, "Mashina (raqami)": r.vehicle, "O'lchov": r.unit, "Miqdor": r.qty, "Narx (QQSsiz)": r.price, "Dostavka (so'm)": r.delivery || null,
  "Summa (QQSsiz)": r.net, "QQS 12%": r.vat || null, "Jami": r.total, "Guruh": r.group, "Ortilgan joy (BSU / Sklad)": r.loadPlace,
  "Boradigan manzil": r.destination, "Izoh (TTN, mashina, telefon)": r.note, "Xaridor (spravka nomi)": r.refName,
  "Manba": r.auto ? "Reysdan" : "Qo'lda",
});

/** Birdan chiziladigan qatorlar: har qatorda ~19 katak va qalamcha — butun oy birdan chizilsa brauzer qotardi. */
const CHUNK = 100;
const BLANK = "(Bo'sh)";
const SORT_TEXT: Record<RealColKind, [string, string]> = {
  date: ["Eskidan yangiga", "Yangidan eskiga"],
  num: ["Kichikdan kattaga", "Kattadan kichikka"],
  text: ["A → Z", "Z → A"],
};
const optLabel = (c: RealCol, v: string) => (!v ? BLANK : c.kind === "num" ? (c.frac ? fmtTiyin(Number(v)) : fmtNum(Number(v), 3)) : c.kind === "date" ? v.split("-").reverse().join(".") : v);
/** Filtr oynasidagi qiymatlar: sana — yangisi tepada, son — o'sish, matn — alifbo; bo'sh — oxirida. */
const optCmp = (c: RealCol) => (a: FilterOption, b: FilterOption) =>
  !a.value !== !b.value ? (a.value ? -1 : 1)
  : c.kind === "date" ? b.value.localeCompare(a.value)
  : c.kind === "num" ? Number(a.value) - Number(b.value)
  : a.label.localeCompare(b.label, "uz", { numeric: true });

/**
 * Realizatsiya varag'i — har ustun sarlavhasida Excel kabi filtr va saralash (`ColumnFilter`), brauzerda.
 * Serverdan ixcham ma'lumot keladi, qatorni `RealizationRow` chizadi (faqat ekrandagi qismi); filtr, jami qatori va
 * Excel yuklamasi ko'rinib turgan (filtrdan o'tgan) qatorlar bo'yicha.
 */
export function RealizationSheet({ cols, rows, can, file }: { cols: RealCol[]; rows: RealRow[]; can: RealCan; file: string }) {
  const actionCol = can.auto || can.manual;
  const pays = can.pays;
  const [filters, setFilters] = useState<Record<string, Set<string>>>({});
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const [limit, setLimit] = useState(CHUNK);
  const colOf = useMemo(() => new Map(cols.map((c) => [c.key, c])), [cols]);

  const passes = useCallback((r: RealRow, except?: string) =>
    Object.entries(filters).every(([k, set]) => k === except || set.has(val(r, k, pays))), [filters, pays]);

  const shown = useMemo(() => {
    const list = rows.filter((r) => passes(r));
    const c = sort ? colOf.get(sort.key) : undefined;
    if (!c || !sort) return list; // sukut — serverdagi tartib (yangi kun tepada)
    const dir = sort.dir === "asc" ? 1 : -1;
    const cmp = (a: RealRow, b: RealRow) => {
      const x = val(a, c.key, pays), y = val(b, c.key, pays);
      return c.kind === "num" ? (Number(x) || 0) - (Number(y) || 0) : x.localeCompare(y, "uz", { numeric: true });
    };
    return list.map((r, i) => ({ r, i })).sort((a, b) => dir * cmp(a.r, b.r) || a.i - b.i).map((x) => x.r);
  }, [rows, passes, sort, colOf, pays]);

  const filtered = Object.keys(filters).length > 0;
  const optionsFor = (c: RealCol) => () => {
    const m = new Map<string, number>();
    for (const r of rows) if (passes(r, c.key)) { const v = val(r, c.key, pays); m.set(v, (m.get(v) ?? 0) + 1); }
    return [...m].map(([value, count]) => ({ value, label: optLabel(c, value), count })).sort(optCmp(c));
  };
  const setFilter = (k: string, v: Set<string> | null) => setFilters((f) => { const n = { ...f }; if (v) n[k] = v; else delete n[k]; return n; });

  const sum = (f: (r: RealRow) => number) => shown.reduce((t, r) => t + f(r), 0);
  const byUnit = new Map<string, number>();
  for (const r of shown) if (r.unit) byUnit.set(r.unit, (byUnit.get(r.unit) ?? 0) + r.qty);
  const qtyText = [...byUnit].map(([u, q]) => `${fmtNum(q, 3)} ${u}`).join(" · ") || "0";
  const colCount = cols.length + (actionCol ? 1 : 0);
  // Jami qatori: Miqdor ustunigacha matn, keyin Narx bo'sh, Dost./Summa/QQS/Jami — summa, qolgani bo'sh
  const qtyAt = cols.findIndex((c) => c.key === "qty");

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
          <span>Ustun nomi yonidagi tugma — Excel kabi filtr va saralash.</span>
          {filtered && (
            <>
              <span className="tabular">{shown.length} / {rows.length} qator</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => setFilters({})}><FilterX size={14} /> Filtrlarni tozalash</Button>
            </>
          )}
        </div>
        <ExcelButton file={file} load={async () => [{ name: "Realizatsiya", rows: shown.map((r) => excelOf(r, pays)) }]} />
      </div>
      <Sheet lang="uz" maxHeight="75vh" className="[&_td]:px-1 [&_td]:py-0.5 [&_td]:leading-5 [&_th]:px-1 [&_th]:py-1">
        <SheetHead>
          <tr>
            {cols.map((c) => (
              <SheetTh key={c.key} tone={c.tone ?? "green"} title={c.title}>
                <div className={cn("flex items-center gap-1", c.right ? "justify-end" : "justify-between")}>
                  <span className="inline-flex items-center gap-0.5">
                    <span>{c.short}</span>
                    {sort?.key === c.key && <span className="text-[11px] text-slate-500">{sort.dir === "asc" ? "↑" : "↓"}</span>}
                  </span>
                  <ColumnFilter label={c.title} options={optionsFor(c)} selected={filters[c.key]} onChange={(v) => setFilter(c.key, v)}
                    sort={sort?.key === c.key ? sort.dir : null} onSort={(dir) => setSort({ key: c.key, dir })} sortText={SORT_TEXT[c.kind]} />
                </div>
              </SheetTh>
            ))}
            {actionCol && <SheetTh tone="green"><span className="sr-only">Amal</span></SheetTh>}
          </tr>
        </SheetHead>
        <tbody>
          {shown.length === 0 && (
            <SheetTr><SheetTd colSpan={colCount} center muted className="py-8">{rows.length ? "Filtrga mos qator yo'q" : "Bu davrda jo'natma yo'q"}</SheetTd></SheetTr>
          )}
          {shown.slice(0, limit).map((r) => <RealizationRow key={r.key} r={r} can={can} />)}
          {shown.length > limit && (
            <SheetTr><SheetTd colSpan={colCount} center className="py-2">
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="text-slate-500">{limit} / {shown.length} qator ko&apos;rsatildi</span>
                <Button type="button" size="sm" variant="secondary" onClick={() => setLimit((n) => n + CHUNK)}>Yana {Math.min(CHUNK, shown.length - limit)} ta</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setLimit(shown.length)}>Hammasi</Button>
              </span>
            </SheetTd></SheetTr>
          )}
        </tbody>
        {shown.length > 0 && (
          <SheetFoot>
            <tr>
              <SheetTd colSpan={qtyAt}>Jami: {shown.length} qator{filtered ? ` (${rows.length} tadan)` : ""}</SheetTd>
              <SheetTd right className="whitespace-normal">{qtyText}</SheetTd>
              <SheetTd />
              <SheetTd right>{fmtJami(sum((r) => r.delivery))}</SheetTd>
              <SheetTd right>{fmtJami(sum((r) => r.net))}</SheetTd>
              <SheetTd right>{fmtJami(sum((r) => r.vat))}</SheetTd>
              <SheetTd right>{fmtJami(sum((r) => r.total))}</SheetTd>
              <SheetTd colSpan={colCount - qtyAt - 6} />
            </tr>
          </SheetFoot>
        )}
      </Sheet>
    </>
  );
}
