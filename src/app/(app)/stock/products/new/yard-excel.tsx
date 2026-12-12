"use client";

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Plus, Save, Undo2 } from "lucide-react";
import { addStockGrid } from "../actions";
import { ProductPicker, type CatalogGroup, type CatalogProduct } from "@/components/product-picker";
import { Button, SheetTd, SheetTh } from "@/components/ui";
import type { ProductCreate } from "@/lib/catalog";
import type { YardCell, YardMonthBlock, YardMonthRow } from "@/lib/yard-month";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");
const n3 = (v: number) => fmtNum(v, 3);
/** Nol — bo'sh (Excel'dagidek), qoldiq esa 0 ham ko'rinadi */
const blank = (v: number) => (Math.abs(v) < 0.0005 ? "" : n3(v));
const key = (b: string, p: string, d: number) => `${b}|${p}|${d}`;
/** Yopishqoq chap ustunlar: № va mahsulot nomi */
const STICKY_NO = "sticky left-0 z-[5] w-10 min-w-10 bg-white";
const STICKY_NAME = "sticky left-10 z-[5] w-56 min-w-56 max-w-56 bg-white text-left";
/** O'ngga yopishqoq oy jami (Ishlab ch. / Chiqim / Qoldiq): har ustun 4.5rem, chap chegarasi qalin */
const MONTH_COL = ["sticky right-36 z-[5] w-18 min-w-18 max-w-18 border-l-2 border-l-slate-300", "sticky right-18 z-[5] w-18 min-w-18 max-w-18", "sticky right-0 z-[5] w-18 min-w-18 max-w-18"];

type Shown = { row: YardMonthRow; days: YardCell[]; month: YardCell };

/**
 * «Mahsulot 12» varag'i ko'rinishi: brigada bloklari × oyning har kuni (Ishlab ch. / Chiqim / Qoldiq), oy jami, tannarx va sotuv summasi.
 * Ochiq kunlardagi (bugun va o'tgan 31 kun) «Ishlab ch.» katagi tahrirlanadi: yangi son eskisidan ko'p bo'lsa farqi brigada omboriga kirim
 * bo'ladi (oddiy formadagi kabi — xomashyo retsept bo'yicha sarflanadi, brigada varag'iga tushadi). Kamaytirish bu yerda yo'q.
 */
