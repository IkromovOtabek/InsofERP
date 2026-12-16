import Link from "next/link";
import { Boxes, Factory, Package, Recycle, Scale, Search, TriangleAlert } from "lucide-react";
import { finishedTotal, type FinishedReport, type FinishedTotal, type RawBalance, type RawRow } from "@/lib/fin-report/sklad";
import type { SP } from "../shell";
import { fmtNum, isoDate, moneyShort, pct } from "@/lib/format";
import { Badge, Card, CardHeader, InfoButton, Input, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { ExcelButton } from "@/app/(app)/logistika/excel-button";
import { cn } from "@/lib/utils";
import { MonthBar, monthTitle } from "../month-bar";
import { DRILL_LINK, DrillPanel } from "@/components/drill-panel";
import { sortDrill, type Drill } from "@/lib/drill";
import type { StockDrillKind } from "@/lib/stock-drill";

/** Tahlil → Ombor: «Insof 2026» sklad varaqlari (`lib/fin-report/sklad.ts`). */
const N = ({ v, frac = 0, className }: { v: number | null; frac?: number; className?: string }) =>
  v == null || Math.abs(v) < (frac ? 0.0005 : 0.5) ? <span className="text-slate-300">—</span> : <span className={className}>{fmtNum(v, frac)}</span>;
const dm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
/** «YYYY-MM» oyining oxirgi kuni (YYYY-MM-DD). */
const monthEnd = (m: string) => isoDate(new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0));
const qs = (o: Record<string, string | undefined>) => { const s = new URLSearchParams(Object.entries(o).filter((kv): kv is [string, string] => !!kv[1])).toString(); return s ? `?${s}` : ""; };
/** Son — bosilsa shu qatorning sklad harakatlari (raqam manbasi paneli, `lib/stock-drill.ts`). Nol bosilmaydi. */
const DN = ({ v, href, className }: { v: number | null; href: string; className?: string }) =>
  v == null || Math.abs(v) < 0.5 ? <N v={v} /> : <Link href={href} scroll={false} title="Qayerdan kelgan — bosing" className={DRILL_LINK}><N v={v} className={className} /></Link>;

// ───────────────────── Xom-ashyo balansi ─────────────────────

const diffCls = (r: Pick<RawRow, "diff" | "diffPct">) => (r.diffPct == null || Math.abs(r.diffPct) < 2 ? "" : r.diff > 0 ? "font-semibold text-red-600" : "font-semibold text-amber-700");
/** Holat filtri (`holat`): normadan ortiq / kam sarf (±2% — `diffCls` bilan bir xil chegara). */
const RAW_STATE = { ortiq: "Normadan ortiq", kam: "Normadan kam", norma: "Normada" } as const;
type RawState = keyof typeof RAW_STATE;
const rawState = (x: RawRow): RawState => (x.diffPct == null || Math.abs(x.diffPct) < 2 ? "norma" : x.diff > 0 ? "ortiq" : "kam");

const filterChip = (on: boolean, href: string, label: string, count?: number) => (
  <Link key={label} href={href} className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium", on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>
    {label}{count != null && <span className={cn("tabular text-xs", on ? "text-white/70" : "text-slate-400")}>{count}</span>}
  </Link>
);

