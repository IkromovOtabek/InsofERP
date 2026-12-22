"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, Loader2, Plus } from "lucide-react";
import { addStockGrid, reduceStockGrid, setBrakCell } from "../actions";
import { ProductPicker, type CatalogGroup, type CatalogProduct } from "@/components/product-picker";
import { Select, SheetTd, SheetTh } from "@/components/ui";
import type { ProductCreate } from "@/lib/catalog";
import type { YardCell, YardMonthBlock, YardMonthRow } from "@/lib/yard-month";
import { fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");
const n3 = (v: number) => fmtNum(v, 3);
/** Nol — bo'sh (Excel'dagidek), qoldiq esa 0 ham ko'rinadi */
const blank = (v: number) => (Math.abs(v) < 0.0005 ? "" : n3(v));
const key = (b: string, p: string, d: number) => `${b}|${p}|${d}`;
/** «Brak» katagi kaliti — «Ishlab ch.» kalitiga qo'shimcha */
const BRAK = "|brak";
const zero = (): YardCell => ({ in: 0, out: 0, brak: 0, close: 0 });
/** Yopishqoq chap ustunlar: № va mahsulot nomi */
const STICKY_NO = "sticky left-0 z-[5] w-10 min-w-10 bg-white";
// Tor ekranda kun ustunlariga joy qolsin: nom 11rem, oy jami ustunlari 4rem dan (2026-12-12: bugungi kun «Dekabr» ostida qolib ketardi)
const STICKY_NAME = "sticky left-10 z-[5] w-44 min-w-44 max-w-44 bg-white text-left";
/** O'ngga yopishqoq oy jami (Ishlab ch. / Brak / Chiqim / Qoldiq): har ustun 4rem, chap chegarasi qalin; Brak — faqat kiritishda */
const MONTH_IN = "z-[5] w-16 min-w-16 max-w-16 border-l-2 border-l-slate-300";
const MONTH_BRAK = "sticky right-32 z-[5] w-16 min-w-16 max-w-16";
const MONTH_COL = ["sticky right-32 " + MONTH_IN, "sticky right-16 z-[5] w-16 min-w-16 max-w-16", "sticky right-0 z-[5] w-16 min-w-16 max-w-16"];

type Shown = { row: YardMonthRow; days: YardCell[]; month: YardCell };

/**
 * «Mahsulot 12» varag'i ko'rinishi: brigada bloklari × oyning har kuni (Ishlab ch. / Chiqim / Qoldiq), oy jami, tannarx va sotuv summasi.
 * Ochiq kunlardagi (bugun va o'tgan 31 kun) «Ishlab ch.» katagi tahrirlanadi: yangi son eskisidan ko'p bo'lsa farqi brigada omboriga kirim
 * bo'ladi (oddiy formadagi kabi — xomashyo retsept bo'yicha sarflanadi, brigada varag'iga tushadi). «Brak» katagi (faqat kiritishda) —
 * brigada omboridan chiqadi va oyligidan ushlanadi; ko'rish rejimida brak «Chiqim» ichida, Excel varag'idagidek.
 */
export function YardExcel({ ym, monthLabel, prevHref, nextHref, days, blocks, today, minDate, warehouses, warehouseId, products = [], groups = [], canCreateProduct = false, showPrices, canReduce, reasons = [], readOnly = false }: {
  ym: string; monthLabel: string; prevHref: string; nextHref: string | null;
  days: number; blocks: YardMonthBlock[];
  /** YYYY-MM-DD: tahrir oynasi */
  today: string; minDate: string;
  warehouses: { id: string; name: string; href: string }[]; warehouseId: string;
  products?: CatalogProduct[]; groups?: CatalogGroup[]; canCreateProduct?: ProductCreate;
  /** Tannarx / sotuv narxi ustunlari */
  showPrices: boolean;
  /** «Ishlab ch.»ni kamaytirish / 0 qilish / bo'shatish (`stock.yard_edit`, sukut: direktor) */
  canReduce: boolean;
  /** Brak sabablari (kiritish rejimi) */
  reasons?: string[];
  /** Faqat ko'rish (Tahlil → Ombor → Tayyor mahsulot): katak yozilmaydi, mahsulot qo'shilmaydi, bo'sh qatorlar sukut bo'yicha yashirin */
  readOnly?: boolean;
}) {
  const router = useRouter();
  /** Yozilayotgan (hali saqlanmagan yoki serverdan yangi qiymat qaytmagan) kataklar matni */
  const [edits, setEdits] = useState<Record<string, string>>({});
  /** Saqlab yuborilgan qiymat — sahifa yangilanguncha asos shu (bir katakni ketma-ket o'zgartirsa farq to'g'ri hisoblansin) */
  const [saved, setSaved] = useState<Record<string, number>>({});
  const savedNow = useRef<Record<string, number>>({});
  const [cellSt, setCellSt] = useState<Record<string, "saving" | "err">>({});
  const [busy, setBusy] = useState(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [extra, setExtra] = useState<Record<string, string[]>>({});
  const [picker, setPicker] = useState<string | null>(null);
  /** Ko'rinish filtri (jamilarga ta'sir qilmaydi): nom bo'yicha qidiruv va oy davomida umuman harakatsiz qatorlarni yashirish */
  const [q, setQ] = useState("");
  const [hideEmpty, setHideEmpty] = useState(readOnly);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** Yangi yoziladigan brak kataklari sababi */
  const [reason, setReason] = useState(reasons[0] ?? "");
  const withBrak = !readOnly;
  const cols = withBrak ? 4 : 3;
  const box = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const iso = (d: number) => `${ym}-${pad(d)}`;
  const editable = (d: number) => !readOnly && iso(d) >= minDate && iso(d) <= today;
  const todayDay = today.startsWith(ym) ? Number(today.slice(8, 10)) : null;
  const dayList = Array.from({ length: days }, (_, i) => i + 1);

  // Bugungi kun ko'rinib tursin (Excel'da oxirgi to'ldirilgan ustunga o'tilgandek)
  useEffect(() => {
    const el = box.current;
    const th = el?.querySelector<HTMLElement>("[data-today]");
    if (!el || !th) return;
    // Bugungi ustun qotirilgan chap (nom) va o'ng (oy jami) ustunlar orasidagi ochiq joyning o'ng chetiga — oldingi kunlar ham ko'rinadi
    const name = el.querySelector<HTMLElement>("thead tr th:nth-child(2)");
    const month = el.querySelector<HTMLElement>("thead tr:first-child th:last-child");
    const left = name ? name.offsetLeft + name.offsetWidth : 0;
    const right = month?.offsetWidth ?? 0;
    const free = el.clientWidth - left - right;
    el.scrollLeft = Math.max(0, th.offsetLeft - left - Math.max(0, free - th.offsetWidth - 8));
  }, [ym]);

  /** Serverdagi (sahifa bilan kelgan) «Ishlab ch.» / «Brak» qiymati */
  const propIn = (k: string) => {
    const [bid, pid, d, brak] = k.split("|");
    return blocks.find((b) => (b.brigadeId ?? "") === bid)?.rows.find((r) => r.productId === pid)?.days[Number(d) - 1]?.[brak ? "brak" : "in"] ?? 0;
  };
  const baseOf = (k: string, fromProp: number) => saved[k] ?? fromProp;

  // Yangilangan ma'lumot kelganda — server qiymati saqlangani bilan teng bo'lgan kataklar odatiy holatga qaytadi
  useEffect(() => {
    const done = Object.entries(savedNow.current).filter(([k, v]) => propIn(k) === v).map(([k]) => k);
    if (!done.length) return;
    for (const k of done) delete savedNow.current[k];
    setSaved({ ...savedNow.current });
    setEdits((s) => { const n = { ...s }; for (const k of done) if (n[k] === undefined || Number(n[k]) === propIn(k)) delete n[k]; return n; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks]);

  // Saqlanayotgan katak bor paytda sahifadan chiqilsa — ogohlantirish
  useEffect(() => {
    if (!busy) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [busy]);

  /** Tahrir hisobga olingan qator: Ishlab ch. kiritilgan son bo'yicha, qoldiq qayta yig'iladi */
  const shown = (bid: string, row: YardMonthRow): Shown => {
    let bal = row.open;
    const month = zero();
    const val = (k: string, fromProp: number) => {
      const base = baseOf(k, fromProp);
      const raw = edits[k];
      const v = raw === undefined || raw.trim() === "" ? base : Number(raw);
      return Number.isFinite(v) ? v : base;
    };
    const out = row.days.map((c, i) => {
      const k = key(bid, row.productId, i + 1);
      const inn = val(k, c.in), brak = val(k + BRAK, c.brak);
      const out = c.out - c.brak + brak;
      bal = Math.round((bal + inn - out) * 1000) / 1000;
      month.in += inn; month.out += out; month.brak += brak;
      return { in: inn, out, brak, close: bal };
    });
    month.close = bal;
    return { row, days: out, month };
  };
  const emptyRow = (productId: string): YardMonthRow => {
    const p = byId.get(productId);
    return { productId, name: p?.name ?? "Mahsulot", open: 0, days: dayList.map(zero), month: zero(), cost: null, price: Number(p?.price ?? 0) };
  };
  const blockRows = (b: YardMonthBlock): Shown[] => {
    const bid = b.brigadeId ?? "";
    const have = new Set(b.rows.map((r) => r.productId));
    const rows = [...b.rows, ...(extra[bid] ?? []).filter((id) => !have.has(id)).map(emptyRow)];
    return rows.map((r) => shown(bid, r));
  };
  const sumRows = (rows: Shown[]) => ({
    days: dayList.map((_, i) => rows.reduce((a, r) => ({ in: a.in + r.days[i]!.in, out: a.out + r.days[i]!.out, brak: a.brak + r.days[i]!.brak, close: a.close + r.days[i]!.close }), zero())),
    month: rows.reduce((a, r) => ({ in: a.in + r.month.in, out: a.out + r.month.out, brak: a.brak + r.month.brak, close: a.close + r.month.close }), zero()),
    cost: rows.reduce((a, r) => a + r.month.close * (r.row.cost ?? 0), 0),
    sale: rows.reduce((a, r) => a + r.month.close * r.row.price, 0),
  });

  const dropEdit = (k: string) => setEdits((s) => { const n = { ...s }; delete n[k]; return n; });
  const markCell = (k: string, st: "saving" | "err" | null) => setCellSt((s) => { const n = { ...s }; if (st) n[k] = st; else delete n[k]; return n; });

  /**
   * Avtomatik saqlash (Excel'dagidek): katakdan chiqilganda (Enter, ↑↓, boshqa joy bosilsa) son o'zgargan bo'lsa — darhol yoziladi.
   * Farq (yangi − joriy) brigada omboriga kirim. So'rovlar navbat bilan ketadi: ketma-ket kataklar bir-birini kutadi, asos to'g'ri qoladi.
   */
  const commit = (k: string) => {
    const raw = edits[k];
    if (raw === undefined) return;
    const [bid, pid, d, isBrak] = k.split("|") as [string, string, string, string?];
    const may = canReduce || !!isBrak; // brakni kamaytirish huquqi yozuv bo'yicha — serverda
    const base = savedNow.current[k] ?? propIn(k);
    const at = `${pad(Number(d))}.${ym.slice(5)} · ${byId.get(pid)?.name ?? "Mahsulot"}${isBrak ? " · brak" : ""}`;
    if (raw.trim() === "" && (base === 0 || !may)) { dropEdit(k); if (base !== 0) setMsg({ ok: false, text: `${at}: katakni bo'shatib bo'lmaydi — kamaytirish direktorda` }); return; }
    // Bo'sh katak — 0 (direktor kirimni butunlay olib tashlaydi)
    const num = raw.trim() === "" ? 0 : Number(raw);
    if (num === base) { if (!(k in savedNow.current)) dropEdit(k); return; }
    if (!Number.isInteger(num) || num < 0) { dropEdit(k); setMsg({ ok: false, text: `${at}: butun son yozing` }); return; }
    if (num < base && !may) { dropEdit(k); markCell(k, "err"); setMsg({ ok: false, text: `${at}: ${n3(base)} dan kamaytirib bo'lmaydi — kamaytirish direktorda` }); return; }
    const prev = savedNow.current[k];
    savedNow.current[k] = num;
    setSaved({ ...savedNow.current });
    markCell(k, "saving");
    setBusy((n) => n + 1);
    setMsg(null);
    const line = { date: iso(Number(d)), productId: pid, brigadeId: bid, qty: num - base };
    queue.current = queue.current.then(async () => {
      let err: string | null = null, extraNote = "";
      try {
        const r = isBrak
          ? await setBrakCell({ warehouseId, ...line, reason })
          : line.qty < 0
          ? await reduceStockGrid({ warehouseId, date: line.date, productId: pid, brigadeId: bid, qty: -line.qty })
          : await addStockGrid({ warehouseId, clientToken: crypto.randomUUID(), lines: [line] });
        if (r?.error) err = r.error;
        else if (isBrak && r?.note) extraNote = ` (${r.note})`;
      } catch { err = "Aloqa uzildi — qayta yozing"; }
      if (err) {
        if (prev === undefined) delete savedNow.current[k]; else savedNow.current[k] = prev;
        setSaved({ ...savedNow.current });
        dropEdit(k);
        markCell(k, "err");
        setMsg({ ok: false, text: `${at}: ${err}` });
      } else {
        markCell(k, null);
        setMsg({ ok: true, text: `Saqlandi: ${at} — ${line.qty > 0 ? "+" : "−"}${Math.abs(line.qty)} dona${extraNote}` });
      }
      setBusy((n) => n - 1);
      router.refresh();
    });
  };

  /** Enter / ↓ — keyingi qatordagi shu kun katagi, ↑ — yuqoridagi (Excel'dagidek) */
  const move = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const dir = e.key === "Enter" || e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    // Pastda katak bo'lmasa ham Enter saqlaydi (keyin blur ham chaqiradi — `savedNow` tufayli ikkinchi marta yozilmaydi)
    const k = e.currentTarget.dataset.k;
    if (k) commit(k);
    const list = [...(box.current?.querySelectorAll<HTMLInputElement>(`input[data-day="${e.currentTarget.dataset.day}"][data-f="${e.currentTarget.dataset.f}"]`) ?? [])];
    list[list.indexOf(e.currentTarget) + dir]?.focus();
  };

  const all: Shown[] = [];
  const needle = q.trim().toLowerCase();
  /** Qator ko'rinadimi: qidiruvga mos va (yashirish yoqilgan bo'lsa) oy boshi qoldig'i yoki biror kunda harakati bor */
  const visible = (r: Shown) =>
    (!needle || r.row.name.toLowerCase().includes(needle)) &&
    (!hideEmpty || Math.abs(r.row.open) > 0.0005 || r.days.some((c) => Math.abs(c.in) > 0.0005 || Math.abs(c.out) > 0.0005));
  const priceCols = showPrices ? 4 : 0;
  const width = 2 + days * cols + cols + priceCols;

  /** Tahrirlanadigan katak: «Ishlab ch.» (yashil) yoki «Brak» (qizil) */
  const input = (k: string, d: number, base: number, brak = false) => (
    <td className={cn("ui-std px-1 py-0.5", d === todayDay && "bg-amber-50", cellSt[k] === "saving" && "bg-sky-100", cellSt[k] === "err" && "bg-red-100")}>
      <input inputMode="numeric" data-day={d} data-f={brak ? "brak" : "in"} data-k={k} aria-label={`${pad(d)}.${ym.slice(5)} ${brak ? "brak" : "ishlab chiqarildi"}`}
        className={cn("h-6 cursor-text rounded-md px-1.5 text-right outline-none ring-1 ring-inset focus:bg-white focus:text-slate-900 focus:ring-2 focus:ring-brand-400", brak ? "w-12 bg-red-50/60 text-red-600 ring-red-200 hover:ring-red-400" : "w-16 bg-emerald-50/60 text-emerald-700 ring-emerald-200 hover:ring-emerald-400")}
        value={edits[k] ?? (baseOf(k, base) ? String(baseOf(k, base)) : "")}
        onFocus={(e) => { e.currentTarget.select(); if (cellSt[k] === "err") markCell(k, null); }}
        onChange={(e) => { const v = e.target.value.replace(/[^\d]/g, ""); setEdits((s) => ({ ...s, [k]: v })); }}
        onBlur={() => commit(k)}
        onKeyDown={move} />
    </td>
  );
  const cells = (c: YardCell[], strong = false, edit?: { bid: string; pid: string; base: YardCell[] }) => c.map((x, i) => {
    const d = i + 1;
    const tone = d === todayDay ? "yellow" : undefined;
    const k = edit ? key(edit.bid, edit.pid, d) : "";
    return (
      <Fragment key={d}>
        {edit && editable(d) ? (
          input(k, d, edit.base[i]!.in)
        ) : (
          edit ? (
            // Brigada qatori, lekin bu kun yopiq: sabab sichqoncha ustida
            <td className="ui-std text-right whitespace-nowrap text-emerald-700" {...(tone ? { "data-t": tone } : null)} title={iso(d) > today ? "Kelajak kun — hali kiritib bo'lmaydi" : "31 kundan eski — kiritib bo'lmaydi"}>{blank(x.in)}</td>
          ) : <SheetTd right tone={tone} strong={strong} className="text-emerald-700">{blank(x.in)}</SheetTd>
        )}
        {withBrak && (edit && editable(d) ? input(k + BRAK, d, edit.base[i]!.brak, true) : <SheetTd right tone={tone} strong={strong} className="text-red-600">{blank(x.brak)}</SheetTd>)}
        <SheetTd right tone={tone} strong={strong} className="text-red-600">{blank(withBrak ? x.out - x.brak : x.out)}</SheetTd>
        <SheetTd right tone={tone} strong>{n3(x.close)}</SheetTd>
      </Fragment>
    );
  });
  // Narx ustunlari kunlardan keyin, oy jami esa eng oxirida — o'ng chetga yopishib turadi
  const monthIn = withBrak ? "sticky right-48 " + MONTH_IN : MONTH_COL[0]!;
  const tail = (m: YardCell, cost: number | null, price: number | null, costSum: number, saleSum: number, strong = false) => (
    <>
      {showPrices && <>
        <SheetTd right muted={cost === null}>{cost === null ? (price === null ? "" : "—") : fmtNum(cost)}</SheetTd>
        <SheetTd right strong={strong}>{blank(costSum)}</SheetTd>
        <SheetTd right>{price ? fmtNum(price) : ""}</SheetTd>
        <SheetTd right strong={strong}>{blank(saleSum)}</SheetTd>
      </>}
      <SheetTd right tone="blue" strong={strong} className={cn(monthIn, "text-emerald-700")}>{blank(m.in)}</SheetTd>
      {withBrak && <SheetTd right tone="blue" strong={strong} className={cn(MONTH_BRAK, "text-red-600")}>{blank(m.brak)}</SheetTd>}
      <SheetTd right tone="blue" strong={strong} className={cn(MONTH_COL[1], "text-red-600")}>{blank(withBrak ? m.out - m.brak : m.out)}</SheetTd>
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
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Mahsulot qidirish" aria-label="Mahsulot qidirish"
          className="h-9 w-52 rounded-full border border-slate-200 bg-white px-3 text-sm outline-none focus:border-brand-400" />
        <label className="flex cursor-pointer items-center gap-1.5 text-sm text-slate-600">
          <input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} className="h-4 w-4 accent-brand-500" />
          Bo&apos;sh qatorlarni yashirish
        </label>
        {withBrak && (
          <label className="flex items-center gap-1.5 text-sm text-slate-600">Brak sababi
            <Select value={reason} onChange={(e) => setReason(e.target.value)} className="h-9 w-48">{reasons.map((x) => <option key={x} value={x}>{x}</option>)}</Select>
          </label>
        )}
        {warehouses.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {warehouses.map((w) => <Link key={w.id} href={w.href} className={cn("rounded-full border px-3 py-1.5 text-sm", w.id === warehouseId ? "border-brand-400 bg-brand-50 font-semibold text-slate-900" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>{w.name}</Link>)}
          </div>
        )}
        {!readOnly && <div role="status" className={cn("ml-auto flex min-w-48 flex-1 items-center justify-end gap-1.5 text-right text-sm", busy ? "text-sky-700" : msg?.ok === false ? "text-red-600" : "text-emerald-700")}>
          {busy ? <><Loader2 size={15} className="animate-spin" /> Saqlanmoqda…</> : msg ? <>{msg.ok && <Check size={15} />} {msg.text}</> : <span className="text-slate-500">Katakka son yozing — o&apos;zi saqlanadi</span>}
        </div>}
      </div>

      <div ref={box} lang="ru" className="relative max-w-full overflow-auto overscroll-contain rounded-(--radius-card) border border-slate-200/70 bg-white" style={{ maxHeight: "74vh" }}>
        <table className="border-separate border-spacing-0 font-(family-name:--font-inter) text-[12.5px] tabular text-slate-800">
          <thead className="sticky top-0 z-10">
            <tr>
              <SheetTh rowSpan={2} className={cn(STICKY_NO, "z-20 bg-slate-50")}>№</SheetTh>
              <SheetTh rowSpan={2} className={cn(STICKY_NAME, "z-20 bg-slate-50")}>Nomi mahsulot</SheetTh>
              {dayList.map((d) => <th key={d} colSpan={cols} {...(d === todayDay ? { "data-today": "" } : {})} title={readOnly || editable(d) ? undefined : iso(d) > today ? "Kelajak kun — hali kiritib bo'lmaydi" : "31 kundan eski — kiritib bo'lmaydi"} className={cn("border-r border-b border-slate-200 px-2 py-1.5 text-center text-[12.5px] font-semibold whitespace-nowrap", d === todayDay ? "bg-amber-100 text-amber-900" : "bg-slate-50 text-slate-600")}>{pad(d)}.{ym.slice(5)}.{ym.slice(0, 4)}</th>)}
              {showPrices && <><SheetTh rowSpan={2}>Tannarx</SheetTh><SheetTh rowSpan={2}>Summa</SheetTh><SheetTh rowSpan={2}>Sotuv narxi</SheetTh><SheetTh rowSpan={2}>Summa</SheetTh></>}
              <SheetTh colSpan={cols} tone="blue" className="sticky right-0 z-20 border-l-2 border-l-slate-300" title="Oy jami — avtomatik, kiritilmaydi">{monthLabel.split(" ")[0]}</SheetTh>
            </tr>
            <tr>
              {[...dayList, 0].map((d) => (
                <Fragment key={d}>
                  {([["Ishlab ch.", monthIn], ...(withBrak ? [["Brak", MONTH_BRAK]] : []), ["Chiqim", MONTH_COL[1]], ["Qoldiq", MONTH_COL[2]]] as [string, string][]).map(([t, col]) => <SheetTh key={t} tone={d === 0 ? "blue" : d === todayDay ? "yellow" : "head"} className={cn("px-1.5 py-1 text-[11.5px]", d === 0 && cn(col, "z-20"))}>{t}</SheetTh>)}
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
                        {b.brigadeId && !readOnly && <button type="button" onClick={() => setPicker(bid)} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-brand-700 hover:bg-white"><Plus size={13} /> Mahsulot qo&apos;shish</button>}
                      </div>
                    </td>
                  </tr>
                  {rows.filter(visible).map((r, i) => (
                    <tr key={r.row.productId} className="ui-str">
                      <SheetTd center muted className={STICKY_NO}>{i + 1}</SheetTd>
                      <SheetTd className={cn(STICKY_NAME, "truncate")}><span title={r.row.name}>{r.row.name}</span></SheetTd>
                      {cells(r.days, false, b.brigadeId && !readOnly ? { bid, pid: r.row.productId, base: r.row.days } : undefined)}
                      {tail(r.month, r.row.cost, r.row.price, r.month.close * (r.row.cost ?? 0), r.month.close * r.row.price)}
                    </tr>
                  ))}
                  {!rows.some(visible) && (
                    <tr><td colSpan={width} className="border-b border-slate-200 px-3 py-2 text-sm text-slate-400"><span className="sticky left-3">{rows.length ? "Filtrga mos mahsulot yo'q" : readOnly ? "Mahsulot yo'q" : "Mahsulot yo'q — «Mahsulot qo'shish» bilan qator oching"}</span></td></tr>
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

      {!readOnly && <ProductPicker open={picker !== null} products={products} groups={groups} canCreate={canCreateProduct}
        onClose={() => setPicker(null)}
        onPick={(id) => { if (picker !== null) setExtra((s) => ({ ...s, [picker]: [...(s[picker] ?? []).filter((x) => x !== id), id] })); setPicker(null); }} />}
    </div>
  );
}