export function YardExcel({ ym, monthLabel, prevHref, nextHref, days, blocks, today, minDate, warehouses, warehouseId, products, groups, canCreateProduct, showPrices }: {
  ym: string; monthLabel: string; prevHref: string; nextHref: string | null;
  days: number; blocks: YardMonthBlock[];
  /** YYYY-MM-DD: tahrir oynasi */
  today: string; minDate: string;
  warehouses: { id: string; name: string; href: string }[]; warehouseId: string;
  products: CatalogProduct[]; groups: CatalogGroup[]; canCreateProduct: ProductCreate;
  /** Tannarx / sotuv narxi ustunlari */
  showPrices: boolean;
}) {
  const router = useRouter();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<Record<string, string[]>>({});
  const [picker, setPicker] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const iso = (d: number) => `${ym}-${pad(d)}`;
  const editable = (d: number) => iso(d) >= minDate && iso(d) <= today;
  const todayDay = today.startsWith(ym) ? Number(today.slice(8, 10)) : null;
  const dayList = Array.from({ length: days }, (_, i) => i + 1);

  // Bugungi kun ko'rinib tursin (Excel'da oxirgi to'ldirilgan ustunga o'tilgandek)
  useEffect(() => {
    const el = box.current;
    const th = el?.querySelector<HTMLElement>("[data-today]");
    if (el && th) el.scrollLeft = Math.max(0, th.offsetLeft - 264 - el.clientWidth / 3);
  }, [ym]);

  /** Tahrir hisobga olingan qator: Ishlab ch. kiritilgan son bo'yicha, qoldiq qayta yig'iladi */
  const shown = (bid: string, row: YardMonthRow): Shown => {
    let bal = row.open;
    const month: YardCell = { in: 0, out: 0, close: 0 };
    const out = row.days.map((c, i) => {
      const raw = edits[key(bid, row.productId, i + 1)];
      const v = raw === undefined || raw.trim() === "" ? c.in : Number(raw.replace(/\s/g, "").replace(",", "."));
      const inn = Number.isFinite(v) ? v : c.in;
      bal = Math.round((bal + inn - c.out) * 1000) / 1000;
      month.in += inn; month.out += c.out;
      return { in: inn, out: c.out, close: bal };
    });
    month.close = bal;
    return { row, days: out, month };
  };
  const emptyRow = (productId: string): YardMonthRow => {
    const p = byId.get(productId);
    return { productId, name: p?.name ?? "Mahsulot", open: 0, days: dayList.map(() => ({ in: 0, out: 0, close: 0 })), month: { in: 0, out: 0, close: 0 }, cost: null, price: Number(p?.price ?? 0) };
  };
  const blockRows = (b: YardMonthBlock): Shown[] => {
    const bid = b.brigadeId ?? "";
    const have = new Set(b.rows.map((r) => r.productId));
    const rows = [...b.rows, ...(extra[bid] ?? []).filter((id) => !have.has(id)).map(emptyRow)];
    return rows.map((r) => shown(bid, r));
  };
  const sumRows = (rows: Shown[]) => ({
    days: dayList.map((_, i) => rows.reduce((a, r) => ({ in: a.in + r.days[i]!.in, out: a.out + r.days[i]!.out, close: a.close + r.days[i]!.close }), { in: 0, out: 0, close: 0 })),
    month: rows.reduce((a, r) => ({ in: a.in + r.month.in, out: a.out + r.month.out, close: a.close + r.month.close }), { in: 0, out: 0, close: 0 }),
    cost: rows.reduce((a, r) => a + r.month.close * (r.row.cost ?? 0), 0),
    sale: rows.reduce((a, r) => a + r.month.close * r.row.price, 0),
  });

  const changed = Object.entries(edits).filter(([k, v]) => {
    const [bid, pid, d] = k.split("|");
    const row = blocks.find((b) => (b.brigadeId ?? "") === bid)?.rows.find((r) => r.productId === pid);
    const old = row?.days[Number(d) - 1]?.in ?? 0;
    return v.trim() !== "" && Number(v.replace(/\s/g, "").replace(",", ".")) !== old;
  });

  const save = () => {
    const lines: { date: string; productId: string; brigadeId: string; qty: number }[] = [];
    for (const [k, v] of changed) {
      const [bid, pid, d] = k.split("|") as [string, string, string];
      const name = byId.get(pid)?.name ?? "Mahsulot";
      const old = blocks.find((b) => (b.brigadeId ?? "") === bid)?.rows.find((r) => r.productId === pid)?.days[Number(d) - 1]?.in ?? 0;
      const num = Number(v.replace(/\s/g, "").replace(",", "."));
      const at = `${pad(Number(d))}.${ym.slice(5)} · ${name}`;
      if (!Number.isInteger(num) || num < 0) return setMsg({ ok: false, text: `${at}: butun son yozing` });
      if (num < old) return setMsg({ ok: false, text: `${at}: ${n3(old)} dan kamaytirib bo'lmaydi — kamaytirish Sklad → Spisaniye orqali` });
      lines.push({ date: iso(Number(d)), productId: pid, brigadeId: bid, qty: num - old });
    }
    if (!lines.length) return setMsg({ ok: false, text: "O'zgartirilgan katak yo'q" });
    setMsg(null);
    start(async () => {
      const r = await addStockGrid({ warehouseId, clientToken: token, lines });
      if (r?.error) { setMsg({ ok: false, text: r.error }); router.refresh(); return; }
      setEdits({}); setExtra({}); setToken(crypto.randomUUID());
      setMsg({ ok: true, text: r?.note ?? "Saqlandi" });
      router.refresh();
    });
  };

  /** Enter / ↓ — keyingi qatordagi shu kun katagi, ↑ — yuqoridagi (Excel'dagidek) */
  const move = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const dir = e.key === "Enter" || e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const list = [...(box.current?.querySelectorAll<HTMLInputElement>(`input[data-day="${e.currentTarget.dataset.day}"]`) ?? [])];
    list[list.indexOf(e.currentTarget) + dir]?.focus();
  };

  const all: Shown[] = [];
  const priceCols = showPrices ? 4 : 0;
  const width = 2 + days * 3 + 3 + priceCols;

  const cells = (c: YardCell[], strong = false, edit?: { bid: string; pid: string; base: YardCell[] }) => c.map((x, i) => {
    const d = i + 1;
    const tone = d === todayDay ? "yellow" : undefined;
    const k = edit ? key(edit.bid, edit.pid, d) : "";
    return (
      <Fragment key={d}>
        {edit && editable(d) ? (
          <td className={cn("ui-std p-0", d === todayDay && "bg-amber-50", edits[k] !== undefined && edits[k] !== String(edit.base[i]!.in || "") && "bg-sky-100")}>
            <input inputMode="numeric" data-day={d} aria-label={`${pad(d)}.${ym.slice(5)} ishlab chiqarildi`}
              className="h-7 w-14 bg-transparent px-1.5 text-right outline-none focus:bg-white focus:ring-2 focus:ring-brand-400"
              value={edits[k] ?? (edit.base[i]!.in ? String(edit.base[i]!.in) : "")}
              onChange={(e) => { const v = e.target.value.replace(/[^\d]/g, ""); setEdits((s) => ({ ...s, [k]: v })); }}
              onKeyDown={move} />
          </td>
        ) : (
          <SheetTd right tone={tone} strong={strong} className="text-emerald-700">{blank(x.in)}</SheetTd>
        )}
        <SheetTd right tone={tone} strong={strong} className="text-red-600">{blank(x.out)}</SheetTd>
        <SheetTd right tone={tone} strong>{n3(x.close)}</SheetTd>
      </Fragment>
    );
  });
  // Narx ustunlari kunlardan keyin, oy jami esa eng oxirida — o'ng chetga yopishib turadi
  const tail = (m: YardCell, cost: number | null, price: number | null, costSum: number, saleSum: number, strong = false) => (
    <>
      {showPrices && <>
        <SheetTd right muted={cost === null}>{cost === null ? (price === null ? "" : "—") : fmtNum(cost)}</SheetTd>
        <SheetTd right strong={strong}>{blank(costSum)}</SheetTd>
        <SheetTd right>{price ? fmtNum(price) : ""}</SheetTd>
        <SheetTd right strong={strong}>{blank(saleSum)}</SheetTd>
      </>}
      <SheetTd right tone="blue" strong={strong} className={cn(MONTH_COL[0], "text-emerald-700")}>{blank(m.in)}</SheetTd>
      <SheetTd right tone="blue" strong={strong} className={cn(MONTH_COL[1], "text-red-600")}>{blank(m.out)}</SheetTd>
      <SheetTd right tone="blue" strong className={MONTH_COL[2]}>{n3(m.close)}</SheetTd>
    </>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-full border border-slate-200 bg-white">
          <Link href={prevHref} className="rounded-l-full p-2 text-slate-600 hover:bg-slate-100" aria-label="Oldingi oy"><ChevronLeft size={16} /></Link>
          <span className="px-2 text-sm font-semibold text-slate-900">{monthLabel}</span>
          {nextHref ? <Link href={nextHref} className="rounded-r-full p-2 text-slate-600 hover:bg-slate-100" aria-label="Keyingi oy"><ChevronRight size={16} /></Link> : <span className="p-2 text-slate-300"><ChevronRight size={16} /></span>}
        </div>
        {warehouses.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {warehouses.map((w) => <Link key={w.id} href={w.href} className={cn("rounded-full border px-3 py-1.5 text-sm", w.id === warehouseId ? "border-brand-400 bg-brand-50 font-semibold text-slate-900" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>{w.name}</Link>)}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {changed.length > 0 && <Button type="button" variant="ghost" onClick={() => { setEdits({}); setMsg(null); }} disabled={pending}><Undo2 size={16} /> Bekor qilish</Button>}
          <Button type="button" variant="success" onClick={save} disabled={pending}><Save size={16} /> {pending ? "Saqlanmoqda…" : `Saqlash${changed.length ? ` (${changed.length})` : ""}`}</Button>
        </div>
      </div>
      {msg && <div role="status" className={cn("rounded-xl px-3 py-2 text-sm", msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700")}>{msg.text}</div>}

      <div ref={box} lang="ru" className="relative max-w-full overflow-auto overscroll-contain rounded-(--radius-card) border border-slate-200/70 bg-white" style={{ maxHeight: "74vh" }}>
        <table className="border-separate border-spacing-0 font-(family-name:--font-inter) text-[12.5px] tabular text-slate-800">
          <thead className="sticky top-0 z-10">
            <tr>
              <SheetTh rowSpan={2} className={cn(STICKY_NO, "z-20 bg-slate-50")}>№</SheetTh>
              <SheetTh rowSpan={2} className={cn(STICKY_NAME, "z-20 bg-slate-50")}>Nomi mahsulot</SheetTh>
              {dayList.map((d) => <th key={d} colSpan={3} {...(d === todayDay ? { "data-today": "" } : {})} className={cn("border-r border-b border-slate-200 px-2 py-1.5 text-center text-[12.5px] font-semibold whitespace-nowrap", d === todayDay ? "bg-amber-100 text-amber-900" : "bg-slate-50 text-slate-600")}>{pad(d)}.{ym.slice(5)}.{ym.slice(0, 4)}</th>)}
              {showPrices && <><SheetTh rowSpan={2}>Tannarx</SheetTh><SheetTh rowSpan={2}>Summa</SheetTh><SheetTh rowSpan={2}>Sotuv narxi</SheetTh><SheetTh rowSpan={2}>Summa</SheetTh></>}
              <SheetTh colSpan={3} tone="blue" className="sticky right-0 z-20 border-l-2 border-l-slate-300">{monthLabel.split(" ")[0]}</SheetTh>
            </tr>
            <tr>
              {[...dayList, 0].map((d) => (
                <Fragment key={d}>
                  {["Ishlab ch.", "Chiqim", "Qoldiq"].map((t, i) => <SheetTh key={t} tone={d === 0 ? "blue" : d === todayDay ? "yellow" : "head"} className={cn("px-1.5 py-1 text-[11.5px]", d === 0 && cn(MONTH_COL[i], "z-20"))}>{t}</SheetTh>)}
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {blocks.map((b) => {
              const bid = b.brigadeId ?? "";
              const rows = blockRows(b);
              all.push(...rows);
              const t = sumRows(rows);
              return (
                <Fragment key={bid}>
                  <tr>
                    <td colSpan={width} className="border-b border-slate-200 bg-slate-100 p-0">
                      <div className="sticky left-0 inline-flex items-center gap-3 px-3 py-1.5 text-[13px] font-semibold text-slate-900">
                        {b.name}
                        {b.brigadeId && <button type="button" onClick={() => setPicker(bid)} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-brand-700 hover:bg-white"><Plus size={13} /> Mahsulot qo&apos;shish</button>}
                      </div>
                    </td>
                  </tr>
                  {rows.map((r, i) => (
                    <tr key={r.row.productId} className="ui-str">
                      <SheetTd center muted className={STICKY_NO}>{i + 1}</SheetTd>
                      <SheetTd className={cn(STICKY_NAME, "truncate")}><span title={r.row.name}>{r.row.name}</span></SheetTd>
                      {cells(r.days, false, b.brigadeId ? { bid, pid: r.row.productId, base: r.row.days } : undefined)}
                      {tail(r.month, r.row.cost, r.row.price, r.month.close * (r.row.cost ?? 0), r.month.close * r.row.price)}
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr><td colSpan={width} className="border-b border-slate-200 px-3 py-2 text-sm text-slate-400"><span className="sticky left-3">Bu oyda harakat yo&apos;q — «Mahsulot qo&apos;shish» bilan qator oching</span></td></tr>
                  )}
                  <tr className="[&>td]:bg-amber-50">
                    <SheetTd className={STICKY_NO}></SheetTd>
                    <SheetTd strong className={cn(STICKY_NAME, "truncate")}><span title={`Jami ${b.name}`}>Jami {b.name}</span></SheetTd>
                    {cells(t.days, true)}
                    {tail(t.month, null, null, t.cost, t.sale, true)}
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
          {/* Umumiy «Jami» pastga yopishgan — har qanday scrollda qoldiq ko'rinib turadi */}
          {(() => {
            const t = sumRows(all);
            return (
              <tfoot className="sticky bottom-0 z-10 [&_td]:border-t-2 [&_td]:border-t-slate-300 [&_td]:bg-slate-50">
                <tr>
                  <SheetTd className={STICKY_NO}></SheetTd>
                  <SheetTd strong className={STICKY_NAME}>Jami</SheetTd>
                  {cells(t.days, true)}
                  {tail(t.month, null, null, t.cost, t.sale, true)}
                </tr>
              </tfoot>
            );
          })()}
        </table>
      </div>

      <ProductPicker open={picker !== null} products={products} groups={groups} canCreate={canCreateProduct}
        onClose={() => setPicker(null)}
        onPick={(id) => { if (picker !== null) setExtra((s) => ({ ...s, [picker]: [...(s[picker] ?? []).filter((x) => x !== id), id] })); setPicker(null); }} />
    </div>
  );
}