export function RawBalanceView({ r, sp, base, drill }: { r: RawBalance; sp: SP; base: string; drill?: Drill | null }) {
  const close = new Date(r.to.getTime() - 1);
  const d1 = dm(r.from), d2 = dm(close.getTime() > Date.now() ? new Date() : close);
  const scrapKg = Math.max(0, Number(sp.otxod) || 0);
  // Otxod (metallom) — armatura guruhiga; armatura bo'lmasa birinchi jami qatorli guruhga
  const scrapGroup = r.groups.find((g) => g.total && /armatura/i.test(g.group)) ?? r.groups.find((g) => g.total) ?? null;
  const st = scrapGroup?.total ?? null;
  const scrapPrice = scrapGroup ? (() => { const ps = scrapGroup.rows.map((x) => x.price).filter((p): p is number => p != null); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : null; })() : null;
  const unexplainedKg = st ? st.diff - scrapKg : 0;
  // Filtrlar: guruh va holat (Tayyor mahsulot sahifasidagi kabi chiplar)
  const groupNames = r.groups.map((g) => g.group);
  const group = sp.guruh && groupNames.includes(sp.guruh) ? sp.guruh : undefined;
  const state = sp.holat && sp.holat in RAW_STATE ? (sp.holat as RawState) : undefined;
  const q = sp.q?.trim().toLowerCase();
  const keepRow = (x: RawRow) => (!group || x.group === group) && (!state || rawState(x) === state) && (!q || x.name.toLowerCase().includes(q));
  const groups = r.groups.filter((g) => !group || g.group === group).map((g) => ({ ...g, rows: g.rows.filter(keepRow), total: state || q ? null : g.total })).filter((g) => g.rows.length > 0);
  const rows = groups.flatMap((g) => g.rows);
  const filtered = !!(group || state || q);
  const diffSum = filtered ? rows.reduce((a, x) => a + (x.diffSum ?? 0), 0) : r.diffSum;
  const inGroup = r.rows.filter((x) => !group || x.group === group);
  const href = (o: Record<string, string | undefined>) => `${base}${qs({ oy: sp.oy, otxod: sp.otxod, guruh: group, holat: state, q: sp.q, ...o })}`;
  const dh = (kind: StockDrillKind, id: string) => href({ drill: kind, mat: id });
  const worst = [...rows].filter((x) => x.diffSum != null && Math.abs(x.diffSum) >= 1).sort((a, b) => Math.abs(b.diffSum!) - Math.abs(a.diffSum!))[0];
  const sheet = (x: Omit<RawRow, "id" | "price"> & { price: number | null }) => ({
    Material: x.name, Birlik: x.unit, [`Oy boshi qoldiq (${d1})`]: x.open, "Kirim (oy davomida)": x.received, [`Oy oxiri qoldiq (${d2})`]: x.close, "Haqiqiy sarf": x.fact,
    "Norma: sotilganga": x.normSold, "Norma: omborda qolgan": x.normStock, "Norma jami": x.norm, "Qolishi kerak edi": x.shouldRemain,
    "Farq: normadan ortiq sarf": x.diff, "Farq, %": x.diffPct != null ? Math.round(x.diffPct * 10) / 10 : null, "Narx, so'm": x.price, "Farq, so'm": x.diffSum,
  });
  const line = (x: RawRow | (Omit<RawRow, "id" | "price"> & { price: null }), total = false) => (
    <Tr key={total ? `t:${x.name}` : (x as RawRow).id} className={total ? "bg-violet-50/70 font-semibold [&>td]:text-slate-900" : undefined}>
      <Td className="min-w-40">{x.name}</Td>
      <Td>{x.unit}</Td>
      {total ? <>
        <Td right><N v={x.open} /></Td>
        <Td right className="bg-amber-50/60"><N v={x.received} /></Td>
        <Td right><N v={x.close} /></Td>
        <Td right className="font-semibold text-slate-900"><N v={x.fact} /></Td>
      </> : <>
        <Td right><DN v={x.open} href={dh("open", (x as RawRow).id)} /></Td>
        <Td right className="bg-amber-50/60"><DN v={x.received} href={dh("in", (x as RawRow).id)} /></Td>
        <Td right><DN v={x.close} href={dh("close", (x as RawRow).id)} /></Td>
        <Td right className="font-semibold text-slate-900"><DN v={x.fact} href={dh("out", (x as RawRow).id)} /></Td>
      </>}
      <Td right><N v={x.normSold} /></Td>
      <Td right><N v={x.normStock} /></Td>
      <Td right className="font-semibold text-slate-900"><N v={x.norm} /></Td>
      <Td right><N v={x.shouldRemain} /></Td>
      <Td right><N v={x.diff} className={diffCls(x)} /></Td>
      <Td right>{x.diffPct == null ? <span className="text-slate-300">—</span> : <span className={diffCls(x)}>{pct(x.diffPct)}</span>}</Td>
      <Td right><N v={x.price} /></Td>
      <Td right><N v={x.diffSum} className={cn("font-semibold", x.diffSum != null && x.diffSum > 0 ? "text-red-600" : "text-amber-700")} /></Td>
    </Tr>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[17px] font-bold text-slate-900">
          Xom-ashyo balansi — {monthTitle(r.month)}
          <InfoButton title="Xom-ashyo balansi" className="ml-1">
            <p>Haqiqiy sarf = oy boshi + kirim − oy oxiri · Norma = retsept bo&apos;yicha.</p>
            <p>Norma: sotilganga — retsept × sotilgan beton (zameslar) va jo&apos;natilgan buyumlar; omborda qolgan — retsept × (ishlab chiqarilgan − jo&apos;natilgan) buyumlar.</p>
            <p>Narx — kirimlar bo&apos;yicha o&apos;rtacha tannarx (sklad bilan bir xil). Kirim va qoldiqlar Sklad aylanmasidan olinadi.</p>
          </InfoButton>
        </h2>
      </div>
      <MonthBar base={base} month={r.month} keep={{ otxod: sp.otxod, guruh: group, holat: state, q: sp.q }}>
        <ExcelButton file={`Xom-ashyo balansi ${r.month}`} sheets={[{ name: "Xom-ashyo balansi", rows: groups.flatMap((g) => [...g.rows.map(sheet), ...(g.total ? [sheet(g.total)] : [])]) }]} />
      </MonthBar>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Normadan farq, so'm" value={moneyShort(diffSum)} hint={diffSum > 0 ? "normadan ortiq sarflangan" : "normadan kam sarflangan"} icon={TriangleAlert} tone={diffSum > 0 ? "danger" : "success"} href={href({ holat: diffSum > 0 ? "ortiq" : "kam" })} />
        <StatCard label="Eng katta farq" value={worst ? moneyShort(worst.diffSum!) : "—"} hint={worst ? `${worst.name} · ${worst.diffPct != null ? pct(worst.diffPct) : "—"}` : undefined} icon={Scale} tone={worst && worst.diffSum! > 0 ? "warning" : "default"} href={worst ? `/stock?tab=moves&material=${worst.id}` : undefined} />
        <StatCard label="Materiallar" value={fmtNum(rows.length)} hint={`normadan 5% dan ortiq: ${rows.filter((x) => (x.diffPct ?? 0) > 5).length}`} icon={Boxes} href="/stock?tab=balance" />
        <StatCard label="Metallom sotuvidan tushum" value={moneyShort(r.scrap.income)} hint={r.scrap.incomeCount ? `${r.scrap.incomeCount} ta kirim («metallom» yozilgan)` : "izohida «metallom» deb yozilgan kirim yo'q"} icon={Recycle} tone="info" href={`/cashflow?tab=INCOME&from=${r.month}-01&to=${monthEnd(r.month)}`} />
      </div>

      <div className="space-y-2">
        <form method="get" action={base} className="flex flex-wrap items-center gap-2">
          {Object.entries({ oy: sp.oy, otxod: sp.otxod, guruh: group, holat: state }).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
          <label className="relative min-w-52 flex-1 sm:max-w-72">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <Input name="q" defaultValue={sp.q ?? ""} placeholder="Material nomi…" className="h-9 pl-9" />
          </label>
          {filtered && <Link href={`${base}${qs({ oy: sp.oy, otxod: sp.otxod })}`} className="text-[13px] font-medium text-slate-600 underline">Filtrni tozalash</Link>}
        </form>
        {groupNames.length > 1 && <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-xs font-medium text-slate-500">Guruh:</span>{filterChip(!group, href({ guruh: undefined }), "Hammasi", r.rows.length)}{r.groups.map((g) => filterChip(group === g.group, href({ guruh: g.group }), g.group, g.rows.length))}</div>}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-slate-500">Holat:</span>
          {filterChip(!state, href({ holat: undefined }), "Hammasi", inGroup.length)}
          {(Object.keys(RAW_STATE) as RawState[]).map((k) => filterChip(state === k, href({ holat: k }), RAW_STATE[k], inGroup.filter((x) => rawState(x) === k).length))}
        </div>
      </div>

      <Table maxHeight="70vh">
        <thead>
          <tr>
            <Th>Material</Th><Th>Birlik</Th><Th right>Oy boshi qoldiq ({d1})</Th><Th right className="text-amber-700">Kirim (oy davomida)</Th><Th right>Oy oxiri qoldiq ({d2})</Th>
            <Th right>Haqiqiy sarf</Th><Th right>Norma: sotilganga</Th><Th right>Norma: omborda qolgan</Th><Th right>Norma jami</Th><Th right>Qolishi kerak edi</Th>
            <Th right>Farq: normadan ortiq sarf</Th><Th right>Farq, %</Th><Th right>Narx, so&apos;m</Th><Th right>Farq, so&apos;m</Th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => [...g.rows.map((x) => line(x)), ...(g.total ? [line(g.total, true)] : [])])}
          {rows.length === 0 && <tr><td colSpan={14} className="px-4 py-10 text-center text-sm text-slate-500">{filtered ? "Filtr bo'yicha material topilmadi" : "Retseptdagi materiallar bo'yicha harakat yo'q"}</td></tr>}
        </tbody>
      </Table>

      {st && (
        <Card>
          <CardHeader title={`${scrapGroup!.group} otxodi (metallom)`} icon={Recycle} info="Oyda chiqqan otxod normadan ortiq sarfning bir qismini izohlaydi — qolgani izohlanmagan farq" />
          <form method="get" action={base} className="mb-4 flex flex-wrap items-end gap-2">
            <input type="hidden" name="oy" value={r.month} />
            <label className="text-xs text-slate-500">Otxod, {st.unit} (oy uchun)
              <Input type="number" name="otxod" min={0} step="any" defaultValue={sp.otxod ?? ""} placeholder="masalan, 9000" className="mt-1 h-9 w-44" />
            </label>
            <button className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">Hisoblash</button>
          </form>
          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2 xl:grid-cols-4">
            {[
              ["Normadan ortiq sarf", `${fmtNum(st.diff)} ${st.unit}`, ""],
              ["Otxodsiz ortiq sarf", `${fmtNum(unexplainedKg)} ${st.unit}`, unexplainedKg > 0 ? "text-red-600" : ""],
              ["Otxodsiz ortiq sarf, %", st.norm > 0 ? pct((unexplainedKg / st.norm) * 100) : "—", unexplainedKg > 0 ? "text-red-600" : ""],
              ["Izohlanmagan farq, so'm", scrapPrice != null ? fmtNum(unexplainedKg * scrapPrice) : "—", unexplainedKg > 0 ? "text-red-600" : ""],
            ].map(([k, v, c]) => (
              <div key={k} className="rounded-xl bg-slate-50 px-3 py-2.5">
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className={cn("mt-0.5 text-[17px] font-bold tabular text-slate-900", c)}>{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      {drill && <DrillPanel drill={drill} closeHref={href({})} />}
    </div>
  );
}

// ───────────────────── Tayyor mahsulot ─────────────────────

/** Ikki qatorli ustun sarlavhasi: nomi va ostida kichik izoh */
const H = ({ t, s }: { t: string; s: string }) => (
  <span className="inline-flex flex-col leading-tight"><span>{t}</span><span className="text-[11px] font-normal text-slate-400">{s}</span></span>
);

type FRow = FinishedReport["rows"][number];
/** Jami qatordagi son → panel: shu ustun qaysi mahsulotlardan yig'ilgani (`prod=jami`) */
const TOTAL_KEY: Partial<Record<StockDrillKind, keyof FinishedTotal>> = {
  open: "open", produced: "produced", other_in: "otherIn", defect: "defect", shipped: "shipped", other_out: "otherOut", chiqim: "out", close: "close",
};
const TOTAL_LABEL: Partial<Record<StockDrillKind, string>> = {
  open: "Oy boshi qoldig'i", produced: "Ishlab chiqarildi", other_in: "Boshqa kirim", defect: "Brak", shipped: "Sotildi", other_out: "Boshqa chiqim", chiqim: "Jami chiqim", close: "Oy oxiri qoldig'i",
};

/** Sahifa filtri (guruh, brigada) bo'yicha qatorlar — jadval va jami paneli bir xil ro'yxatdan */
function finishedRows(r: FinishedReport, sp: SP) {
  const group = sp.guruh && r.groups.includes(sp.guruh) ? sp.guruh : undefined;
  const brigade = sp.brigada && r.brigades.includes(sp.brigada) ? sp.brigada : undefined;
  // Brigada tanlansa — qatordagi sonlar shu brigada omboriniki (butun mahsulotniki emas); qiymat ham shu qoldiqdan
  const rows: FRow[] = r.rows.filter((x) => (!group || x.group === group) && (!brigade || x.byBrigade[brigade]))
    .map((x) => {
      const b = brigade ? x.byBrigade[brigade]! : null;
      if (!b) return x;
      const c = Math.max(0, b.close);
      return { ...x, ...b, brigades: x.brigades.filter((y) => y.name === brigade), valueCost: x.cost != null ? Math.round(c * x.cost * 100) / 100 : 0, valuePrice: Math.round(c * x.price * 100) / 100 };
    });
  return { rows, group, brigade };
}
const finishedHref = (base: string, sp: SP, group: string | undefined, brigade: string | undefined) =>
  (o: Record<string, string | undefined>) => `${base}${qs({ oy: sp.oy, kor: sp.kor, guruh: group, brigada: brigade, ...o })}`;

/** Jami qatordagi son bosilganda: ustun qiymati mahsulotlar bo'yicha (har biri o'z sklad harakatlariga olib boradi) */
export function finishedTotalDrill(r: FinishedReport, sp: SP, base: string, kind: StockDrillKind): Drill | null {
  const key = TOTAL_KEY[kind];
  if (!key) return null;
  const { rows, group, brigade } = finishedRows(r, sp);
  const href = finishedHref(base, sp, group, brigade);
  const value = finishedTotal(rows)[key];
  const items = rows.filter((x) => Math.abs(x[key]) > 0.0005).map((x) => ({
    date: null, title: x.name, amount: x[key], href: href({ drill: kind, prod: x.id }),
    sub: [x.group, x.brigades.length ? x.brigades.map((b) => `${b.name} · ${fmtNum(b.qty)}`).join(", ") : null].filter(Boolean).join(" · "),
  }));
  return {
    title: `Jami — ${TOTAL_LABEL[kind]}${group ? ` · ${group}` : ""}${brigade ? ` · ${brigade}` : ""}`, period: monthTitle(r.month), value, isQty: true, unit: "dona",
    parts: [], items: sortDrill(items), note: `${items.length} ta mahsulot. Mahsulot nomini bosing — shu son qaysi sklad yozuvlaridan chiqqani ko'rinadi.`,
  };
}

/** Rangli ustunlar: sarlavha va katak bir xil tusda — kirim yashil, brak qizil, sotildi ko'k, oy oxiri qoldig'i to'q */
const COL = {
  produced: { th: "bg-emerald-50 text-emerald-800", td: "bg-emerald-50/50" },
  defect: { th: "bg-red-50 text-red-800", td: "bg-red-50/50" },
  shipped: { th: "bg-sky-50 text-sky-800", td: "bg-sky-50/50" },
  out: { th: "bg-slate-100 text-slate-700", td: "bg-slate-50/70" },
  close: { th: "bg-violet-100 text-violet-900", td: "bg-violet-50/70" },
} as const;
const sticky = "sticky left-0 z-[1]";

export function FinishedView({ r, sp, base, drill }: { r: FinishedReport; sp: SP; base: string; drill?: Drill | null }) {
  const { rows, group, brigade } = finishedRows(r, sp);
  const t = finishedTotal(rows);
  // Boshqa kirim / chiqim (inventarizatsiya, boshlang'ich qoldiq, brigada tanlanganda ko'chirish) — bo'lsa ustun chiqadi
  const hasIn = rows.some((x) => Math.abs(x.otherIn) > 0.0005), hasOut = rows.some((x) => Math.abs(x.otherOut) > 0.0005);
  const cols = 10 + (hasIn ? 1 : 0) + (hasOut ? 1 : 0) + 3;
  // Ustun sarlavhasidagi sanalar: «Qoldiq 01.12» va «Qoldiq 31.12»
  const mm = r.month.slice(5), d1 = `01.${mm}`, dEnd = `${monthEnd(r.month).slice(8)}.${mm}`;
  const chip = (on: boolean, href: string, label: string) => (
    <Link key={label} href={href} className={cn("rounded-full border px-3 py-1 text-[13px] font-medium", on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>{label}</Link>
  );
  const href = finishedHref(base, sp, group, brigade);
  const dh = (kind: StockDrillKind, id: string) => href({ drill: kind, prod: id });
  // Guruh bo'yicha bo'lim: guruh tanlanmagan va bir nechta bo'lsa — har guruh oxirida oraliq jami (bosilsa — shu guruh jami paneli)
  const sections = !group && new Set(rows.map((x) => x.group)).size > 1
    ? [...new Set(rows.map((x) => x.group))].map((g) => ({ g, rows: rows.filter((x) => x.group === g) }))
    : [{ g: null as string | null, rows }];
  const minus = rows.filter((x) => x.close < -0.0005).length;

  /** Jami / oraliq jami qatori: har son bosiladi (`prod=jami`) */
  const totalCells = (s: FinishedTotal, h: (kind: StockDrillKind) => string) => <>
    <td className="text-right"><DN v={s.open} href={h("open")} /></td>
    <td className={cn("text-right", COL.produced.td)}><DN v={s.produced} href={h("produced")} className="text-emerald-800" /></td>
    {hasIn && <td className="text-right"><DN v={s.otherIn} href={h("other_in")} /></td>}
    <td className={cn("text-right", COL.defect.td)}><DN v={s.defect} href={h("defect")} className="text-red-700" /></td>
    <td className={cn("text-right", COL.shipped.td)}><DN v={s.shipped} href={h("shipped")} className="text-sky-800" /></td>
    {hasOut && <td className="text-right"><DN v={s.otherOut} href={h("other_out")} className="text-amber-700" /></td>}
    <td className={cn("text-right", COL.out.td)}><DN v={s.out} href={h("chiqim")} /></td>
    <td className={cn("text-right", COL.close.td)}><DN v={s.close} href={h("close")} className={s.close < 0 ? "text-red-600" : "text-violet-900"} /></td>
    <td /><td />
    <td className="text-right"><N v={s.valueCost} /></td><td className="text-right"><N v={s.valuePrice} /></td>
  </>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[17px] font-bold text-slate-900">
          Tayyor mahsulot — {monthTitle(r.month)}
          <InfoButton title="Tayyor mahsulot" className="ml-1">
            <p>Qoldiq oy boshida + ishlab chiqarildi + boshqa kirim − jami chiqim = qoldiq oy oxirida. Jami chiqim = brak + sotildi + boshqa chiqim.</p>
            <p>Sotildi — reys bilan jo&apos;natilgan va Realizatsiyadagi reyssiz sotuv (obyektdan qaytgani ayirilgan).</p>
            <p>Qizil minus qoldiq — hovliga kiritilganidan ko&apos;p sotilgan: ishlab chiqarilgani kiritilmagan yoki sotuvda boshqa nomdagi mahsulot tanlangan. Sonni bosib, qaysi yozuvlardan chiqqanini ko&apos;ring.</p>
            <p>Jami va guruh jami qatoridagi son ham bosiladi — shu son qaysi mahsulotlardan yig&apos;ilgani chiqadi.</p>
            <p>Brak — sex sahifasi, brigadir ilovasi yoki «Tayyor mahsulot qo&apos;shish» → «Brak» varag&apos;ida yozilgani (hovlidan hisobdan chiqadi).</p>
            <p>Dona mahsulot (beton omborda turmaydi). Ishlab chiqarildi — brigada topshirig&apos;i va brigada «Qo&apos;lda qo&apos;shildi» kirimi; jo&apos;natildi — reyslar (obyektdan qaytgani ayirilgan). «Kim ishlab chiqardi» — shu oyda ishlab chiqargan brigadalar (miqdori bilan); shu oy ishlab chiqarilmagan mahsulotda «—». Brigada tanlansa, sonlar shu brigada omboriniki. Tannarx — kirim narxi, bo&apos;lmasa retsept tannarxi.</p>
          </InfoButton>
        </h2>
      </div>
      <MonthBar base={base} month={r.month} keep={{ kor: sp.kor, guruh: group, brigada: brigade }}>
        <ExcelButton file={`Tayyor mahsulot ${r.month}`} sheets={[{ name: "Tayyor mahsulot", rows: rows.map((x) => ({
          Mahsulot: x.name, "Kim ishlab chiqardi": x.brigades.map((b) => b.name).join(", "), Guruh: x.group, [`Qoldiq ${d1}`]: x.open, "Ishlab chiqarildi": x.produced,
          "Boshqa kirim": x.otherIn || null, Brak: x.defect || null, Sotildi: x.shipped, "Boshqa chiqim": x.otherOut || null, "Jami chiqim": x.out, [`Qoldiq ${dEnd}`]: x.close, "Tannarx narxi (1 dona)": x.cost, "Sotuv narxi (1 dona)": x.price, "Qiymati (tannarxda)": x.valueCost, "Qiymati (sotuv narxida)": x.valuePrice,
        })) }]} />
      </MonthBar>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <StatCard label="Oy oxiri qoldiq" value={`${fmtNum(t.close)} dona`} hint={`oy boshida ${fmtNum(t.open)} dona${minus ? ` · minusda ${minus} ta` : ""}`} icon={Package} tone={minus ? "warning" : undefined} href={href({ drill: "close", prod: "jami" })} />
        <StatCard label="Ishlab chiqarildi" value={`${fmtNum(t.produced)} dona`} hint={t.produced > 0 ? `brak ${pct((t.defect / t.produced) * 100)}` : "oy davomida"} icon={Factory} tone="brand" href={href({ drill: "produced", prod: "jami" })} />
        <StatCard label="Jami chiqim" value={`${fmtNum(t.out)} dona`} hint={`brak ${fmtNum(t.defect)} · sotildi ${fmtNum(t.shipped)}${t.otherOut ? ` · boshqa ${fmtNum(t.otherOut)}` : ""}`} icon={TriangleAlert} tone={t.defect > 0 ? "danger" : undefined} href={href({ drill: "chiqim", prod: "jami" })} />
        <StatCard label="Qiymati (tannarxda)" value={moneyShort(t.valueCost)} hint={fmtNum(t.valueCost)} icon={Boxes} href="#tayyor" />
        <StatCard label="Qiymati (sotuv narxida)" value={moneyShort(t.valuePrice)} hint={t.valueCost ? `ustama ${moneyShort(t.valuePrice - t.valueCost)}` : fmtNum(t.valuePrice)} icon={Boxes} tone="success" href="#tayyor" />
      </div>

      {(r.groups.length > 1 || r.brigades.length > 0) && (
        <div className="space-y-2">
          {r.groups.length > 1 && <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-xs font-medium text-slate-500">Guruh:</span>{chip(!group, href({ guruh: undefined }), "Hammasi")}{r.groups.map((g) => chip(group === g, href({ guruh: g }), g))}</div>}
          {r.brigades.length > 0 && <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-xs font-medium text-slate-500">Brigada:</span>{chip(!brigade, href({ brigada: undefined }), "Hammasi")}{r.brigades.map((b) => chip(brigade === b, href({ brigada: b }), b))}</div>}
        </div>
      )}

      <div id="tayyor" className="scroll-mt-20">
        <Table maxHeight="72vh">
          <thead>
            <tr>
              <Th className="left-0 z-[3] min-w-48">Mahsulot</Th><Th><H t="Kim ishlab chiqardi" s="brigada · dona, shu oyda" /></Th><Th>Guruh</Th>
              <Th right><H t={`Qoldiq ${d1}`} s="oy boshida hovlida" /></Th>
              <Th right className={COL.produced.th}><H t="+ Ishlab chiqarildi" s="brigadalar kiritgan" /></Th>
              {hasIn && <Th right className="text-emerald-700"><H t="+ Boshqa kirim" s="inventarizatsiya, qo'lda" /></Th>}
              <Th right className={COL.defect.th}><H t="− Brak" s="hisobdan chiqdi" /></Th>
              <Th right className={COL.shipped.th}><H t="− Sotildi" s="reys va reyssiz sotuv" /></Th>
              {hasOut && <Th right className="text-amber-700"><H t="− Boshqa chiqim" s="inventarizatsiya, qo'lda" /></Th>}
              <Th right className={COL.out.th}><H t="Jami chiqim" s="brak + sotildi + boshqa" /></Th>
              <Th right className={COL.close.th}><H t={`= Qoldiq ${dEnd}`} s="oy oxirida hovlida" /></Th>
              <Th right><H t="Tannarx" s="1 dona" /></Th><Th right><H t="Sotuv narxi" s="1 dona" /></Th>
              <Th right><H t="Qoldiq qiymati" s="tannarxda" /></Th><Th right><H t="Qoldiq qiymati" s="sotuv narxida" /></Th>
            </tr>
          </thead>
          <tbody>
            {sections.map((sec) => [
              ...sec.rows.map((x) => {
                const neg = x.close < -0.0005;
                return (
                  <Tr key={x.id} className={neg ? "bg-red-50/60" : undefined}>
                    <Td className={cn(sticky, "min-w-48", neg ? "bg-red-50" : "bg-white")}><Link href={`/stock/products/${x.id}`} className="font-medium text-slate-900 hover:underline">{x.name}</Link></Td>
                    <Td>{x.brigades.length ? <div className="flex flex-wrap gap-1">{x.brigades.map((b) => <Badge key={b.name} color="slate" dot={false}>{b.name} · {fmtNum(b.qty)}</Badge>)}</div> : <span className="text-slate-300">—</span>}</Td>
                    <Td className="whitespace-nowrap text-slate-500">{x.group}</Td>
                    <Td right className="text-slate-600"><DN v={x.open} href={dh("open", x.id)} /></Td>
                    <Td right className={COL.produced.td}><DN v={x.produced} href={dh("produced", x.id)} className="font-medium text-emerald-800" /></Td>
                    {hasIn && <Td right><DN v={x.otherIn} href={dh("other_in", x.id)} /></Td>}
                    <Td right className={COL.defect.td}><DN v={x.defect} href={dh("defect", x.id)} className="font-medium text-red-700" /></Td>
                    <Td right className={COL.shipped.td}><DN v={x.shipped} href={dh("shipped", x.id)} className="font-medium text-sky-800" /></Td>
                    {hasOut && <Td right><DN v={x.otherOut} href={dh("other_out", x.id)} className="text-amber-700" /></Td>}
                    <Td right className={cn("font-medium", COL.out.td)}><DN v={x.out} href={dh("chiqim", x.id)} /></Td>
                    <Td right className={cn("text-[14.5px] font-bold", COL.close.td, neg ? "text-red-600" : "text-violet-950")}><DN v={x.close} href={dh("close", x.id)} /></Td>
                    <Td right className="text-slate-500">{x.cost != null ? fmtNum(x.cost) : <span className="text-xs text-amber-700">tannarx yo&apos;q</span>}</Td>
                    <Td right className="text-slate-500"><N v={x.price} /></Td>
                    <Td right><N v={x.valueCost} /></Td>
                    <Td right><N v={x.valuePrice} /></Td>
                  </Tr>
                );
              }),
              ...(sec.g ? [(
                <tr key={`g:${sec.g}`} className="bg-slate-100/80 font-semibold text-slate-900 [&>td]:whitespace-nowrap [&>td]:border-y [&>td]:border-slate-200 [&>td]:px-4 [&>td]:py-2.5 [&>td]:tabular">
                  <td colSpan={3} className={cn(sticky, "bg-slate-100")}>{sec.g} — jami <span className="ml-1 text-xs font-normal text-slate-500">{sec.rows.length} ta</span></td>
                  {totalCells(finishedTotal(sec.rows), (kind) => href({ guruh: sec.g!, drill: kind, prod: "jami" }))}
                </tr>
              )] : []),
            ])}
            {rows.length === 0 && <tr><td colSpan={cols} className="px-4 py-10 text-center text-sm text-slate-500">Tayyor mahsulot harakati yo&apos;q</td></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot className="sticky bottom-0 z-[2]">
              <tr className="bg-slate-50 text-[14.5px] font-bold text-slate-900 shadow-[0_-1px_0_var(--color-slate-300)] [&>td]:whitespace-nowrap [&>td]:border-t-2 [&>td]:border-slate-300 [&>td]:px-4 [&>td]:py-3 [&>td]:tabular">
                <td colSpan={3} className={cn(sticky, "bg-slate-50")}>JAMI <span className="ml-1 text-xs font-normal text-slate-500">{rows.length} ta mahsulot</span></td>
                {totalCells(t, (kind) => href({ drill: kind, prod: "jami" }))}
              </tr>
            </tfoot>
          )}
        </Table>
      </div>
      {drill && <DrillPanel drill={drill} closeHref={href({})} />}
    </div>
  );
}
