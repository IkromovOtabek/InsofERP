"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { fmtNum, numText } from "@/lib/format";
import { calcBrigadeSheet, equalDays, type SheetLine } from "@/lib/hr/brigade-calc";
import type { BrigadeSheetData } from "@/lib/hr/brigade-sheet";
import { Button, Input, Select } from "@/components/ui";
import { saveBrigadeHoursAction, saveBrigadeMonthAction, saveBrigadeOutputAction } from "./tabel-actions";
import { RemoveMemberButton } from "./remove-member";

/** Qator nomi kaliti — katta-kichik harf va bo'shliq farqi bir xil (server ham shunday solishtiradi) */
const lineKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Brigada varag'i — Excel'dagi brigada varag'i kabi:
 *   tepada a'zolar × kun (shu brigadadagi soat) va har birining puli; pastda mahsulot qatorlari × kun (soni) va narx.
 * Kunlik fond = Σ soni × narx, shu kungi soatga qarab bo'linadi; oy jami 10 000 ga yaxlitlanadi; brak soatga qarab.
 * Hisob jonli (`lib/hr/brigade-calc.ts` — vedomost ham shu bilan hisoblaydi). O'zgarish o'zi saqlanadi.
 */

const SAVE_DELAY = 700;
const SEP = "\u0001";
type Msg = { tone: "error" | "warn"; text: string } | null;

const toNum = (v: string) => { const t = numText(v.trim()); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n > 0 ? n : null; };

