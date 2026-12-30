"use client";

import { startTransition, useActionState, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, CalendarPlus, ChevronDown, ChevronRight, ExternalLink, Loader2, Pencil, Plus, X } from "lucide-react";
import { Badge, Button, Checkbox, Field, FormError, Input, Select } from "@/components/ui";
import { MoneyInput } from "@/components/money-input";
import { ReasonButton } from "@/app/(app)/bi-tahlil/mijozlar/debt-dialogs";
import { fmtFixed, fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ActionState } from "@/lib/action";
import type { GridItem, GridRow, PaymentGrid } from "@/lib/fin-report/payment-grid";
import { closePlannedAction } from "../tolov-rejasi/actions";
import { CalendarPayForm, type PayAccount, type PayCat } from "./pay-form";
import { addGridPlanAction, editGridPlanAction, setGridRowKindAction } from "./grid-actions";

type Sec = "BANK" | "CASH";
type Flow = "in" | "out";
const SEC: Record<Sec, string> = { BANK: "Perechisleniye", CASH: "Naqd" };
const WD = ["Ya", "Du", "Se", "Ch", "Pa", "Ju", "Sh"];
const dmy = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const dm = (iso: string) => dmy(iso).slice(0, 5);

/** Yopishqoq katak foni shaffof bo'lmasin (tungi rejimda tuslar shaffof) — rang karta foniga aralashtiriladi. */
const mix = (hex: string, p: number) => `color-mix(in srgb, ${hex} ${p}%, var(--color-white))`;
const BG = { plain: "var(--color-white)", section: mix("#3b82f6", 24), income: mix("#16a34a", 12), total: mix("#475569", 10), fact: mix("#16a34a", 7), short: mix("#dc2626", 10) };
const NAVY = "#1f3a5f";
const TD = "border-r border-b border-slate-200 px-1.5 py-1 text-right whitespace-nowrap tabular";
const NO = "sticky left-0 z-[5] w-9 min-w-9 border-r border-b border-slate-200 px-1 py-1 text-center text-slate-500";
const NAME = "sticky left-9 z-[5] w-36 min-w-36 max-w-36 border-r-2 border-b border-slate-300 px-2 py-1 text-left sm:w-56 sm:min-w-56 sm:max-w-56";

/** Ustun: `u` — muddati yo'q, `l` — oraliqdan keyin, son — kun. */
type Col = number | "u";
type Dialog = { mode: "cell"; key: string; col: Col | "all" } | { mode: "new"; section: Sec; flow: Flow; col?: number };

/**
 * To'lov grafigi — «Realizatsiya 2026» → «Grafik» varag'i ko'rinishi. Kun yoki «Muddati yo'q» katagi bosilsa — shu katakdagi
 * to'lovlar: sana qo'yish, ko'chirish, summani tuzatish, «To'landi» / «Tushdi». Nomi bosilsa — qatorning hammasi va bo'limi.
 */