export function BrigadeSheetGrid({ data, canEdit, canMark }: { data: BrigadeSheetData; canEdit: boolean; canMark: boolean }) {
  const editable = canEdit && !data.locked;
  // A'zolar soati — faqat direktor (`canMarkAttendance`); mahsulot soni, narx va brak `canEdit` bilan
  const hoursOk = canMark && !data.locked;
  const nDays = data.days.length;
  const initH = useCallback(() => {
    const o: Record<string, string> = {};
    for (const [emp, m] of Object.entries(data.hours)) for (const [d, h] of Object.entries(m)) o[`${emp}:${d}`] = String(h);
    return o;
  }, [data]);
  const initQ = useCallback(() => {
    const o: Record<string, string> = {};
    for (const [line, m] of Object.entries(data.qty)) for (const [d, q] of Object.entries(m)) o[`${line}${SEP}${d}`] = String(q);
    return o;
  }, [data]);
  const [hv, setHv] = useState(initH);
  const [qv, setQv] = useState(initQ);
  const [lines, setLines] = useState<(SheetLine & { was?: string })[]>(data.lines);
  const [brakTxt, setBrakTxt] = useState(data.brakManual != null ? String(data.brakManual) : "");
  const [extra, setExtra] = useState<string[]>([]);
  const [busy, setBusy] = useState(0);
  const [msg, setMsg] = useState<Msg>(null);
  const dirtyH = useRef(new Set<string>());
  const dirtyQ = useRef(new Set<string>());
  const hvRef = useRef(hv); hvRef.current = hv;
  const qvRef = useRef(qv); qvRef.current = qv;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Server yangilasa — saqlanmaganlardan boshqasi serverdagidek
  useEffect(() => {
    const h = initH(), q = initQ();
    setHv((p) => { const o = { ...h }; for (const k of dirtyH.current) if (k in p) o[k] = p[k]!; return o; });
    setQv((p) => { const o = { ...q }; for (const k of dirtyQ.current) if (k in p) o[k] = p[k]!; return o; });
    setLines(data.lines);
    setBrakTxt(data.brakManual != null ? String(data.brakManual) : "");
  }, [data, initH, initQ]);

  const run = useCallback(async <T extends { error?: string; skipped?: string[] }>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy((n) => n + 1);
    let r: T | null = null;
    try { r = await fn(); } catch { setMsg({ tone: "error", text: "Saqlanmadi — internet yoki sessiyani tekshiring" }); }
    setBusy((n) => n - 1);
    if (r?.error) setMsg({ tone: "error", text: r.error });
    else if (r?.skipped?.length) setMsg({ tone: "warn", text: `Yozilmadi: ${r.skipped.slice(0, 3).join("; ")}` });
    return r;
  }, []);

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const hk = [...dirtyH.current], qk = [...dirtyQ.current];
    dirtyH.current.clear(); dirtyQ.current.clear();
    if (hk.length) {
      const items = hk.map((k) => { const [employeeId, d] = k.split(":"); return { employeeId: employeeId!, day: Number(d), value: hvRef.current[k] ?? "" }; });
      const r = await run(() => saveBrigadeHoursAction(data.month, data.brigade.id, items));
      if (!r || r.error) for (const k of hk) dirtyH.current.add(k);
    }
    if (qk.length) {
      const items = qk.map((k) => { const [line, d] = k.split(SEP); return { line: line!, day: Number(d), value: qvRef.current[k] ?? "" }; });
      const r = await run(() => saveBrigadeOutputAction(data.month, data.brigade.id, items));
      if (!r || r.error) for (const k of qk) dirtyQ.current.add(k);
    }
  }, [data.month, data.brigade.id, run]);
  const schedule = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), SAVE_DELAY); }, [flush]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const saveMonth = async (all: (SheetLine & { was?: string })[], brak: string) => {
    // Bir xil nomli (katta-kichik harf farqi) ikki qator serverda rad etiladi — birinchisi qoladi
    const seen = new Set<string>();
    const next = all.filter((l) => { const k = l.name.trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    const b = brak.trim() ? Number(numText(brak)) : null;
    if (b != null && !Number.isFinite(b)) { setMsg({ tone: "error", text: "Brak summasi noto'g'ri" }); return; }
    const r = await run(() => saveBrigadeMonthAction(data.month, data.brigade.id, { lines: next.map((l) => ({ name: l.name, rate: l.rate, productId: l.productId ?? null, pin: l.pin, was: l.was })), brak: b }));
    if (r && !r.error) { setLines(next.map((l) => ({ name: l.name, rate: l.rate, productId: l.productId ?? null, pin: l.pin }))); setMsg(null); return true; }
    return false;
  };

  const members = useMemo(() => {
    const add = extra.map((id) => data.addable.find((a) => a.id === id)).filter((x): x is NonNullable<typeof x> => !!x)
      .map((a) => ({ id: a.id, fullName: a.fullName, position: a.position, payType: a.payType, guest: true, extra: false, from: 1, to: nDays }));
    return [...data.members, ...add];
  }, [data, extra, nDays]);

  // Qo'lda soat yozilmagan (bo'sh) katak — sdelkachi a'zoning davomatdagi soati (kul rang) hisobga olinadi; «0» — ishlamadi
  const autoOf = (id: string, d: number) => (!(hv[`${id}:${d}`] ?? "").trim() ? data.auto[id]?.[d] : undefined);
  // Qo'lda son yozilmagan katak — ishlab chiqarishda shu brigada bajargani (kul rang); «0» — olinmaydi
  const autoQ = (line: string, d: number) => (!(qv[`${line}${SEP}${d}`] ?? "").trim() ? data.autoQty[line]?.[d] : undefined);
  const qtyOf = (line: string, d: number) => { const v = (qv[`${line}${SEP}${d}`] ?? "").trim(); return v ? toNum(v) : data.autoQty[line]?.[d] ?? null; };

  const calc = useMemo(() => {
    const hours: Record<string, (number | null)[]> = {};
    for (const m of members) hours[m.id] = Array.from({ length: nDays }, (_, i) => {
      const v = (hv[`${m.id}:${i + 1}`] ?? "").trim();
      if (v) return toNum(v);
      // Bugun hali ishda — vedomost kabi pulga ketgach kiradi (katakda yashil ko'rinadi)
      const a = data.auto[m.id]?.[i + 1];
      return a && !a.live ? a.h : null;
    });
    const brak = brakTxt.trim() ? Number(numText(brakTxt)) || 0 : data.brakAuto;
    // Teng bo'lish (BRU, PB): a'zo ishda bo'lgan har kun — fond kishi soniga; «0» — shu kuni ishlamadi
    const equal = data.brigade.equalSplit ? equalDays(members, nDays, (id, d) => {
      const v = (hv[`${id}:${d}`] ?? "").trim();
      return !v ? undefined : /^0([.,]0+)?$/.test(v) ? 0 : toNum(v);
    }) : undefined;
    // BRU: fond sdelkachilarga, undan oylikchilar oyligi ayiriladi (`lib/hr/bru-wages.ts`)
    const bru = data.bru ? { piece: members.filter((m) => m.payType === "PIECE").map((m) => m.id), hasPiece: data.bru.hasPiece, wages: data.bru.wages.reduce((s, w) => s + w.amount, 0) } : undefined;
    return calcBrigadeSheet({
      days: nDays, hours, brak, equal, bru,
      lines: lines.map((l) => ({ ...l, qty: Array.from({ length: nDays }, (_, i) => qtyOf(l.name, i + 1)) })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- qtyOf: qv va data.autoQty dan
  }, [members, hv, qv, lines, brakTxt, data.brakAuto, data.auto, data.autoQty, data.bru, nDays]);

  const hourOk = (d: number, from = 1, to = nDays) => hoursOk && dayOpen(d, from, to);
  const dayOk = (d: number) => editable && dayOpen(d);
  const dayOpen = (d: number, from = 1, to = nDays) => !data.days[d - 1]?.future && d >= from && d <= to;

  // Klaviatura: ↑↓ — qator, ←→ — kun (matn chetida), Enter — pastga; Excel'dan blok joylash
  const focus = (g: string, r: number, d: number) => {
    const el = rootRef.current?.querySelector<HTMLInputElement>(`input[data-g="${g}"][data-r="${r}"][data-d="${d}"]`);
    if (el) { el.focus(); el.select(); }
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, g: string, r: number, d: number, rows: number) => {
    const el = e.currentTarget;
    const mv: [number, number] | null = e.key === "ArrowUp" ? [-1, 0] : e.key === "ArrowDown" || e.key === "Enter" ? [1, 0]
      : e.key === "ArrowLeft" && el.selectionStart === 0 ? [0, -1] : e.key === "ArrowRight" && el.selectionEnd === el.value.length ? [0, 1] : null;
    if (!mv) return;
    e.preventDefault();
    focus(g, Math.min(rows - 1, Math.max(0, r + mv[0])), Math.min(nDays, Math.max(1, d + mv[1])));
  };
  const paste = (e: React.ClipboardEvent<HTMLInputElement>, keyOf: (r: number, d: number) => string | null, r0: number, d0: number, apply: (next: Record<string, string>) => void) => {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text.replace(/\n$/, ""))) return;
    e.preventDefault();
    const next: Record<string, string> = {};
    text.replace(/\r/g, "").replace(/\n$/, "").split("\n").forEach((line, i) => line.split("\t").forEach((v, j) => {
      const k = keyOf(r0 + i, d0 + j);
      if (k) next[k] = v.trim();
    }));
    apply(next);
    void flush();
  };
  const applyQ = (next: Record<string, string>) => { setQv((p) => ({ ...p, ...next })); for (const k of Object.keys(next)) dirtyQ.current.add(k); };
  const applyH = (next: Record<string, string>) => { setHv((p) => ({ ...p, ...next })); for (const k of Object.keys(next)) dirtyH.current.add(k); };
  const [newLine, setNewLine] = useState({ name: "", rate: "" });
  // Sukut: faqat shu oyda soni bor (ishlab chiqarilgan) qatorlar; «Hamma mahsulotlar» — son kiritish uchun butun ro'yxat.
  // Ko'rinish serverdagi son bo'yicha (yozayotgan qator yo'qolib qolmasin); shu yerda tegilgan/qo'shilgan qator ham qoladi.
  const [showAll, setShowAll] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(() => new Set());
  const produced = useMemo(() => {
    const has = (m?: Record<number, number>) => !!m && Object.values(m).some((q) => q > 0);
    return new Set(data.lines.filter((l) => has(data.qty[l.name]) || has(data.autoQty[l.name])).map((l) => l.name));
  }, [data]);
  const shown = showAll ? lines : lines.filter((l) => l.pin || produced.has(l.name) || keep.has(lineKey(l.name)));
  const touch = (name: string) => { const k = lineKey(name); if (keep.has(k)) return; setKeep((p) => new Set(p).add(k)); };
  /** Bir xil mahsulot turli narxda — alohida qator: son qator nomi bo'yicha saqlanadi, shuning uchun ikkinchisi «Nomi (2)» */
  const freeName = (name: string, others: SheetLine[]) => {
    const used = new Set(others.map((l) => lineKey(l.name)));
    let out = name.slice(0, 80);
    for (let n = 2; used.has(lineKey(out)); n++) out = `${name.slice(0, 74)} (${n})`;
    return out;
  };
  /**
   * Yangi qator. Shu mahsulot jadvalda bor va narxi boshqa — yana bitta qator ochiladi («Nomi (2)»), narxi bir xil (yoki narx
   * yozilmagan) — bori ko'rsatiladi. Jadvalda hali ko'rinmagan yoki narxsiz katalog qatori — shu narx bilan ochiladi.
   */
  const addLine = async () => {
    const nm = newLine.name.trim().replace(/\s+/g, " ");
    if (!nm) return;
    const rate = newLine.rate.trim() ? Number(numText(newLine.rate)) : null;
    if (rate != null && (!Number.isFinite(rate) || rate < 0)) { setMsg({ tone: "error", text: "Narx noto'g'ri" }); return; }
    const base = lines.find((l) => lineKey(l.name) === lineKey(nm));
    const twins = base ? lines.filter((l) => l === base || (lineKey(l.name).startsWith(`${lineKey(base.name)} (`) && l.productId === base.productId)) : [];
    const same = !base ? undefined
      : rate == null ? base
      : twins.find((l) => l.rate === rate) ?? (!base.rate || !shown.includes(base) ? base : undefined);
    if (same) {
      const had = shown.includes(same) && (rate == null || rate === same.rate);
      if (!(await saveMonth(lines.map((x) => (x === same ? { ...x, rate: rate ?? x.rate, pin: true } : x)), brakTxt))) return;
      setNewLine({ name: "", rate: "" });
      if (had) setMsg({ tone: "warn", text: `«${same.name}» shu narxda jadvalda bor — sonini kunlarga yozing. Boshqa narxda bo'lsa, narxini yozib qo'shing` });
      return;
    }
    if (await saveMonth([...lines, { name: freeName(base?.name ?? nm, lines), rate: rate ?? 0, productId: base?.productId ?? null, pin: true }], brakTxt)) setNewLine({ name: "", rate: "" });
  };
  /** Adashib qo'shilgan (soni yo'q) qatorni olish: katalogdagisi yashiriladi, qo'lda ochilgani o'chadi */
  const hasQty = (name: string) => data.days.some((d) => (qv[`${name}${SEP}${d.day}`] ?? "").trim() !== "" || data.autoQty[name]?.[d.day] != null);
  const dropLine = async (l: SheetLine) => {
    const extraLine = !l.productId || lines.some((x) => x.name !== l.name && x.productId === l.productId && lineKey(l.name).startsWith(`${lineKey(x.name)} (`));
    if (await saveMonth(extraLine ? lines.filter((x) => x.name !== l.name) : lines.map((x) => (x.name === l.name ? { ...x, pin: false } : x)), brakTxt))
      setKeep((p) => { const n = new Set(p); n.delete(lineKey(l.name)); return n; });
  };
  const [addEmp, setAddEmp] = useState("");
  const notPiece = data.members.filter((m) => !m.guest && m.payType !== "PIECE" && m.payType !== "TRIP");
  const bruOn = calc.total.wages != null;
  const cutTotal = Object.values(calc.emp).reduce((s, e) => s + e.cut, 0);
  const brakUsed = brakTxt.trim() ? Number(numText(brakTxt)) || 0 : data.brakAuto;

  const cellCls = "h-8 w-full min-w-9 bg-transparent px-0.5 text-center outline-none focus:bg-brand-50 focus:ring-2 focus:ring-brand-500 focus:ring-inset disabled:cursor-not-allowed";
  const th = "border-r border-b border-slate-300 bg-slate-100 px-1 py-1.5 text-center font-semibold";
  const dayTh = (d: BrigadeSheetData["days"][number]) => cn(th, "w-9 min-w-9 px-0", d.weekend && "bg-sky-100 text-sky-800", d.future && "text-slate-400");

  return (
    <div ref={rootRef} className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
        <span>{bruOn
          ? <>Kunlik fond = Σ m³ × narx → sdelkachiga; undan jamoadagi oylikchilarning oyligi ayiriladi, oy jami 10 000 ga yaxlitlanadi; brak ham faqat sdelkachidan.</>
          : data.brigade.equalSplit
          ? <>Kunlik fond = Σ soni × narx → shu kuni ishda bo&apos;lgan a&apos;zolarga <b>teng</b> bo&apos;linadi (soatga qaramay); oy jami 10 000 ga yaxlitlanadi; brak ham teng.</>
          : <>Kunlik fond = Σ soni × narx → shu kungi soatga bo&apos;linadi; oy jami 10 000 ga yaxlitlanadi; brak soatga qarab.</>} <i className="text-slate-400">Kul rang soat</i> — davomatdan (qo&apos;lda yozilmagan katak), <i className="font-medium text-emerald-600">yashil</i> — bugun ishda; <b>0</b> — shu kuni brigadada ishlamadi. <i className="text-slate-400">Kul rang son</i> — {data.brigade.isBru ? <>BRU da yo&apos;q (sotilgan beton — Tahlil → Ombor → Tayyor mahsulot → «Betonlar»; bu yerda son qo&apos;lda yoziladi)</> : <>ishlab chiqarishda brigada «bajarildi» qayd qilgani</>}; ustiga yozilsa — qo&apos;lda, <b>0</b> — olinmaydi.</span>
        {data.inherited && <span className="text-amber-700">Qatorlar va narxlar o&apos;tgan oydan — o&apos;zgartirsangiz shu oy uchun saqlanadi.</span>}
        <span className="ml-auto flex items-center gap-1">{busy > 0 ? <><Loader2 size={13} className="animate-spin" /> Saqlanmoqda…</> : editable ? <><Check size={13} className="text-emerald-600" /> Saqlangan</> : "Faqat ko'rish"}</span>
      </div>
      {msg && (
        <div className={cn("flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs", msg.tone === "error" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-800")}>
          <span>{msg.text}</span><button type="button" className="opacity-70 hover:underline" onClick={() => setMsg(null)}>Yopish</button>
        </div>
      )}
      {calc.lost > 0 && <p className="flex items-center gap-1 text-xs text-amber-700"><AlertTriangle size={13} /> {fmtNum(Math.round(calc.lost))} so&apos;m fond {bruOn ? "sdelkachi ishda bo'lmagan kunlarda" : data.brigade.equalSplit ? "a'zosi ishda bo'lmagan kunlarda" : "soat yozilmagan kunlarda"} — hech kimga tushmadi. {bruOn ? "BRU puli faqat sdelkachilarga bo'linadi." : data.brigade.equalSplit ? "Fond shu kuni ishda bo'lgan a'zolarga bo'linadi." : "Fond shu kuni soati yozilgan a'zolarga bo'linadi."}</p>}
      {data.bru && bruOn && (
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>BRU ishlagani <b className="text-slate-900">{fmtNum(Math.round(calc.total.raw))}</b></span>
            <span>− oylikchilar <b className="text-slate-900">{fmtNum(calc.total.wages ?? 0)}</b></span>
            <span>= sdelkachiga <b className="text-emerald-700">{fmtNum(Math.max(0, Math.round(calc.total.raw - cutTotal)))}</b></span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {data.bru.wages.length
              ? <>Oylikchilar (kelgan kuni bo&apos;yicha, soliqdan oldin): {data.bru.wages.map((w) => `${w.fullName} — ${fmtNum(w.amount)} (${fmtNum(w.days, 2)} kun)`).join("; ")}</>
              : <>Jamoada oylikchi yo&apos;q — hech narsa ayirilmaydi. Oylikchi Otdel kadr → Komanda va brigadalar&apos;da shu BRU&apos;ga biriktiriladi.</>}
          </p>
          {calc.total.short > 0 && <p className="mt-0.5 flex items-center gap-1 text-xs text-amber-700"><AlertTriangle size={13} /> BRU puli oyliklarga {fmtNum(calc.total.short)} so&apos;m yetmadi: sdelkachiga 0, yetmaganini zavod to&apos;laydi.</p>}
        </div>
      )}
      {data.bru && !bruOn && (
        <p className="flex items-start gap-1 text-xs text-amber-700">
          <AlertTriangle size={13} className="mt-px shrink-0" />
          <span>Jamoada «Sdelka» turidagi xodim yo&apos;q: BRU puli oylikchilarga oklad ustiga qo&apos;shilyapti. Sdelkada ishlaydigan xodim kartasida «Ish haqi turi» → Sdelka qiling — shunda oylikchilar oyligi uning pulidan ayiriladi.</span>
        </p>
      )}
      {notPiece.length > 0 && !data.brigade.equalSplit && !data.bru && (
        <p className="flex items-start gap-1 text-xs text-amber-700">
          <AlertTriangle size={13} className="mt-px shrink-0" />
          <span>{notPiece.length} a&apos;zo «Sdelka» turida emas ({notPiece.slice(0, 3).map((m) => m.fullName).join(", ")}{notPiece.length > 3 ? "…" : ""}): davomatdan soati bu varaqqa o&apos;zi tushmaydi va oy yakunida oklad ham, varaq ulushi ham hisoblanadi. Xodim kartasida «Ish haqi turi» → Sdelka qiling yoki soatni shu yerda qo&apos;lda yozing.</span>
        </p>
      )}

      {/* A'zolar × kun — soat */}
      <div className="relative max-w-full overflow-auto overscroll-contain rounded-(--radius-card) border border-slate-300/80 bg-white shadow-(--shadow-card)" style={{ maxHeight: "calc(100dvh - 340px)", minHeight: 260 }}>
        <table lang="ru" className="border-separate border-spacing-0 font-(family-name:--font-inter) text-[12px] tabular text-slate-800">
          <thead className="sticky top-0 z-20">
            <tr>
              <th className={cn(th, "sticky left-0 z-30 w-8")}>№</th>
              <th className={cn(th, "sticky left-8 z-30 min-w-52 text-left")}>F.I.O. — soat</th>
              {data.days.map((d) => <th key={d.day} className={dayTh(d)}>{d.day}</th>)}
              <th className={cn(th, "bg-emerald-50 px-2 text-right")}>Soat</th>
              <th className={cn(th, "bg-emerald-50 px-2 text-right")}>Kun</th>
              <th className={cn(th, "px-2 text-right")} title="Σ kunlik ulush (yaxlitlanmagan)">Ulush</th>
              <th className={cn(th, "bg-amber-50 px-2 text-right")} title={bruOn ? "Ulush − oylikchilar oyligi, 10 000 ga yaxlitlangan" : "10 000 ga yaxlitlangan"}>Hisoblandi</th>
              <th className={cn(th, "bg-red-50 px-2 text-right")}>Brak</th>
              <th className="border-b border-slate-300 bg-emerald-100 px-2 py-1.5 text-right font-semibold">Summa</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m, ri) => {
              const c = calc.emp[m.id];
              return (
                <tr key={m.id}>
                  <td className="sticky left-0 z-10 border-r border-b border-slate-200 bg-white px-1 text-center text-slate-500">{ri + 1}</td>
                  <td className={cn("group sticky left-8 z-10 border-r border-b border-slate-200 bg-white px-2 py-0.5", editable && "pr-5")}>
                    <div className="truncate font-medium text-slate-900" title={m.fullName}>{m.fullName}</div>
                    <div className="truncate text-[11px] text-slate-500">{m.position}{m.extra ? " · qo'shimcha a'zo" : m.guest ? " · boshqa brigadadan" : ""}</div>
                    {editable && (extra.includes(m.id)
                      ? <button type="button" onClick={() => setExtra((p) => p.filter((x) => x !== m.id))} title="Ro'yxatdan olish" aria-label={`${m.fullName} — olish`}
                          className="absolute top-0.5 right-0.5 rounded p-0.5 text-slate-300 hover:bg-red-50 hover:text-red-600"><X size={12} /></button>
                      : <RemoveMemberButton month={data.month} employeeId={m.id} fullName={m.fullName} group={`b:${data.brigade.id}`} groupLabel={data.brigade.name} brigade
                          onError={(text) => setMsg({ tone: "error", text })} />)}
                  </td>
                  {data.days.map((d) => {
                    const k = `${m.id}:${d.day}`;
                    const au = !(hv[k] ?? "").trim() ? autoOf(m.id, d.day) : undefined;
                    return (
                      <td key={d.day} className={cn("border-r border-b border-slate-200 p-0", d.weekend && "bg-sky-50/70", !hourOk(d.day, m.from, m.to) && "bg-slate-50")}>
                        <input data-g="h" data-r={ri} data-d={d.day} value={hv[k] ?? ""} disabled={!hourOk(d.day, m.from, m.to)} inputMode="decimal" autoComplete="off" aria-label={`${m.fullName}, ${d.day}-kun soati`}
                          placeholder={au ? fmtNum(au.h, 2) : undefined}
                          title={au ? (au.live ? "Bugun ishda — davom etmoqda: davomatdagi kelgan vaqtdan hozirgacha (vedomostga ketgach kiradi)" : "Davomatdan (Face ID / kelish-ketish). Ustiga yozilsa — qo'lda, 0 — brigadada ishlamadi") : undefined}
                          onChange={(e) => { applyH({ [k]: e.target.value }); schedule(); }}
                          onFocus={(e) => e.currentTarget.select()} onBlur={() => void flush()}
                          onKeyDown={(e) => onKey(e, "h", ri, d.day, members.length)}
                          onPaste={(e) => paste(e, (r, dd) => { const mm = members[r]; return mm && dd <= nDays && hourOk(dd, mm.from, mm.to) ? `${mm.id}:${dd}` : null; }, ri, d.day, applyH)}
                          className={cn(cellCls, au && (au.live ? "placeholder:font-medium placeholder:text-emerald-600 placeholder:italic" : "placeholder:text-slate-400 placeholder:italic"))} />
                      </td>
                    );
                  })}
                  <td className="border-r border-b border-slate-200 bg-emerald-50/50 px-2 text-right font-semibold">{c?.hours ? fmtNum(c.hours, 2) : ""}</td>
                  <td className="border-r border-b border-slate-200 bg-emerald-50/50 px-2 text-right">{c?.hours ? fmtNum(c.hours / 8, 2) : ""}</td>
                  <td className="border-r border-b border-slate-200 px-2 text-right text-slate-500">{c?.raw ? fmtNum(Math.round(c.raw)) : ""}</td>
                  <td className="border-r border-b border-slate-200 bg-amber-50/40 px-2 text-right">{c?.amount ? fmtNum(c.amount) : ""}</td>
                  <td className="border-r border-b border-slate-200 bg-red-50/40 px-2 text-right text-red-700">{c?.brak ? fmtNum(c.brak) : ""}</td>
                  <td className="border-b border-slate-200 bg-emerald-50 px-2 text-right font-semibold text-slate-900">{c && (c.amount || c.brak) ? fmtNum(c.net) : ""}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="sticky bottom-0 z-20 font-semibold text-slate-900">
            <tr>
              <td className="sticky left-0 z-30 border-t-2 border-r border-slate-300 bg-slate-100" />
              <td className="sticky left-8 z-30 border-t-2 border-r border-slate-300 bg-slate-100 px-2 py-1">Jami soat</td>
              {calc.dayHours.map((h, i) => <td key={i} className="border-t-2 border-r border-slate-300 bg-slate-100 text-center text-[11px]">{h ? fmtNum(h) : ""}</td>)}
              <td className="border-t-2 border-r border-slate-300 bg-emerald-100 px-2 text-right">{fmtNum(calc.total.hours, 2)}</td>
              <td className="border-t-2 border-r border-slate-300 bg-emerald-100 px-2 text-right">{fmtNum(calc.total.hours / 8, 2)}</td>
              <td className="border-t-2 border-r border-slate-300 bg-slate-100 px-2 text-right">{fmtNum(Math.round(calc.total.raw))}</td>
              <td className="border-t-2 border-r border-slate-300 bg-amber-100 px-2 text-right">{fmtNum(calc.total.amount)}</td>
              <td className="border-t-2 border-r border-slate-300 bg-red-50 px-2 text-right text-red-700">{fmtNum(calc.total.brak)}</td>
              <td className="border-t-2 border-slate-300 bg-emerald-100 px-2 text-right">{fmtNum(calc.total.net)}</td>
            </tr>
            <tr>
              <td className="sticky left-0 z-30 border-r border-slate-300 bg-amber-50" />
              <td className="sticky left-8 z-30 border-r border-slate-300 bg-amber-50 px-2 py-1">Kunlik fond</td>
              {calc.pool.map((p, i) => <td key={i} className={cn("border-r border-slate-300 bg-amber-50 text-center text-[10px] font-normal", p > 0 && !calc.dayHours[i] && "bg-red-100 text-red-700")} title={p ? fmtNum(Math.round(p)) : undefined}>{p ? fmtNum(Math.round(p / 1000)) : ""}</td>)}
              <td colSpan={6} className="bg-amber-50 px-2 text-right">fond {fmtNum(Math.round(calc.total.pool))} <span className="font-normal text-slate-500">(kunlikda — ming so&apos;m)</span></td>
            </tr>
          </tfoot>
        </table>
      </div>
      {hoursOk && data.addable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={addEmp} onChange={(e) => setAddEmp(e.target.value)} className="h-9 w-auto min-w-64" aria-label="Boshqa brigadadan xodim">
            <option value="">— boshqa brigadadan xodim (shu oyda ishlagan) —</option>
            {data.addable.filter((a) => !extra.includes(a.id)).map((a) => <option key={a.id} value={a.id}>{a.fullName} · {a.position}</option>)}
          </Select>
          <Button type="button" variant="secondary" size="sm" disabled={!addEmp} onClick={() => { setExtra((x) => [...x, addEmp]); setAddEmp(""); }}><Plus size={14} /> Qatorga qo&apos;shish</Button>
          <span className="text-xs text-slate-500">Soati yozilgach saqlanadi.</span>
        </div>
      )}

      {/* Mahsulot qatorlari × kun — soni */}
      {lines.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span>{showAll ? <>Barcha mahsulotlar: {lines.length}</> : <>Ishlab chiqarilgan mahsulotlar: {shown.length} / {lines.length}</>}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>{showAll ? "Faqat ishlab chiqarilganlar" : "Hamma mahsulotlar"}</Button>
        </div>
      )}
      <div className="relative max-w-full overflow-auto rounded-(--radius-card) border border-slate-300/80 bg-white shadow-(--shadow-card)">
        <table lang="ru" className="border-separate border-spacing-0 font-(family-name:--font-inter) text-[12px] tabular text-slate-800">
          <thead>
            <tr>
              <th className={cn(th, "sticky left-0 z-20 min-w-60 text-left")}>{data.brigade.isBru ? "Beton — m³" : "Mahsulot — soni (dona / m³)"}</th>
              <th className={cn(th, "min-w-24 text-right")}>Narx</th>
              {data.days.map((d) => <th key={d.day} className={dayTh(d)}>{d.day}</th>)}
              <th className={cn(th, "bg-emerald-50 px-2 text-right")}>Soni</th>
              <th className="border-b border-slate-300 bg-amber-50 px-2 py-1.5 text-right font-semibold">Summa</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((l, li) => {
              const total = Array.from({ length: nDays }, (_, i) => qtyOf(l.name, i + 1) ?? 0).reduce((s, x) => s + x, 0);
              return (
                <tr key={l.name}>
                  <td className={cn("sticky left-0 z-10 border-r border-b border-slate-200 bg-white px-1", editable && l.pin && "pr-5")}>
                    {editable && l.pin && !hasQty(l.name) && (
                      <button type="button" onClick={() => void dropLine(l)} title="Qatorni olish" aria-label={`${l.name} — qatorni olish`}
                        className="absolute top-1/2 right-0.5 -translate-y-1/2 rounded p-0.5 text-slate-300 hover:bg-red-50 hover:text-red-600"><X size={12} /></button>
                    )}
                    <input defaultValue={l.name} disabled={!editable} aria-label="Qator nomi" className="h-8 w-full bg-transparent px-1 font-medium text-slate-900 outline-none focus:bg-brand-50"
                      onBlur={(e) => { const t = e.target.value.trim(); const v = t && t !== l.name ? freeName(t, lines.filter((x) => x.name !== l.name)) : t; if (v && v !== l.name) { setKeep((p) => new Set(p).add(lineKey(v))); void saveMonth(lines.map((x) => (x.name === l.name ? { ...x, name: v, was: x.name } : x)), brakTxt); } else e.target.value = l.name; }} />
                  </td>
                  <td className="border-r border-b border-slate-200 p-0">
                    <input key={l.rate} defaultValue={l.rate ? String(l.rate) : ""} disabled={!editable} inputMode="decimal" aria-label={`${l.name} narxi`} className="h-8 w-full bg-transparent px-1 text-right outline-none focus:bg-brand-50"
                      onBlur={(e) => { const r = Number(numText(e.target.value)) || 0; if (r !== l.rate) void saveMonth(lines.map((x) => (x.name === l.name ? { ...x, rate: r } : x)), brakTxt); }} />
                  </td>
                  {data.days.map((d) => {
                    const k = `${l.name}${SEP}${d.day}`;
                    const aq = autoQ(l.name, d.day);
                    return (
                      <td key={d.day} className={cn("border-r border-b border-slate-200 p-0", d.weekend && "bg-sky-50/70", !dayOk(d.day) && "bg-slate-50")}>
                        <input data-g="q" data-r={li} data-d={d.day} value={qv[k] ?? ""} disabled={!dayOk(d.day)} inputMode="decimal" autoComplete="off" aria-label={`${l.name}, ${d.day}-kun soni`}
                          placeholder={aq != null ? fmtNum(aq, 3) : undefined}
                          title={aq != null ? "Ishlab chiqarishdan: brigada topshirig'i bo'yicha «bajarildi» qayd qilingan son. Ustiga yozilsa — qo'lda, 0 — olinmaydi" : undefined}
                          onChange={(e) => { setQv((p) => ({ ...p, [k]: e.target.value })); dirtyQ.current.add(k); touch(l.name); schedule(); }}
                          onFocus={(e) => e.currentTarget.select()} onBlur={() => void flush()}
                          onKeyDown={(e) => onKey(e, "q", li, d.day, shown.length)}
                          onPaste={(e) => paste(e, (r, dd) => (shown[r] && dd <= nDays && dayOk(dd) ? `${shown[r]!.name}${SEP}${dd}` : null), li, d.day, applyQ)}
                          className={cn(cellCls, aq != null && "placeholder:text-slate-400 placeholder:italic")} />
                      </td>
                    );
                  })}
                  <td className="border-r border-b border-slate-200 bg-emerald-50/50 px-2 text-right font-semibold">{total ? fmtNum(total, 3) : ""}</td>
                  <td className="border-b border-slate-200 bg-amber-50/40 px-2 text-right">{total ? fmtNum(Math.round(total * l.rate)) : ""}</td>
                </tr>
              );
            })}
            {lines.length > 0 && (() => {
              // Jami: har kun bo'yicha barcha mahsulot soni, oy jami soni va summasi
              const perDay = Array.from({ length: nDays }, (_, i) => lines.reduce((a, l) => a + (qtyOf(l.name, i + 1) ?? 0), 0));
              const all = perDay.reduce((a, x) => a + x, 0);
              const sum = lines.reduce((a, l) => a + Math.round(Array.from({ length: nDays }, (_, i) => qtyOf(l.name, i + 1) ?? 0).reduce((x, y) => x + y, 0) * l.rate), 0);
              const tdJ = "border-t-2 border-r border-slate-300 bg-slate-100 px-1 text-center font-semibold";
              return (
                <tr>
                  <td className="sticky left-0 z-10 border-t-2 border-r border-slate-300 bg-slate-100 px-2 py-1.5 font-semibold">{data.brigade.isBru ? "Jami, m³" : "Jami"}</td>
                  <td className={tdJ} />
                  {perDay.map((q, i) => <td key={i} className={tdJ}>{q ? fmtNum(q, 3) : ""}</td>)}
                  <td className="border-t-2 border-r border-slate-300 bg-emerald-100 px-2 text-right font-bold">{fmtNum(all, 3)}</td>
                  <td className="border-t-2 border-slate-300 bg-amber-100 px-2 text-right font-bold">{fmtNum(sum)}</td>
                </tr>
              );
            })()}
            {lines.length > 0 && shown.length === 0 && <tr><td colSpan={nDays + 4} className="px-3 py-6 text-center text-slate-500">Bu oyda hali ishlab chiqarilgan mahsulot yo&apos;q — son kiritish uchun «Hamma mahsulotlar»ni bosing</td></tr>}
            {lines.length === 0 && <tr><td colSpan={nDays + 4} className="px-3 py-6 text-center text-slate-500">{data.brigade.isBru ? <>Qator yo&apos;q — pastdan qo&apos;shing (masalan: Beton m 250, narx 1 m³ uchun) va sonini kunlarga yozing</> : <>Mahsulot qatori yo&apos;q — pastdan qo&apos;shing (masalan: Plita 63-12, narx 90 909) yoki Excel&apos;dan import qiling</>}</td></tr>}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="flex flex-wrap items-end gap-2">
          <Input value={newLine.name} onChange={(e) => setNewLine((x) => ({ ...x, name: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addLine(); } }} list="brigade-sheet-products" placeholder={data.brigade.isBru ? "Yangi qator: beton markasi" : "Yangi qator: mahsulot nomi"} className="h-9 w-64" />
          <datalist id="brigade-sheet-products">{lines.filter((l) => l.productId && !/ \(\d+\)$/.test(l.name)).map((l) => <option key={l.name} value={l.name} />)}</datalist>
          <Input value={newLine.rate} onChange={(e) => setNewLine((x) => ({ ...x, rate: e.target.value }))} placeholder="Narx (1 dona/m³)" inputMode="decimal" className="h-9 w-40" />
          <Button type="button" variant="secondary" size="sm" disabled={!newLine.name.trim()} onClick={() => void addLine()}><Plus size={14} /> Qator qo&apos;shish</Button>
          <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
            Brak (oy, so&apos;m):
            <Input value={brakTxt} onChange={(e) => setBrakTxt(e.target.value)} onBlur={() => { const cur = data.brakManual != null ? String(data.brakManual) : ""; if (brakTxt.trim() !== cur) void saveMonth(lines, brakTxt); }}
              placeholder={`yozuvlardan: ${fmtNum(data.brakAuto)}`} inputMode="decimal" className="h-9 w-44" title="Bo'sh qoldirilsa — brak yozuvlari (Brigadalar → Brak) yig'indisi" />
          </label>
          <span className="text-xs text-slate-500">Hisobda: {fmtNum(brakUsed)}</span>
        </div>
      )}
    </div>
  );
}