export function PaymentGridTable({ grid, canPlan, accounts, inCats, outCats, today, planHref }: {
  grid: PaymentGrid; canPlan: boolean; accounts: PayAccount[]; inCats: PayCat[]; outCats: PayCat[]; today: string; planHref: string;
}) {
  const [full, setFull] = useState(false);
  const [open, setOpen] = useState<Record<Sec, boolean>>({ BANK: false, CASH: false });
  const [dlg, setDlg] = useState<Dialog | null>(null);
  const { cols, days, rows, todayCol: T } = grid;
  const n = (v: number) => (Math.abs(v) < 1 ? "" : full ? fmtNum(v) : fmtFixed(v / 1e6, 1));
  const w = full ? "min-w-24" : "min-w-14";

  const by = useMemo(() => {
    const f = (section: Sec, flow: Flow) => rows.filter((r) => r.section === section && r.flow === flow);
    return { BANK: { in: f("BANK", "in"), out: f("BANK", "out") }, CASH: { in: f("CASH", "in"), out: f("CASH", "out") } };
  }, [rows]);
  /** Qatorlar yig'indisi: kunlar, muddati yo'q, keyin */
  const agg = (list: GridRow[]) => {
    const c = cols.map((_, i) => list.reduce((s, r) => s + (r.sums[i] ?? 0), 0));
    const u = list.reduce((s, r) => s + r.undated, 0), later = list.reduce((s, r) => s + r.later, 0), period = c.reduce((s, v) => s + v, 0);
    return { c, u, later, period, total: u + later + period };
  };
  type Agg = ReturnType<typeof agg>;
  const last = days[days.length - 1]!;

  const line = (key: string, name: React.ReactNode, a: Agg, o: { bg?: string; bold?: boolean; no?: number; row?: GridRow; cls?: string; onName?: () => void } = {}) => {
    const bg = { background: o.bg ?? BG.plain };
    const act = o.row ? { "data-key": o.row.key } : {};
    const td = cn(TD, w, o.bold && "font-semibold text-slate-900", o.cls);
    return (
      <tr key={key} {...act} className="group">
        <td className={NO} style={bg}>{o.no ?? ""}</td>
        <th scope="row" className={cn(NAME, o.bold ? "font-semibold text-slate-900" : "font-normal text-slate-800", o.cls)} style={bg}>
          {o.onName ? <button type="button" onClick={o.onName} className="flex w-full items-center gap-1 text-left hover:underline">{name}</button> : name}
        </th>
        <td className={cn(td, "font-medium")} style={bg}>{n(a.total)}</td>
        <td className={cn(td, o.row && a.u >= 1 && "cursor-pointer hover:outline-2 hover:-outline-offset-2 hover:outline-brand-500")} style={bg} data-col={o.row && a.u >= 1 ? "u" : undefined}>{n(a.u)}</td>
        {cols.map((c, i) => {
          const late = o.row?.cells[i]?.some((x) => x.overdue);
          const can = !!o.row && !c.past && (a.c[i]! >= 1 || canPlan);
          return (
            <td key={c.iso} data-col={can ? i : undefined} title={a.c[i]! >= 1 ? `${dmy(c.iso)}: ${fmtNum(a.c[i]!)} so'm${late ? " · muddati o'tgan" : ""}` : undefined}
              className={cn(td, can && "cursor-pointer hover:outline-2 hover:-outline-offset-2 hover:outline-brand-500", late && "font-semibold text-red-600", c.today && "border-x-2 border-x-blue-300")} style={o.bg ? bg : undefined}>{n(a.c[i]!)}</td>
          );
        })}
        {grid.hasLater && <td className={td} style={bg}>{n(a.later)}</td>}
        <td className={cn(td, "border-l-2 border-l-slate-300 font-medium")} style={bg}>{n(a.period)}</td>
        <td className={td} style={bg}>{n(a.period + a.u)}</td>
      </tr>
    );
  };
  /** Kunlik ko'rsatkich qatori (qoldiq, yetishmovchilik, fakt): `end` — davr oxiri, `all` — muddatsizlar bilan */
  const dayLine = (key: string, name: string, v: (i: number) => number | null, o: { bg: string; bold?: boolean; end?: number | null; all?: number | null; balance?: boolean; red?: boolean; hint?: string }) => {
    const cell = (x: number | null | undefined, k: string, extra?: string) => (
      <td key={k} className={cn(TD, w, o.bold && "font-semibold text-slate-900", x != null && ((o.balance && x < 0) || (o.red && x >= 1)) && "font-semibold text-red-600", o.balance && x != null && x >= 0 && grid.minBalance > 0 && key === "all" && x < grid.minBalance && "text-amber-700", extra)}
        style={{ background: o.bg }} title={x != null && Math.abs(x) >= 1 ? `${fmtNum(x)} so'm` : undefined}>
        {x == null ? "" : o.balance ? (full ? fmtNum(x) : fmtFixed(x / 1e6, 1)) : n(x)}
      </td>
    );
    return (
      <tr key={key}>
        <td className={NO} style={{ background: o.bg }} />
        <th scope="row" title={o.hint} className={cn(NAME, o.bold ? "font-semibold text-slate-900" : "font-normal text-slate-800")} style={{ background: o.bg }}>{name}</th>
        {cell(null, "t")}{cell(null, "u")}
        {cols.map((c, i) => cell(v(i), c.iso, c.today ? "border-x-2 border-x-blue-300" : undefined))}
        {grid.hasLater && cell(null, "l")}
        {cell(o.end, "e", "border-l-2 border-l-slate-300")}{cell(o.all, "a")}
      </tr>
    );
  };
  const span = 4 + cols.length + (grid.hasLater ? 1 : 0) + 2;
  const head = (key: string, name: string) => (
    <tr key={key}>
      <td className={NO} style={{ background: BG.section }} />
      <th scope="row" className={cn(NAME, "font-bold text-slate-900")} style={{ background: BG.section }}>{name}</th>
      <td colSpan={span - 2} className="border-b border-slate-200" style={{ background: BG.section }} />
    </tr>
  );

  let no = 0;
  const totals = { BANK: { in: agg(by.BANK.in), out: agg(by.BANK.out) }, CASH: { in: agg(by.CASH.in), out: agg(by.CASH.out) } };
  const toCash = days.slice(T).reduce((s, d) => s + d.toCash, 0);
  const section = (s: Sec) => {
    const { in: ins, out } = by[s], t = totals[s], isOpen = open[s];
    return [
      head(`${s}-h`, SEC[s].toUpperCase()),
      line(`${s}-in`, <>{isOpen ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />} Tushum <span className="text-slate-500">({ins.length})</span></>, t.in, { bg: BG.income, bold: true, onName: () => setOpen((o) => ({ ...o, [s]: !o[s] })) }),
      ...(isOpen ? ins.map((r) => line(r.key, <span className="truncate pl-3" title={r.name}>{r.name}</span>, agg([r]), { row: r, cls: "text-emerald-800", onName: () => setDlg({ mode: "cell", key: r.key, col: "all" }) })) : []),
      ...(isOpen && canPlan ? [addLine(s, "in")] : []),
      ...out.map((r) => line(r.key, <span className="truncate" title={r.name}>{r.name}</span>, agg([r]), { row: r, no: ++no, onName: () => setDlg({ mode: "cell", key: r.key, col: "all" }) })),
      ...(canPlan ? [addLine(s, "out")] : []),
      line(`${s}-out`, "Jami chiqim", t.out, { bg: BG.total, bold: true }),
      ...(s === "BANK" ? [dayLine("tocash", "Bankdan naqdga", (i) => days[i]!.toCash, { bg: BG.plain, end: toCash, hint: "O'tgan kunda — yozilgan perekit; bugundan boshlab — naqd yetishi uchun bankdan olinishi kerak bo'lgan pul (o'zi hisoblanadi)" })] : []),
      dayLine(`${s}-bal`, s === "BANK" ? "Bankdagi qoldiq" : "Naqd qoldiq", (i) => (s === "BANK" ? days[i]!.bank : days[i]!.cash), { bg: BG.total, bold: true, balance: true, end: s === "BANK" ? last.bank : last.cash, all: (s === "BANK" ? last.bank : last.cash) + t.in.u - t.out.u }),
    ];
  };
  const addLine = (s: Sec, flow: Flow) => (
    <tr key={`${s}-${flow}-add`} data-excel-skip>
      <td className={NO} style={{ background: BG.plain }} />
      <td className={NAME} style={{ background: BG.plain }}>
        <button type="button" onClick={() => setDlg({ mode: "new", section: s, flow })} className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 hover:text-slate-900"><Plus size={13} /> {flow === "in" ? "Tushum" : "To'lov"} qo&apos;shish</button>
      </td>
      <td colSpan={span - 2} className="border-b border-slate-200" />
    </tr>
  );
  const both = (f: Flow): Agg => agg([...by.BANK[f], ...by.CASH[f]]);
  const allIn = both("in"), allOut = both("out");

  const onCell = (e: React.MouseEvent | React.KeyboardEvent) => {
    const td = (e.target as HTMLElement).closest<HTMLElement>("td[data-col]"), key = td?.closest<HTMLElement>("tr[data-key]")?.dataset.key;
    if (!td || !key) return;
    setDlg({ mode: "cell", key, col: td.dataset.col === "u" ? "u" : Number(td.dataset.col) });
  };
  const dlgRow = dlg?.mode === "cell" ? rows.find((r) => r.key === dlg.key) : undefined;
  // Oxirgi yozuv yopilib qator yo'qolsa — oyna ham yopiladi
  useEffect(() => { if (dlg?.mode === "cell" && !dlgRow) setDlg(null); }, [dlg, dlgRow]);
  const close = () => setDlg(null);

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-slate-500">
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
          {([[false, "mln so'm"], [true, "so'm"]] as const).map(([k, l]) => (
            <button key={l} type="button" aria-pressed={full === k} onClick={() => setFull(k)} className={cn("rounded-md px-2.5 py-1 font-medium", full === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>{l}</button>
          ))}
        </div>
        <span>{canPlan ? "Katakni bosing — sana qo'yish, ko'chirish, «To'landi»" : "Katakni bosing — tafsiloti"}</span>
        <span className="text-red-600">Qizil son — muddati o&apos;tgan</span>
      </div>
      <div className="relative max-h-[78vh] max-w-full overflow-auto overscroll-contain rounded-(--radius-card) border border-slate-200 bg-white">
        <table className="border-separate border-spacing-0 font-(family-name:--font-inter) text-[12.5px]" onClick={onCell}>
          <thead className="sticky top-0 z-10">
            <tr className="text-white [&>th]:border-r [&>th]:border-white/25 [&>th]:px-1.5 [&>th]:py-1.5 [&>th]:text-center [&>th]:font-semibold [&>th]:whitespace-nowrap">
              <th className="sticky left-0 z-[6] w-9 min-w-9" style={{ background: NAVY }}>№</th>
              <th className="sticky left-9 z-[6] w-36 min-w-36 sm:w-56 sm:min-w-56" style={{ background: NAVY }}>Nomi</th>
              <th style={{ background: NAVY }}>Jami</th>
              <th style={{ background: NAVY }}>Muddati yo&apos;q</th>
              {cols.map((c) => (
                <th key={c.iso} title={`${dmy(c.iso)}${c.past ? " — o'tgan kun (fakt)" : ""}`}
                  style={{ background: c.today ? "#2563eb" : c.dow === 0 ? "#c81e1e" : c.dow === 6 ? "#f5c518" : NAVY, color: c.dow === 6 && !c.today ? "#111418" : "#fff" }}>
                  {dm(c.iso)}<span className="block text-[10.5px] font-normal opacity-80">{c.today ? "bugun" : WD[c.dow]}</span>
                </th>
              ))}
              {grid.hasLater && <th style={{ background: NAVY }}>Keyin</th>}
              <th style={{ background: NAVY }}>{dm(cols[cols.length - 1]!.iso)} gacha</th>
              <th style={{ background: NAVY }}>Muddatsizlar bilan</th>
            </tr>
          </thead>
          <tbody>
            {section("BANK")}
            {section("CASH")}
            {head("all-h", "JAMI")}
            {line("all-in", "Jami tushum", allIn, { bg: BG.total, bold: true })}
            {line("all-out", "Jami chiqim", allOut, { bg: BG.total, bold: true })}
            {dayLine("all", "Jami qoldiq", (i) => days[i]!.bank + days[i]!.cash, { bg: BG.total, bold: true, balance: true, end: last.bank + last.cash, all: last.bank + last.cash + allIn.u - allOut.u })}
            {head("short-h", "PUL YETMASLIGI")}
            {dayLine("short", "Shu kuni yetmaydi", (i) => (i < T ? null : days[i]!.short), { bg: BG.short, bold: true, red: true, end: days.reduce((s, d) => s + d.short, 0) })}
            {dayLine("shortSum", "Shu kungacha yig'ilgani", (i) => (i < T ? null : days[i]!.shortSum), { bg: BG.short, red: true, end: last.shortSum })}
            {head("fact-h", "FAKT (Kirim-Chiqimdan)")}
            {([["inBank", "Tushdi: bank"], ["outBank", "Chiqdi: bank"], ["inCash", "Tushdi: naqd"], ["outCash", "Chiqdi: naqd"]] as const).map(([k, l]) => dayLine(k, l, (i) => days[i]!.fact?.[k] ?? null, { bg: BG.fact }))}
          </tbody>
        </table>
      </div>

      {dlg?.mode === "cell" && dlgRow && (
        <CellDialog key={`${dlg.key}:${dlg.col}`} row={dlgRow} col={dlg.col} cols={cols} canPlan={canPlan} accounts={accounts} cats={dlgRow.flow === "in" ? inCats : outCats} today={today} planHref={planHref} onClose={close} />
      )}
      {dlg?.mode === "new" && (
        <Modal title={dlg.flow === "in" ? "Kutilayotgan tushum" : "Yangi to'lov"} onClose={close}>
          <PlanForm section={dlg.section} flow={dlg.flow} date={today} min={today} amount={0} cats={dlg.flow === "in" ? inCats : outCats} onDone={close} />
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal((
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto modal-fon p-4 sm:items-center" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()} className="w-full max-w-xl space-y-4 rounded-(--radius-card) border border-slate-200 bg-white p-5 shadow-(--shadow-pop)">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 text-base font-semibold tracking-tight">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-900" aria-label="Yopish"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  ), document.body);
}

function CellDialog({ row, col, cols, canPlan, accounts, cats, today, planHref, onClose }: {
  row: GridRow; col: Col | "all"; cols: PaymentGrid["cols"]; canPlan: boolean; accounts: PayAccount[]; cats: PayCat[]; today: string; planHref: string; onClose: () => void;
}) {
  const income = row.flow === "in";
  const items = col === "all" ? [...Object.values(row.cells).flat(), ...row.laterItems] : col === "u" ? [] : row.cells[col] ?? [];
  const showUndated = (col === "u" || col === "all") && row.undated >= 1;
  const where = col === "all" ? "" : col === "u" ? " — muddati yo'q" : ` — ${dmy(cols[col]!.iso)}`;
  // Yangi reja: bo'sh katak yoki muddatsiz summa bosilganda darrov ochiq
  const [adding, setAdding] = useState(canPlan && !items.length);
  // To'landi / bekor qilindi — katak bo'shadi, oyna ham yopiladi
  const empty = !items.length && !showUndated, hadItems = useRef(!empty);
  useEffect(() => { if (hadItems.current && empty) onClose(); }, [empty, onClose]);
  return (
    <Modal title={`${row.name}${where}`} onClose={onClose}>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <Badge color={income ? "green" : "amber"}>{income ? "tushum" : "to'lov"}</Badge>
        <Badge color="blue">{SEC[row.section]}</Badge>
        <span className="text-slate-500">Jami: <b className="tabular text-slate-900">{fmtNum(row.total)}</b></span>
        {row.party && <Link href={`/bi-tahlil/mijozlar/${row.party.who === "customer" ? "xaridorlar" : "taminotchilar"}/${row.party.id}`} className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 hover:underline"><ExternalLink size={13} /> Akt sverka</Link>}
        {canPlan && (row.party?.who === "supplier" || row.recurringIds) && <KindSwitch row={row} />}
      </div>

      {(items.length > 0 || showUndated) && (
        <div className="max-h-[46vh] space-y-2 overflow-y-auto">
          {showUndated && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px]">
              <div className="flex items-center justify-between gap-2"><b>Muddati kelishilmagan</b><b className="tabular">{fmtNum(row.undated)}</b></div>
              {row.undatedDocs.map((d, i) => (
                <div key={i} className="mt-1 flex items-center justify-between gap-2 text-slate-600">
                  <span className="min-w-0 truncate">{d.href ? <Link href={d.href} className="hover:underline">{d.what}</Link> : d.what}{d.overdue && <span className="text-red-600"> · muddati {dm(d.due)} da o&apos;tgan</span>}</span>
                  <span className="tabular">{fmtNum(d.amount)}</span>
                </div>
              ))}
            </div>
          )}
          {items.map((i, k) => <ItemCard key={i.ref?.refId ?? k} i={i} section={row.section} income={income} canPlan={canPlan} accounts={accounts} cats={cats} today={today} planHref={planHref} onMoved={onClose} />)}
        </div>
      )}
      {!items.length && !showUndated && !canPlan && <p className="text-sm text-slate-500">Bu katakda to&apos;lov yo&apos;q</p>}

      {canPlan && (adding ? (
        <div className={cn(items.length > 0 || showUndated ? "border-t border-slate-100 pt-3" : "")}>
          <PlanForm row={row} section={row.section} flow={row.flow} date={typeof col === "number" ? cols[col]!.iso : today} min={today} amount={row.undated} cats={cats} onDone={onClose} />
        </div>
      ) : <Button type="button" variant="secondary" size="sm" onClick={() => setAdding(true)}><CalendarPlus size={14} /> Yana sana qo&apos;yish</Button>)}
    </Modal>
  );
}

function ItemCard({ i, section, income, canPlan, accounts, cats, today, planHref, onMoved }: { onMoved: () => void; i: GridItem; section: Sec; income: boolean; canPlan: boolean; accounts: PayAccount[]; cats: PayCat[]; today: string; planHref: string }) {
  const [edit, setEdit] = useState(false);
  const plan = i.ref?.refType === "PlannedFlow" ? i.ref : null;
  return (
    <div className={cn("rounded-lg border px-3 py-2 text-[13px]", i.overdue ? "border-red-200 bg-red-50" : "border-slate-200")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0"><b>{dmy(i.due)}</b>{i.overdue && <span className="text-red-600"> · muddati o&apos;tgan</span>}<div className="text-slate-600">{i.what}</div></div>
        <b className="tabular whitespace-nowrap">{fmtNum(i.amount)}</b>
      </div>
      <div className="mt-1.5 flex flex-wrap items-start gap-2">
        {i.ref && accounts.length > 0 && <CalendarPayForm refType={i.ref.refType} refId={i.ref.refId} income={income} amount={i.amount} category={i.ref.category} today={today} accounts={accounts} cats={cats} />}
        {plan && canPlan && <button type="button" onClick={() => setEdit((e) => !e)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"><Pencil size={13} /> Ko&apos;chirish / tuzatish</button>}
        {plan && canPlan && <ReasonButton label="Bekor qilish" run={async (why) => { const fd = new FormData(); fd.set("id", plan.refId); fd.set("status", "CANCELLED"); fd.set("reason", why); return closePlannedAction(undefined, fd); }} />}
        {i.ref?.refType === "RecurringPayment" && canPlan && <Link href={planHref} className="px-1.5 py-1 text-xs text-slate-500 hover:text-slate-900 hover:underline">Doimiy to&apos;lov — To&apos;lov rejasida o&apos;zgaradi</Link>}
        {!i.ref && i.href && <Link href={i.href} className="px-1.5 py-1 text-xs text-slate-500 hover:text-slate-900 hover:underline">Hujjatni ochish</Link>}
      </div>
      {edit && plan && <EditForm i={i} id={plan.refId} section={section} onDone={onMoved} />}
    </div>
  );
}

/** Forma holati: saqlangach sahifa yangilanadi. `<form action>` xatoda maydonlarni tozalaydi — onSubmit + startTransition. */
function useSave(action: (p: ActionState, fd: FormData) => Promise<ActionState>, onDone: () => void) {
  const [state, run, pending] = useActionState(action, undefined);
  const router = useRouter();
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  useEffect(() => { if (state?.ok) { router.refresh(); done.current(); } }, [state, router]);
  return { state, pending, onSubmit: (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => run(fd)); } };
}

const KindSelect = ({ value }: { value: Sec }) => (
  <Field label="Pul turi *"><Select name="payKind" defaultValue={value}><option value="BANK">Perechisleniye</option><option value="CASH">Naqd</option></Select></Field>
);

function EditForm({ i, id, section, onDone }: { i: GridItem; id: string; section: Sec; onDone: () => void }) {
  const f = useSave(editGridPlanAction, onDone);
  return (
    <form onSubmit={f.onSubmit} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3 [&>*]:min-w-0">
      <input type="hidden" name="id" value={id} />
      <Field label="Sana *"><Input name="date" type="date" defaultValue={i.due} required /></Field>
      <Field label="Summa *" hint={i.paid ? `shundan ${fmtNum(i.paid)} to'langan` : undefined}><MoneyInput name="amount" defaultValue={String(i.full ?? i.amount)} required ariaLabel="Summa" /></Field>
      <KindSelect value={section} />
      <Field label="Izoh" className="sm:col-span-3"><Input name="note" maxLength={300} defaultValue={i.note ?? ""} /></Field>
      <div className="flex items-center justify-between gap-2 sm:col-span-3"><FormError error={f.state?.error} /><Button size="sm" className="ml-auto" disabled={f.pending}>{f.pending ? "Saqlanmoqda…" : "Saqlash"}</Button></div>
    </form>
  );
}

function PlanForm({ row, section, flow, date, min, amount, cats, onDone }: { row?: GridRow; section: Sec; flow: Flow; date: string; min: string; amount: number; cats: PayCat[]; onDone: () => void }) {
  const f = useSave(addGridPlanAction, onDone);
  const [monthly, setMonthly] = useState(false);
  const other = !row?.party;
  return (
    <form onSubmit={f.onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-3 [&>*]:min-w-0">
      <input type="hidden" name="flow" value={flow} />
      <input type="hidden" name="who" value={row?.party?.who ?? ""} />
      <input type="hidden" name="partyId" value={row?.party?.id ?? ""} />
      {row ? <input type="hidden" name="name" value={row.name} /> : (
        <Field label={flow === "in" ? "Kimdan *" : "Kimga / nima uchun *"} className="sm:col-span-3"><Input name="name" maxLength={160} required autoFocus /></Field>
      )}
      <Field label={flow === "in" ? "Qachon tushadi *" : "Qachon to'laymiz *"}><Input name="date" type="date" min={min} defaultValue={date} required /></Field>
      <Field label="Summa *"><MoneyInput name="amount" defaultValue={amount >= 1 ? String(Math.round(amount)) : ""} required ariaLabel="Summa" /></Field>
      <KindSelect value={section} />
      {other && (
        <Field label={monthly ? "Kategoriya *" : "Kategoriya"} className="sm:col-span-3">
          <Select name="category" defaultValue="" required={monthly}><option value="">Tanlanmagan</option>{cats.map((c) => <option key={c.name}>{c.name}</option>)}</Select>
        </Field>
      )}
      <Field label="Izoh" className="sm:col-span-3"><Input name="note" maxLength={300} /></Field>
      {!row && flow === "out" && <div className="sm:col-span-3"><Checkbox name="monthly" value="1" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} label="Har oy shu kuni takrorlanadi (oylik, kredit, soliq, svet)" /></div>}
      <div className="flex items-center justify-between gap-2 sm:col-span-3">
        <FormError error={f.state?.error} />
        <Button className="ml-auto" disabled={f.pending}>{f.pending ? <Loader2 size={15} className="animate-spin" /> : <CalendarPlus size={15} />} Grafikka qo&apos;yish</Button>
      </div>
    </form>
  );
}

function KindSwitch({ row }: { row: GridRow }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const router = useRouter();
  const to: Sec = row.section === "BANK" ? "CASH" : "BANK";
  return (
    <>
      <button type="button" disabled={pending} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        onClick={() => start(async () => { const r = await setGridRowKindAction({ supplierId: row.party?.who === "supplier" ? row.party.id : undefined, recurringIds: row.recurringIds }, to); if (r?.error) setError(r.error); else router.refresh(); })}>
        {pending ? <Loader2 size={12} className="animate-spin" /> : <ArrowRightLeft size={12} />} {SEC[to]}ga o&apos;tkazish
      </button>
      <FormError error={error} />
    </>
  );
}
