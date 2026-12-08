"use client";

import { startTransition, useActionState, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FileSpreadsheet, Download, Upload, AlertTriangle, CheckCircle2, Maximize2, Eye, EyeOff, PencilLine, Check, X, ScanLine, Plus, Grid3x3, List, ArrowRightLeft } from "lucide-react";
import { Button, FormError, FormSuccess, FormWarning, InfoButton, Select, Table, Td, Th, Tr } from "@/components/ui";
import { DocScan, type ScanResult } from "@/components/doc-scan";
import { flatName, guessColumn, guessMatrix, headerRowIndex, matchKey, matrixColumns, maxLen, num, parseDate, str, trimEmptyRows, unpivotDayGroups, unpivotMatrix, valueKey, type ImportField, type MatrixCol, type MatrixGuess, type MatrixPick, type ValueMaps } from "@/lib/excel";
import { normalizeUnit } from "@/lib/unit";
import { dateRu, fmtNum, isoDate, money } from "@/lib/format";
import type { ActionState } from "@/lib/action";
import { cn } from "@/lib/utils";

type Row = Record<string, unknown>;
/**
 * Ko'rsatiladigan/yuboriladigan bitta qator: `i` — fayldagi tartib (tahrir shu bo'yicha saqlanadi),
 * `no` — jadvaldagi raqami, `n` — shu qatorga nechta fayl qatori birlashgani, `bad` — muammoli kataklar.
 */
type Flagged = { i: number; no: number; n: number; r: Row; bad: string[]; a?: Amount };
/** Qator bo'yicha pul: summa/NDS fayldan kelgan yoki hisoblangan. */
type Amount = { sum: number; nds: number; total: number; sumCalc: boolean; ndsCalc: boolean; mismatch: boolean };

/**
 * Summa/NDS ustunlarini boshqarish. `fill` berilsa fayldan kelmagan katak hisoblab to'ldiriladi
 * (summa = miqdor × narx, NDS = summa × rate); berilmasa faqat fayldagi qiymat ishlatiladi.
 * Ikkala holatda ham fayldagi summa miqdor × narxga to'g'ri kelmasa ogohlantiriladi.
 */
type AmountCols = { qtyKey: string; priceKey: string; sumKey: string; ndsKey?: string; rate?: number; fill?: boolean; vat?: VatCols };

/**
 * Kirim QQS'i (oldindan ko'rish serverdagi `importReceiptFromExcel` bilan bir xil hisoblasin):
 * `supplierName` — formadagi yetkazuvchi tanlovi, `supplierRates` — yetkazuvchi → QQS stavkasi (%, 0 yoki 12);
 * `inclusiveName` — "Narxlar QQS bilan" belgisi; `grossPriceKey` / `grossSumKey` — QQS bilan narx/summa ustunlari.
 * Summa ustunida QQS'siz summa, NDS ustunida QQS, jami — to'lanadigan summa (QQS bilan) ko'rinadi.
 */
type VatCols = { supplierName: string; supplierRates: Record<string, number>; inclusiveName: string; grossPriceKey?: string; grossSumKey?: string };

/**
 * Takroriy qatorlarni birlashtirish. `sum` — qo'shiladigan ustunlar (miqdor, summa, NDS);
 * qolgan hamma ustun "shaxsiy belgi": ularning birortasi boshqacha bo'lsa (masalan narxi yoki birligi)
 * qator birlashmaydi, alohida qoladi. `unitKeys` — birlik ustunlari: "letr" va "litir" bir xil deb qaraladi.
 */
type MergeCols = { sum: string[]; unitKeys?: string[] };

/**
 * Kamera bilan skaner: `endpoint` — rasmni o'qiydigan API, `enabled` — AI kaliti bormi (serverda tekshiriladi),
 * `meta` — hujjat sarlavhasidagi ma'lumot qaysi form maydoniga qo'yilishi ("supplier" → "supplierId").
 */
type ScanCols = { endpoint: string; enabled: boolean; meta?: Record<string, string>; label?: string };

/**
 * Kesishma (pivot) jadval rejimi: ustunlar — mijoz/obyekt, qatorlar — mahsulot, katak — miqdor.
 * Berilsa fayl turi o'qilganda aniqlanadi va har to'ldirilgan katak bitta qatorga yoyiladi
 * (qiymatlar shu maydonlarga tushadi). Foydalanuvchi qator/ustun tanlovini to'g'rilashi mumkin.
 */
type MatrixCols = { colKey: string; rowKey: string; qtyKey: string; unitKey?: string; dateKey?: string };

/** Matritsa qanday o'qilayotgani: qator/ustun tanlovi, ustunlar ro'yxati va ustun bo'yicha yetkazish sanasi. */
type MxState = MatrixPick & { cols: MatrixCol[]; dates: Record<number, string> };

/** Sana maydoni — kaliti `date` bilan tugaydi (date, birthDate, deliveryDate). */
const isDateKey = (k: string) => /date$/i.test(k);
/**
 * Fayl `raw` o'qiladi, shuning uchun Excel'dagi sana katagi seriya soni bo'lib keladi (45967) — u ISO sanaga
 * aylantiriladi: oynada sana ko'rinadi, server esa kun/oy tartibini adashtirmay o'qiydi. Matn sana o'zicha qoladi.
 */
const excelDate = (v: unknown) => {
  if (!/^\d{5}([.,]\d+)?$/.test(str(v))) return v;
  const d = parseDate(v, false, 1930);
  return d ? isoDate(d) : v;
};
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Jadval oxiridagi jami qatori sana katagida shunday yoziladi. */
const TOTAL_ROW = /^(jami|итого|итог|всего|жами)\b/i;

/** "Qiymatlarni moslash" jadvalining bitta qatori: fayldagi qiymat, nechta qatorda, taxmin va yakuniy tanlov ("" — yangi). */
type VmItem = { key: string; value: string; count: number; fromGroup: boolean; suggested: string; choice: string };

/** «+ Yangi …» tanlovining qiymati — haqiqiy qiymat bilan to'qnashmasin. */
const CREATE_OPT = "__yangi__";

/** Moslash tanlovlari guruhlari (`optgroup`) — tartib saqlanadi; guruhsizlari bo'sh nom bilan. */
function vmGroups<T extends { group?: string }>(opts: T[]): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const o of opts) { const g = o.group ?? ""; const l = out.get(g); if (l) l.push(o); else out.set(g, [o]); }
  return [...out.entries()];
}

const PREVIEW = 15; // sahifada shuncha qator; qolgani "Batafsil ko'rish" modalida

/** Excel formulasining xatosi ("#VALUE!", "#N/A"…) — ma'lumot emas, bo'sh katak deb olinadi. */
const XL_ERR = /^#(value|ref|div\/0|n\/a|name|null|num|spill|calc|getting_data)[!?]?$/i;
const cell = (v: unknown) => (typeof v === "string" && XL_ERR.test(v.trim()) ? "" : v ?? "");

/**
 * Bir xil qatorlarni bitta qilib, `sumKeys` ustunlarini qo'shib chiqadi.
 * Tenglik `sumKeys`dan tashqari hamma maydon bo'yicha tekshiriladi — bitta ustunda farq bo'lsa, alohida qator.
 */
function mergeRows(rows: { r: Row; i: number }[], keys: string[], { sum: sumKeys, unitKeys = [] }: MergeCols) {
  const idKeys = keys.filter((k) => !sumKeys.includes(k));
  // Taqqoslash uchun qiymat: birlik — kanonik ko'rinishda, raqam — soni bo'yicha ("9,818" = 9818), matn — kichik harfda
  const idOf = (r: Row, k: string) => {
    const v = str(r[k]);
    if (unitKeys.includes(k)) return normalizeUnit(v) ?? v.toLowerCase();
    const n = num(v);
    return v !== "" && Number.isFinite(n) ? String(n) : v.toLowerCase();
  };
  const out: { r: Row; i: number; n: number }[] = [];
  const at = new Map<string, number>();
  for (const { r, i } of rows) {
    const id = idKeys.map((k) => idOf(r, k)).join("|\u0000|");
    const j = at.get(id);
    if (j === undefined) { at.set(id, out.length); out.push({ r: { ...r }, i, n: 1 }); continue; }
    const g = out[j];
    g.n++;
    for (const k of sumKeys) {
      if (str(g.r[k]) === "" && str(r[k]) === "") continue; // ikkalasi ham bo'sh — bo'sh qoladi
      const a = num(g.r[k]), b = num(r[k]);
      g.r[k] = (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0);
    }
  }
  return out;
}

/**
 * Umumiy Excel import: fayl → brauzerda o'qiladi (SheetJS) → ustunlar maydonlarga moslanadi → oldindan ko'rish → server action.
 * Server action `rows` (JSON, maydon kalitlari bo'yicha) va `children` ichidagi qo'shimcha maydonlarni oladi.
 * Ko'p qator bir vaqtda yuboriladi — bitta hujjat / bitta import.
 */
export function ExcelImport({ fields, action, children, submitLabel = "Import qilish", templateName = "namuna", example, amountCols, merge, scan, scanOnly, matrix, dayGroups, allowExtra, onSuccess, pickSheet, onSheet }: {
  fields: ImportField[];
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children?: React.ReactNode;
  submitLabel?: string;
  templateName?: string;
  example?: Record<string, string | number>;
  amountCols?: AmountCols;
  merge?: MergeCols;
  scan?: ScanCols;
  /** Faqat kamera skaneri: Excel fayl tanlash va namuna yashirin. */
  scanOnly?: boolean;
  /** Kesishma jadvalni ham qabul qilish (ustunlar — mijoz, qatorlar — mahsulot). */
  matrix?: MatrixCols;
  /**
   * Kunlik qarz jadvalini ham qabul qilish (qator — mijoz, har sana ostida Kirim / Chiqim / Qoldiq):
   * o'qilganda Nomi · Sana · Kirim · Chiqim · Qoldiq ro'yxatiga yoyiladi (`unpivotDayGroups`).
   */
  dayGroups?: boolean;
  /** «+ Ustun qo'shish» tugmasi: foydalanuvchi o'zi nom beradigan qo'shimcha ustunlar (jadvalda ko'rinadi, namuna faylga tushadi). */
  allowExtra?: boolean;
  /** Server action sahifani almashtirmay `ok` qaytarsa chaqiriladi (oyna ichidagi import — ro'yxatni yangilash uchun). */
  onSuccess?: () => void;
  /** Ko'p varaqli faylda qaysi varaq birinchi ochilsin (sukut — birinchisi). Foydalanuvchi keyin o'zi almashtiradi. */
  pickSheet?: (names: string[]) => number;
  /** Varaq o'qilganda chaqiriladi — sahifa varaq nomi/sarlavhasidan qo'shimcha ma'lumot oladi (masalan oy). */
  onSheet?: (name: string, aoa: unknown[][]) => void;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [parseErr, setParseErr] = useState("");
  const [modal, setModal] = useState(false); // "Batafsil ko'rish" oynasi
  const [editing, setEditing] = useState(false); // oynada kataklarni tahrirlash
  const [edits, setEdits] = useState<Record<string, string>>({}); // "qator:maydon" → yangi qiymat
  const [onlyBad, setOnlyBad] = useState(false); // faqat muammoli qatorlarni ko'rsatish
  const [skipBad, setSkipBad] = useState(false); // muammoli qatorlarni o'tkazib yuborib import qilish
  const [mergeOn, setMergeOn] = useState(true); // takroriy qatorlarni birlashtirib, miqdorlarni qo'shish
  const [scanNote, setScanNote] = useState(""); // skanerdan nima o'qilgani haqida qisqa xabar
  const [shapeNote, setShapeNote] = useState(""); // kunlik jadval qatorlarga yoyilgani haqida
  const [extra, setExtra] = useState<{ key: string; label: string }[]>([]); // «+» bilan qo'shilgan ustunlar
  const [hidden, setHidden] = useState<Set<string>>(new Set()); // «×» bilan olib tashlangan tayyor ustunlar
  const [sheet, setSheet] = useState<unknown[][] | null>(null); // xom varaq — matritsani qayta yoyish uchun saqlanadi
  const [mx, setMx] = useState<MxState | null>(null); // matritsa rejimi tanlovi; null — oddiy ro'yxat
  // "Qiymatlarni moslash": maydon → fayldagi qiymat (valueKey) → tanlangan tizim qiymati ("" — yangi qo'shiladi)
  const [vmChoice, setVmChoice] = useState<Record<string, Record<string, string>>>({});
  // «+ Yangi …» mini-formasi ochiq turgan qatorlar: `${maydon}:${kalit}`
  const [vmCreating, setVmCreating] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const extraSeq = useRef(0);
  // Ko'p varaqli fayl: varaq nomlari va tanlangani; kitobning o'zi — varaq almashtirilganda qayta o'qish uchun
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const bookRef = useRef<{ read: (name: string) => unknown[][] } | null>(null);
  // QQS rejimi: formadagi yetkazuvchi va "Narxlar QQS bilan" belgisi o'zgarsa — oldindan ko'rish qayta hisoblanadi
  const vatCols = amountCols?.vat;
  const [vatForm, setVatForm] = useState<{ rate: number; inclusive: boolean }>({ rate: 12, inclusive: false });
  useEffect(() => {
    const form = formRef.current;
    if (!vatCols || !form) return;
    const read = () => {
      const sup = form.elements.namedItem(vatCols.supplierName) as HTMLSelectElement | null;
      const inc = form.elements.namedItem(vatCols.inclusiveName) as HTMLInputElement | null;
      // Forma ichida «+» bilan hozirgina qo'shilgan yetkazuvchi `supplierRates` da yo'q — stavka tanlovning `data-vat-rate` sidan
      const own = sup?.selectedOptions?.[0]?.dataset.vatRate;
      setVatForm({ rate: own ? Number(own) : sup?.value ? vatCols.supplierRates[sup.value] ?? 12 : 12, inclusive: !!inc?.checked });
    };
    read();
    form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, [vatCols]);

  // Guruh sarlavhasidan qiymat olish belgilari (masalan "groupRows") — formadagi holati kuzatiladi
  const toggleNames = fields.map((f) => f.valueMap?.groupRows?.toggle).filter((n): n is string => !!n).join(",");
  const [toggles, setToggles] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const form = formRef.current;
    if (!toggleNames || !form) return;
    const read = () => setToggles(Object.fromEntries(toggleNames.split(",").map((n) => [n, !!(form.elements.namedItem(n) as HTMLInputElement | null)?.checked])));
    read();
    form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, [toggleNames]);

  // Olib tashlanmagan tayyor ustunlar (majburiysi olib tashlanmaydi)
  const shownFields = useMemo(() => fields.filter((f) => f.required || !hidden.has(f.key)), [fields, hidden]);
  const hiddenFields = useMemo(() => fields.filter((f) => !f.required && hidden.has(f.key)), [fields, hidden]);

  // Tayyor ustunlar + qo'shilgan ustunlar: moslash, jadval va namuna fayl shu ro'yxat bo'yicha ishlaydi
  const allFields: ImportField[] = useMemo(
    () => [...shownFields, ...extra.map((e) => ({ key: e.key, label: e.label.trim() || "Nomsiz ustun", synonyms: [] as string[] }))],
    [shownFields, extra],
  );

  const addExtra = () => { extraSeq.current += 1; setExtra((l) => [...l, { key: `extra${extraSeq.current}`, label: "" }]); };
  /** Tayyor ustunni jadvaldan va namuna fayldan olib tashlash (majburiy ustun olib tashlanmaydi). */
  const removeField = (key: string) => {
    setSkipBad(false);
    setHidden((h) => new Set(h).add(key));
    setMap((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key)));
    setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.endsWith(`:${key}`))));
  };
  /** Olib tashlangan ustunni qaytarish; fayl tanlangan bo'lsa mos ustun yana o'zi topiladi. */
  const restoreField = (key: string) => {
    setHidden((h) => { const n = new Set(h); n.delete(key); return n; });
    const fl = fields.find((f) => f.key === key);
    if (!fl || headers.length === 0) return;
    const taken = new Set(Object.values(map));
    const g = guessColumn(headers, fl.synonyms, taken);
    if (g) setMap((m) => ({ ...m, [key]: g }));
  };
  const removeExtra = (key: string) => {
    setSkipBad(false);
    setExtra((l) => l.filter((e) => e.key !== key));
    setMap((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key)));
    setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.endsWith(`:${key}`))));
  };

  const onFile = async (f: File | undefined) => {
    setParseErr(""); setRows([]); setHeaders([]); setMap({}); setScanNote(""); setShapeNote(""); setSheet(null); setMx(null); setSheetNames([]); bookRef.current = null;
    setModal(false); setEditing(false); setEdits({}); setOnlyBad(false); setSkipBad(false); setVmChoice({});
    if (!f) return;
    setFileName(f.name);
    try {
      const XLSX = await import("xlsx");
      // raw: CSV/matnda "2,5" kabi qiymatlar raqamga aylantirilmasin (25 bo'lib ketadi) — `num()` o'zi tozalaydi
      // CSV/matn — UTF-8 satr sifatida (kirill sarlavhalar buzilmasin), Excel — baytlar
      const isText = /\.(csv|txt)$/i.test(f.name) || f.type.startsWith("text/");
      const wb = isText ? XLSX.read(await f.text(), { type: "string", raw: true }) : XLSX.read(await f.arrayBuffer(), { type: "array", raw: true });
      // Excel varag'ining "ishlatilgan sohasi" ko'pincha jadval tugagach ham davom etadi (formatlangan
      // bo'sh qatorlar) — ularni kesmasak jadval yuz minglab bo'sh qator bo'lib ko'rinadi
      bookRef.current = { read: (name) => trimEmptyRows(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "", raw: true })) };
      const names = wb.SheetNames;
      const pick = pickSheet ? pickSheet(names) : 0;
      setSheetNames(names);
      loadSheet(names, pick >= 0 && pick < names.length ? pick : 0);
    } catch (e) { setParseErr(`Faylni o'qib bo'lmadi: ${e instanceof Error ? e.message : String(e)}`); }
  };

  /** Tanlangan varaqni jadvalga yoyish (fayl ochilganda va varaq almashtirilganda). */
  const loadSheet = (names: string[], i: number) => {
    const book = bookRef.current;
    if (!book) return;
    setSheetIdx(i); setParseErr(""); setEdits({}); setVmChoice({}); setOnlyBad(false); setSkipBad(false); setModal(false); setEditing(false);
    let aoa = book.read(names[i]);
    if (!aoa.length) { setSheet(null); setRows([]); setHeaders([]); setMap({}); setShapeNote(""); setParseErr(names.length > 1 ? `«${names[i]}» varag'i bo'sh` : "Fayl bo'sh"); return; }
    onSheet?.(names[i], aoa);
    // Kunlik qarz jadvali — oddiy ro'yxatga yoyiladi, keyingi qadamlar (moslash, tekshirish) o'zgarmaydi
    const days = dayGroups ? unpivotDayGroups(aoa) : null;
    if (days) aoa = days.aoa;
    setShapeNote(days ? `kunlik jadval: ${days.parties} ta nom, ${days.days} kun → ${days.aoa.length - 1} ta qator (harakatsiz kunlar tashlab ketildi${days.future.length ? `; kelajak sana o'qilmadi: ${days.future.map((d) => d.slice(8, 10) + "." + d.slice(5, 7)).join(", ")}` : ""})` : "");
    setSheet(aoa);
    // Kesishma jadval bo'lsa o'zi matritsa rejimida ochiladi; aks holda oddiy ro'yxat
    const g = matrix ? guessMatrix(aoa) : null;
    if (g?.ok) applyMatrix(aoa, mxFromGuess(g));
    else applyList(aoa);
  };

  /** Oddiy ro'yxat: sarlavha qatori (tepadagi nom qatori o'tkazib yuboriladi), qolganlari ma'lumot; ustunlar maydonlarga taxminan moslanadi. */
  const applyList = (aoa: unknown[][]) => {
    const hi = headerRowIndex(aoa);
    if (hi < 0) { setParseErr("Fayl bo'sh"); return; }
    const hdr = aoa[hi].map((c, i) => str(c) || `Ustun ${i + 1}`);
    const data = aoa.slice(hi + 1).filter((r) => r.some((c) => str(c) !== "")).map((r) => Object.fromEntries(hdr.map((h, i) => [h, cell(r[i])])));
    setMx(null); setHeaders(hdr); setRows(data);
    setEdits({}); setSkipBad(false); setOnlyBad(false);
    const taken = new Set<string>(); const m: Record<string, string> = {};
    for (const fl of fields) { if (!fl.required && hidden.has(fl.key)) continue; const g = guessColumn(hdr, fl.synonyms, taken); if (g) { m[fl.key] = g; taken.add(g); } }
    // Qo'shilgan ustun o'z nomi bo'yicha izlanadi ("Partiya" → fayldagi "Partiya raqami")
    for (const e of extra) { const n = e.label.trim().toLowerCase(); if (!n) continue; const g = guessColumn(hdr, [n], taken); if (g) { m[e.key] = g; taken.add(g); } }
    setMap(m);
  };

  const labelOf = (key: string) => allFields.find((f) => f.key === key)?.label ?? key;
  /** Yoyilgan jadval ustunlari shu tartibda chiqadi. */
  const mxKeys = matrix ? ([matrix.colKey, matrix.rowKey, matrix.unitKey, matrix.qtyKey, matrix.dateKey].filter(Boolean) as string[]) : [];
  const mxFromGuess = (g: MatrixGuess): MxState => ({
    headerRow: g.headerRow, dateRow: g.dateRow, nameCol: g.nameCol, unitCol: g.unitCol, use: g.use, cols: g.cols,
    dates: Object.fromEntries(g.cols.map((c) => [c.i, c.date])),
  });

  /**
   * Matritsani qatorlarga yoyadi: har to'ldirilgan katak — bitta qator (mijoz, mahsulot, miqdor, sana).
   * Natija xuddi oddiy fayldan kelgandek jadvalga tushadi — tekshirish/tahrirlash o'zgarmaydi.
   */
  const applyMatrix = (aoa: unknown[][], m: MxState) => {
    if (!matrix) return;
    const out = unpivotMatrix(aoa, m, m.dates);
    setMx(m);
    setHeaders(mxKeys.map(labelOf));
    setRows(out.map((o) => Object.fromEntries(mxKeys.map((k) => [labelOf(k),
      k === matrix.colKey ? o.col : k === matrix.rowKey ? o.name : k === matrix.qtyKey ? o.qty : k === matrix.unitKey ? o.unit : o.date]))));
    setMap(Object.fromEntries(mxKeys.map((k) => [k, labelOf(k)])));
    setEdits({}); setSkipBad(false); setOnlyBad(false); setEditing(false);
  };

  /** Qator/ustun tanlovi o'zgardi — ustunlar ro'yxati va sanalar qaytadan aniqlanadi. */
  const setPick = (patch: Partial<Omit<MatrixPick, "use">>) => {
    if (!sheet || !mx) return;
    const base = { headerRow: mx.headerRow, dateRow: mx.dateRow, nameCol: mx.nameCol, unitCol: mx.unitCol, ...patch };
    const cols = matrixColumns(sheet, base);
    applyMatrix(sheet, {
      ...base, cols,
      dates: Object.fromEntries(cols.map((c) => [c.i, mx.dates[c.i] ?? c.date])),
      use: cols.filter((c) => !c.skip && c.n > 0).map((c) => c.i),
    });
  };
  const toggleCol = (i: number) => sheet && mx && applyMatrix(sheet, { ...mx, use: mx.use.includes(i) ? mx.use.filter((x) => x !== i) : [...mx.use, i].sort((a, b) => a - b) });
  const setColDate = (i: number, v: string) => sheet && mx && applyMatrix(sheet, { ...mx, dates: { ...mx.dates, [i]: v } });
  const toMatrix = () => sheet && applyMatrix(sheet, mxFromGuess(guessMatrix(sheet)));

  /**
   * Skaner natijasi: qatorlar xuddi Excel'dan kelgandek jadvalga tushadi (ustunlar to'g'ridan-to'g'ri mos),
   * hujjat sarlavhasi (yetkazuvchi, sana, raqam) esa formadagi tegishli maydonlarga qo'yiladi.
   */
  const onScan = (r: ScanResult) => {
    const hdr = fields.map((f) => f.label);
    setFileName(`Skaner${r.doc.docNo ? ` · № ${r.doc.docNo}` : ""}`);
    setParseErr(""); setSheetNames([]); bookRef.current = null;
    setHeaders(hdr);
    setRows(r.rows.map((row) => Object.fromEntries(fields.map((f) => [f.label, row[f.key] ?? ""]))));
    setMap(Object.fromEntries(fields.map((f) => [f.key, f.label])));
    setSheet(null); setMx(null);
    setEdits({}); setOnlyBad(false); setSkipBad(false); setModal(false); setEditing(false);
    setScanNote([`${r.rows.length} ta qator o'qildi`, ...applyMeta(r.doc)].join(" · "));
  };

  /** Hujjat sarlavhasini formaga qo'yadi; nima qo'yilgani (yoki topilmagani) haqida qisqa izohlar qaytaradi. */
  const applyMeta = (doc: ScanResult["doc"]): string[] => {
    const form = formRef.current;
    if (!form || !scan?.meta) return [];
    const out: string[] = [];
    for (const [key, name] of Object.entries(scan.meta)) {
      const v = (doc as Record<string, string>)[key]?.trim();
      if (!v) continue;
      const el = form.elements.namedItem(name);
      if (el instanceof HTMLSelectElement) {
        const want = flatName(v);
        const opt = [...el.options].find((o) => o.value && flatName(o.text) && (flatName(o.text) === want || flatName(o.text).includes(want) || want.includes(flatName(o.text))));
        if (opt) { el.value = opt.value; out.push(`yetkazuvchi: ${opt.text}`); }
        else out.push(`«${v}» ro'yxatda topilmadi — qo'lda tanlang`);
      } else if (el instanceof HTMLInputElement && el.type === "date") {
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { el.value = v; out.push(`sana: ${v}`); }
      } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (!el.value.trim()) { el.value = key === "docNo" ? `Nakladnoy № ${v}` : v; out.push(`№ ${v}`); }
      }
    }
    return out;
  };

  const downloadTemplate = async () => {
    const XLSX = await import("xlsx");
    const ws = XLSX.utils.json_to_sheet([Object.fromEntries(allFields.map((f) => [f.label, example?.[f.key] ?? ""]))]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Import");
    XLSX.writeFile(wb, `${templateName}.xlsx`);
  };

  // Moslangan qatorlar — server shu JSON ni oladi. Oynada tahrirlangan katak fayldagi qiymatdan ustun turadi.
  const mapped = useMemo(() => rows.map((r, i) => Object.fromEntries(allFields.map((f) => {
    const e = edits[`${i}:${f.key}`];
    const v = map[f.key] ? r[map[f.key]] : "";
    return [f.key, e !== undefined ? e : isDateKey(f.key) ? excelDate(v) : v];
  }))), [rows, map, allFields, edits]);

  // ── Qiymatlarni moslash: ustundagi (va guruh sarlavhasidagi) har xil qiymatlar → tizimdagi qiymat ──
  const vmFields = useMemo(() => (mx ? [] : shownFields.filter((f) => f.valueMap)), [mx, shownFields]);
  const vmLists = useMemo(() => {
    const out: Record<string, VmItem[]> = {};
    for (const f of vmFields) {
      const spec = f.valueMap!;
      const g = spec.groupRows && toggles[spec.groupRows.toggle] ? spec.groupRows : null;
      const others = allFields.map((x) => x.key).filter((k) => k !== f.key && k !== g?.nameKey);
      const seen = new Map<string, VmItem>();
      const add = (raw: string, fromGroup: boolean) => {
        const value = raw.replace(/\s+/g, " ");
        const key = valueKey(value);
        if (!key) return;
        const cur = seen.get(key);
        if (cur) { cur.count++; return; }
        // Taxmin: nomi bir xil (kirill/lotin, katta-kichik harf, belgilarsiz) mavjud qiymat
        const mk = matchKey(value);
        // «Бригадир 1» → «Brigadir»: oxiridagi raqam tashlab ham solishtiriladi; `aliases` — «Кассир» → «Kassa / bank»
        const base = mk.replace(/\d+$/, "");
        const hit = spec.options.find((o) => valueKey(o.value) === key)
          ?? (mk ? spec.options.find((o) => matchKey(o.value) === mk) : undefined)
          ?? (mk ? spec.options.find((o) => o.aliases?.includes(mk)) : undefined)
          ?? (base && base !== mk ? spec.options.find((o) => matchKey(o.value) === base || o.aliases?.includes(base)) : undefined);
        const suggested = hit?.value ?? "";
        const picked = vmChoice[f.key]?.[key];
        seen.set(key, { key, value, count: 1, fromGroup, suggested, choice: picked !== undefined && (picked === "" || spec.options.some((o) => o.value === picked)) ? picked : suggested });
      };
      for (const r of mapped) {
        const v = str(r[f.key]);
        if (v) { add(v, false); continue; }
        // Faqat nomi bor, qolgan kataklari bo'sh qator — bo'lim sarlavhasi (server ham shunday ajratadi)
        if (g && str(r[g.nameKey]) && others.every((k) => str(r[k]) === "") && !g.skip?.(str(r[g.nameKey]))) add(str(r[g.nameKey]), true);
      }
      out[f.key] = [...seen.values()];
    }
    return out;
  }, [vmFields, allFields, mapped, toggles, vmChoice]);
  // Serverga: faqat mavjud qiymatga moslanganlari (nomi farq qilsa); qolgani fayldagicha — yangi bo'lib qo'shiladi
  const valueMaps: ValueMaps = Object.fromEntries(Object.entries(vmLists).map(([k, items]) => [k,
    Object.fromEntries(items.filter((x) => x.choice && valueKey(x.choice) !== x.key).map((x) => [x.value, x.choice]))]));
  const setVm = (field: string, key: string, v: string) => setVmChoice((c) => ({ ...c, [field]: { ...c[field], [key]: v } }));
  /** Oldindan ko'rishda: moslangan qiymat tizimdagi nomi bilan ko'rinadi. */
  const shownValue = (field: string, v: string) => {
    const k = valueKey(v);
    const x = k ? vmLists[field]?.find((i) => i.key === k) : undefined;
    return x?.choice && valueKey(x.choice) !== k ? x.choice : "";
  };

  const missingRequired = fields.filter((f) => f.required && !map[f.key]);
  const numericKeys = fields.filter((f) => /qty|price|amount|sum|nds/.test(f.key)).map((f) => f.key);
  const requiredKeys = fields.filter((f) => f.required).map((f) => f.key);
  // Majburiy maydonlari butunlay bo'sh qator — faylning ortiqcha satri (izoh, "jami", bo'sh qator):
  // muammo emas, shunchaki import qilinmaydi — aks holda katta fayl bitta tugmani ham bloklab qo'yadi.
  // Sana katagida «Jami» / «Итого» turgan qator ham (jadval eksporti oxiridagi jami) — ma'lumot emas
  const isBlank = (r: Row) => requiredKeys.length > 0
    && (requiredKeys.every((k) => str(r[k]) === "") || requiredKeys.some((k) => /date$/i.test(k) && TOTAL_ROW.test(str(r[k]))));
  // Fayldagi tartib (`i`) saqlanadi — tahrirlar shu raqam bo'yicha yoziladi
  const dataRows = mapped.map((r, i) => ({ r, i })).filter((x) => !isBlank(x.r));
  const blankCount = mapped.length - dataRows.length;
  // Takroriy qatorlar bitta qatorga yig'iladi (miqdorlar qo'shiladi); bitta ustunda farq bo'lsa — alohida qator
  const view = merge && mergeOn ? mergeRows(dataRows, allFields.map((f) => f.key), merge) : dataRows.map((x) => ({ ...x, n: 1 }));
  const mergedAway = dataRows.length - view.length;

  // Summa/NDS: fayldagi qiymat ustun, bo'lmasa (fill bo'lsa) miqdor × narxdan hisoblanadi
  const ac = amountCols;
  const amount = (r: Row): Amount | undefined => {
    if (!ac) return undefined;
    const calc = num(r[ac.qtyKey]) * num(r[ac.priceKey]);
    const base = Number.isFinite(calc) ? calc : 0;
    const fs = str(r[ac.sumKey]) === "" ? NaN : num(r[ac.sumKey]);
    const fn = ac.ndsKey && str(r[ac.ndsKey]) !== "" ? num(r[ac.ndsKey]) : NaN;
    const hasFs = Number.isFinite(fs), hasFn = Number.isFinite(fn);
    if (ac.vat) {
      // Kirim QQS'i — server qoidasi: "Narx QQS bilan" → "Narx" → "Summa QQS bilan" → "Summa";
      // "Narx"/"Summa" QQS'siz, "Narxlar QQS bilan" belgilansa — QQS bilan. QQS = stavka (yetkazuvchidan).
      const v = ac.vat, k = vatForm.rate / 100, q = num(r[ac.qtyKey]);
      const cellNum = (key?: string) => (key && str(r[key]) !== "" ? num(r[key]) : NaN);
      const gp = cellNum(v.grossPriceKey), gs = cellNum(v.grossSumKey), p = num(r[ac.priceKey]);
      const [line, gross] = Number.isFinite(gp) ? [q * gp, true]
        : str(r[ac.priceKey]) !== "" && Number.isFinite(p) ? [q * p, vatForm.inclusive]
        : Number.isFinite(gs) ? [gs, true]
        : hasFs ? [fs, vatForm.inclusive] : [0, false];
      const ln = Number.isFinite(line) ? line : 0;
      const net = gross ? ln / (1 + k) : ln;
      const vat = gross ? ln - net : net * k;
      return { sum: net, nds: vat, total: net + vat, sumCalc: !hasFs && net > 0, ndsCalc: !hasFn && vat > 0, mismatch: !gross && hasFs && base > 0 && Math.abs(fs - base) > 0.5 };
    }
    const sum = hasFs ? fs : ac.fill ? base : 0;
    const nds = hasFn ? fn : ac.fill && ac.rate ? sum * ac.rate : 0;
    return {
      sum, nds, total: sum + nds,
      sumCalc: !hasFs && !!ac.fill && base > 0,
      ndsCalc: !hasFn && !!ac.fill && !!ac.rate && sum > 0,
      mismatch: hasFs && base > 0 && Math.abs(fs - base) > 0.5,
    };
  };

  // Har qator uchun muammoli katak kalitlari: majburiy maydon bo'sh yoki raqam noto'g'ri
  const flagged: Flagged[] = view.map((g, pos) => ({
    i: g.i, no: pos + 1, n: g.n, r: g.r,
    a: amount(g.r),
    bad: [
      ...fields.filter((f) => f.required && str(g.r[f.key]) === "").map((f) => f.key),
      ...numericKeys.filter((k) => str(g.r[k]) !== "" && Number.isNaN(num(g.r[k]))),
    ],
  }));
  const badList = flagged.filter((x) => x.bad.length > 0);
  const allRows = flagged.map((x) => x.r);
  const validRows = flagged.filter((x) => x.bad.length === 0).map((x) => x.r);
  const emptyCells = badList.reduce((n, x) => n + x.bad.length, 0);
  const editCount = Object.keys(edits).length;
  const ready = allRows.length > 0 && missingRequired.length === 0 && badList.length === 0;
  // Muammolilarini tashlab, qolganini qo'shish mumkin bo'lgan holat
  const canSkip = allRows.length > 0 && missingRequired.length === 0 && badList.length > 0 && validRows.length > 0;
  const submitValid = () => { flushSync(() => setSkipBad(true)); formRef.current?.requestSubmit(); };
  // `onSubmit` + `startTransition`: `<form action>` bo'lsa React 19 action'dan keyin formani reset qiladi — «Qiymatlarni
  // moslash» va `children` dagi select'lar ko'rinishda standartga qaytadi (holat esa eskisicha qoladi, chalg'itadi)
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    // Portal orqali ko'tarilgan ichki forma (masalan «+ Yangi …» oynasi) — unga tegilmaydi
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => formAction(fd));
  };
  const mismatches = flagged.filter((x) => x.a?.mismatch).length;

  const source = onlyBad ? badList : flagged;
  const totals = source.reduce((a, x) => (x.a ? { sum: a.sum + x.a.sum, nds: a.nds + x.a.nds, total: a.total + x.a.total } : a), { sum: 0, nds: 0, total: 0 });

  // Import sahifani almashtirmay tugasa — chaqiruvchiga xabar (ro'yxat yangilanadi)
  const doneRef = useRef(onSuccess);
  doneRef.current = onSuccess;
  useEffect(() => { if (state?.ok) doneRef.current?.(); }, [state]);

  // Oyna ochiq ekan: Esc bilan yopiladi, orqa fon skroll qilinmaydi
  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModal(false); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [modal]);

  const setCell = (i: number, key: string, v: string) => { setSkipBad(false); setEdits((e) => ({ ...e, [`${i}:${key}`]: v })); };

  /** Maydonga ustun tanlash; ustun almashtirilganda shu maydon bo'yicha qo'lda tahrirlar bekor qilinadi. */
  const pickColumn = (key: string, col: string) => {
    setSkipBad(false);
    setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.endsWith(`:${key}`))));
    setMap((m) => ({ ...m, [key]: col }));
  };

  /** Qo'shilgan ustunning nomi: shu nom jadval sarlavhasi bo'ladi va namuna faylga tushadi. */
  const extraName = (e: { key: string; label: string }) => (
    <div className="flex items-center gap-1">
      <input value={e.label} autoFocus={e.label === ""} placeholder="Ustun nomi" aria-label="Ustun nomi"
        onChange={(ev) => setExtra((l) => l.map((x) => (x.key === e.key ? { ...x, label: ev.target.value } : x)))}
        onKeyDown={(ev) => { if (ev.key === "Enter") ev.preventDefault(); }}
        className={cn("min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-xs font-medium text-slate-900 outline-none focus:border-slate-900",
          e.label.trim() ? "border-slate-200" : "border-amber-300 placeholder:text-amber-500")} />
      <button type="button" onClick={() => removeExtra(e.key)} aria-label="Ustunni olib tashlash"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-100 hover:text-red-600"><X size={13} /></button>
    </div>
  );

  /** Olib tashlangan ustunlar: bosilsa qaytadi. */
  const restoreRow = hiddenFields.length > 0 && (
    <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
      Olib tashlangan ustunlar:
      {hiddenFields.map((f) => (
        <button key={f.key} type="button" onClick={() => restoreField(f.key)} title="Ustunni qaytarish"
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-slate-300 px-1.5 py-0.5 font-medium text-slate-500 transition hover:border-slate-500 hover:text-slate-800">
          <Plus size={11} /> {f.label}
        </button>
      ))}
      <span className="text-slate-400">— bosilsa qaytadi</span>
    </p>
  );

  /** Fayl tanlanmagan holat: tayyor ustunlar chiplari, keraksizini «×» bilan olib tashlash. */
  const fieldChips = (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-slate-500">Ustunlar:</span>
      {shownFields.map((f) => (
        <span key={f.key} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">
          {f.label}{f.required && <span className="text-slate-400"> *</span>}
          {!f.required && (
            <button type="button" onClick={() => removeField(f.key)} aria-label={`${f.label} ustunini olib tashlash`} title="Ustunni olib tashlash"
              className="inline-flex h-4 w-4 items-center justify-center rounded text-slate-400 transition hover:bg-slate-100 hover:text-red-600"><X size={11} /></button>
          )}
        </span>
      ))}
    </div>
  );

  const addExtraBtn = (
    <button type="button" onClick={addExtra}
      className="inline-flex items-center gap-1.5 rounded-lg border-2 border-dashed border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-slate-500 hover:bg-slate-50">
      <Plus size={14} /> Ustun qo&apos;shish
    </button>
  );
  const colCount = 1 + allFields.length;

  const headRow = (
    <tr><Th>#</Th>{allFields.map((f) => <Th key={f.key} right={numericKeys.includes(f.key)}>{f.label}{f.required && " *"}</Th>)}</tr>
  );

  /** Bitta qator: `canEdit` bo'lsa kataklar input bo'lib chiqadi. */
  const renderRow = (x: Flagged, canEdit: boolean) => {
    const a = x.a;
    return (
      <Tr key={x.no} className={x.bad.length ? "bg-red-50/60" : undefined}>
        <Td className="whitespace-nowrap text-slate-400">
          {x.no}
          {x.n > 1 && <span className="ml-1 rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-700" title={`Faylda ${x.n} ta bir xil qator edi — miqdorlari qo'shildi`}>×{x.n}</span>}
        </Td>
        {allFields.map((f) => {
          const v = str(x.r[f.key]);
          // Birlashtirilgan (qo'shilgan) raqam — mingliklar bilan ko'rsatiladi; serverga baribir to'liq qiymat ketadi
          const iso = isDateKey(f.key) ? ISO_DAY.exec(v) : null;
          const shown = iso ? dateRu(new Date(+iso[1], +iso[2] - 1, +iso[3])) : typeof x.r[f.key] === "number" ? fmtNum(x.r[f.key] as number, 3) : v;
          const isBad = x.bad.includes(f.key);
          const edited = edits[`${x.i}:${f.key}`] !== undefined;
          const right = numericKeys.includes(f.key);
          if (canEdit) {
            return (
              <Td key={f.key} className={cn("px-2 py-1.5", isBad && "bg-red-100/70")}>
                <input value={v} onChange={(e) => setCell(x.i, f.key, e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                  placeholder={isBad ? "to'ldiring" : a && ((ac?.sumKey === f.key && a.sumCalc) || (ac?.ndsKey === f.key && a.ndsCalc)) ? fmtNum(ac?.sumKey === f.key ? a.sum : a.nds) : ""}
                  className={cn("w-full min-w-24 rounded-md border bg-white px-2 py-1 text-sm text-slate-900 outline-none focus:border-slate-900",
                    isBad ? "border-red-300 placeholder:text-red-400" : edited ? "border-emerald-300" : "border-slate-200")} />
              </Td>
            );
          }
          if (isBad) return <Td key={f.key} right={right} className="bg-red-100/70 font-medium text-red-700">{v || "bo'sh"}</Td>;
          // Fayldan kelmagan summa/NDS — hisoblangani kursiv, bo'zroq
          if (a && v === "" && ((ac?.sumKey === f.key && a.sumCalc) || (ac?.ndsKey === f.key && a.ndsCalc))) {
            return <Td key={f.key} right className="italic text-slate-400"><span title="Faylda yo'q — miqdor × narxdan hisoblandi">{fmtNum(ac?.sumKey === f.key ? a.sum : a.nds)}</span></Td>;
          }
          // Fayldagi summa miqdor × narxga to'g'ri kelmasa — sariq belgi
          if (a?.mismatch && ac?.sumKey === f.key) {
            return <Td key={f.key} right className="bg-amber-100/70 font-medium text-amber-800"><span title={`Miqdor × narx = ${fmtNum(num(x.r[ac.qtyKey]) * num(x.r[ac.priceKey]))}`}>{v}</span></Td>;
          }
          // Tizimdagi qiymatga moslangan katak — tizimdagi nomi ko'rinadi, fayldagisi sarlavhada
          const target = f.valueMap ? shownValue(f.key, v) : "";
          // Tanlov qiymati kalit bo'lishi mumkin (BANK) — nomi ko'rinsin
          if (target) return <Td key={f.key} className="font-medium text-sky-700"><span title={`Faylda: «${v}»`}>{f.valueMap?.options.find((o) => o.value === target)?.label ?? target}</span></Td>;
          return <Td key={f.key} right={right} className={edited ? "font-medium text-emerald-700" : undefined}>{shown || <span className="text-slate-300">—</span>}</Td>;
        })}
      </Tr>
    );
  };

  const emptyRow = <Tr><Td colSpan={colCount} className="py-6 text-center text-slate-500">Muammoli qator yo&apos;q</Td></Tr>;

  const totalsRow = ac && totals.total > 0 && (
    <tfoot>
      <tr className="bg-slate-50">
        <Td colSpan={colCount} right className="text-slate-600">
          Jami {source.length} ta qator · {ac.vat ? "QQS'siz" : "summa"} {money(totals.sum)} · {ac.vat ? "QQS" : "NDS"} {money(totals.nds)} · <span className="font-semibold text-slate-900">{ac.vat ? "jami (QQS bilan)" : "jami"} {money(totals.total)}</span>
        </Td>
      </tr>
    </tfoot>
  );

  // ── Matritsa rejimi: qator/ustun tanlovi va mijoz ustunlari ──
  const mxWidth = sheet ? maxLen(sheet) : 0;
  /** Qator tanlash uchun ko'rinish: "2-qator: № · Махсулот номи · Улчов бирлиги". */
  const mxRowLabel = (i: number) => {
    const cells = (sheet?.[i] ?? []).map((c) => str(c)).filter((v) => v !== "").slice(0, 4);
    return `${i + 1}-qator${cells.length ? `: ${cells.join(" · ").slice(0, 56)}` : " (bo'sh)"}`;
  };
  const mxRowOpts = sheet ? sheet.slice(0, 20).map((_, i) => <option key={i} value={i}>{mxRowLabel(i)}</option>) : null;
  const mxColOpts = mx && sheet
    ? Array.from({ length: mxWidth }, (_, i) => <option key={i} value={i}>{str(sheet[mx.headerRow]?.[i]) || `Ustun ${i + 1}`}</option>)
    : null;
  const mxNoDate = mx ? mx.use.filter((i) => !mx.dates[i]).length : 0;
  const mxSkipped = mx ? mx.cols.filter((c) => c.skip) : [];

  /** Fayl turi: oddiy ro'yxat yoki kesishma jadval (matritsa). */
  const modeToggle = matrix && sheet && (
    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-medium">
      <button type="button" onClick={() => applyList(sheet)}
        className={cn("inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 transition", !mx ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50")}>
        <List size={13} /> Ro&apos;yxat
      </button>
      <button type="button" onClick={toMatrix}
        className={cn("inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 transition", mx ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50")}>
        <Grid3x3 size={13} /> Matritsa
      </button>
    </div>
  );

  const matrixPanel = matrix && sheet && mx && (
    <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-4">
      <div className="mb-3 text-sm">
        <span className="font-medium text-slate-800">Kesishma jadvalni yoyish</span>
        <InfoButton title="Kesishma jadvalni yoyish" className="ml-1">
          Ustunlar — mijoz/obyekt, qatorlar — mahsulot, katak — miqdor. Har to&apos;ldirilgan katak bitta zayavka qatoriga aylanadi.
        </InfoButton>
        <span className="ml-2 text-xs text-slate-600">
          Hozir <b>{mx.use.length}</b> ta ustundan <b>{rows.length}</b> ta qator.
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">
          <span className="mb-1 block text-xs text-slate-500">Mijozlar qatori</span>
          <Select value={String(mx.headerRow)} onChange={(e) => setPick({ headerRow: +e.target.value })}>{mxRowOpts}</Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-slate-500">Sanalar qatori</span>
          <Select value={String(mx.dateRow)} onChange={(e) => setPick({ dateRow: +e.target.value })}>
            <option value="-1">— yo&apos;q —</option>
            {mxRowOpts}
          </Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-slate-500">Mahsulot ustuni</span>
          <Select value={String(mx.nameCol)} onChange={(e) => setPick({ nameCol: +e.target.value })}>{mxColOpts}</Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-slate-500">Birlik ustuni</span>
          <Select value={String(mx.unitCol)} onChange={(e) => setPick({ unitCol: +e.target.value })}>
            <option value="-1">— yo&apos;q —</option>
            {mxColOpts}
          </Select>
        </label>
      </div>
      <div className="mt-3">
        <div className="mb-1.5 flex items-center gap-1 text-xs text-slate-600">
          Mijoz / obyekt ustunlari
          <InfoButton title="Mijoz / obyekt ustunlari">Belgilangani import qilinadi, yonidagi sana o&apos;sha ustundagi zayavkalarning yetkazish sanasi bo&apos;ladi.</InfoButton>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {mx.cols.map((c) => {
            const on = mx.use.includes(c.i);
            return (
              <label key={c.i} className={cn("flex flex-col gap-1 rounded-lg border px-2 py-1.5 text-xs", on ? "border-sky-300 bg-white" : "border-slate-200 bg-slate-50 text-slate-500")}>
                <span className="flex items-center gap-1.5">
                  <input type="checkbox" checked={on} onChange={() => toggleCol(c.i)} className="h-3.5 w-3.5 shrink-0 rounded border-slate-300" />
                  <span className="min-w-0 flex-1 truncate font-medium" title={c.skip ? `${c.label} — ${c.skip}` : c.label}>{c.label}</span>
                  <span className="shrink-0 text-slate-400">{c.n} ta</span>
                </span>
                <input type="date" value={mx.dates[c.i] ?? ""} onChange={(e) => setColDate(c.i, e.target.value)} disabled={!on} aria-label={`${c.label} — yetkazish sanasi`}
                  className="h-7 w-full rounded-md border border-slate-200 bg-white px-1.5 text-[11px] text-slate-900 outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
              </label>
            );
          })}
        </div>
        {mxNoDate > 0 && <p className="mt-1.5 text-[11px] text-amber-700">{mxNoDate} ta ustunga sana qo&apos;yilmagan — ularga quyidagi standart sana ishlatiladi.</p>}
        {mxSkipped.length > 0 && (
          <p className="mt-1 text-[11px] text-slate-500">
            Chetlangan ustunlar: {mxSkipped.slice(0, 8).map((c) => `${c.label} (${c.skip})`).join(", ")}{mxSkipped.length > 8 ? "…" : ""}. Kerak bo'lsa belgilab qo&apos;yish mumkin.
          </p>
        )}
      </div>
    </div>
  );

  /** Takroriy qatorlarni birlashtirish tugmasi (sahifada ham, oynada ham bitta holat). */
  const mergeToggle = merge && rows.length > 0 && (
    <label className={cn("inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition",
      mergeOn ? "border-sky-300 bg-sky-50 text-sky-800" : "border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50")}>
      <input type="checkbox" checked={mergeOn} className="h-3.5 w-3.5 rounded border-slate-300"
        onChange={(e) => { setSkipBad(false); setEditing(false); setMergeOn(e.target.checked); }} />
      Bir xil qatorlarni birlashtirish
      {mergeOn && mergedAway > 0 && <span className="font-normal">· {dataRows.length} → {view.length} ta qator</span>}
    </label>
  );

  /** Muammoli qatorlar filtri — sahifada ham, oynada ham bir xil holatni boshqaradi. */
  const badFilterBtn = badList.length > 0 && (
    <button type="button" onClick={() => setOnlyBad((v) => !v)}
      className={cn("inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium transition",
        onlyBad ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50")}>
      {onlyBad ? <><EyeOff size={13} /> Hammasini ko&apos;rsatish</> : <><Eye size={13} /> Bo&apos;sh kataklarni ko&apos;rish ({badList.length} ta qator)</>}
    </button>
  );

  /** "Qiymatlarni moslash": har maydon uchun fayldagi har xil qiymatlar va tizimdagi mosi. */
  const vmPanel = vmFields.some((f) => vmLists[f.key]?.length) && (
    <div className="space-y-3">
      {vmFields.map((f) => {
        const items = vmLists[f.key] ?? [];
        if (!items.length) return null;
        const spec = f.valueMap!;
        const matched = items.filter((x) => x.choice).length;
        return (
          <div key={f.key} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700"><ArrowRightLeft size={14} /> Qiymatlarni moslash: {f.label}</span>
              <span className="text-xs text-slate-500">
                {items.length} ta har xil qiymat · <span className="text-sky-700">{matched} tasi mavjudlarga moslandi</span> · <span className="text-amber-700">{items.length - matched} tasi yangi qo&apos;shiladi</span>
              </span>
            </div>
            <div className="max-h-80 overflow-auto">
              <Table>
                <thead><tr><Th>Fayldagi qiymat</Th><Th right>Qator</Th><Th>Tizimda</Th></tr></thead>
                <tbody>
                  {items.map((x) => (
                    <Tr key={x.key}>
                      <Td className="whitespace-nowrap">
                        {x.value}
                        {x.fromGroup && <span className="ml-1.5 rounded bg-slate-100 px-1 text-[10px] text-slate-500" title="Jadvaldagi guruh sarlavhasidan olindi">sarlavha</span>}
                      </Td>
                      <Td right className="text-slate-500">{x.count}</Td>
                      <Td className="min-w-64 py-1.5">
                        <Select
                          value={x.choice}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === CREATE_OPT) { setVmCreating((c) => ({ ...c, [`${f.key}:${x.key}`]: true })); return; }
                            setVm(f.key, x.key, v);
                          }}
                          aria-label={`«${x.value}» — tizimdagi qiymat`}
                          className={cn("h-8 text-xs", x.choice ? "border-sky-300" : "border-amber-300")}>
                          <option value="">{spec.newLabel ?? "Yangi qo'shiladi"}: «{x.value}»</option>
                          {vmGroups(spec.options).map(([g, opts]) => {
                            const list = opts.map((o) => <option key={o.value} value={o.value}>→ {o.label}{o.value === x.suggested ? " (mos keldi)" : ""}</option>);
                            return g ? <optgroup key={g} label={g}>{list}</optgroup> : list;
                          })}
                          {spec.create && <option value={CREATE_OPT}>{spec.create.label}</option>}
                        </Select>
                        {spec.create && vmCreating[`${f.key}:${x.key}`] && (
                          <div className="mt-1.5">
                            {spec.create.render({
                              value: x.value,
                              done: (created) => {
                                setVmCreating((c) => ({ ...c, [`${f.key}:${x.key}`]: false }));
                                if (created) setVm(f.key, x.key, created);
                              },
                            })}
                          </div>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
            {spec.note && <p className="mt-1.5 text-[11px] text-slate-500">{spec.note}</p>}
          </div>
        );
      })}
    </div>
  );

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-5">
      <FormError error={state?.error} />
      <FormSuccess text={state?.note} />
      <FormWarning text={state?.warn} />
      <input type="hidden" name="rows" value={JSON.stringify(skipBad ? validRows : allRows)} />
      {vmFields.length > 0 && <input type="hidden" name="valueMaps" value={JSON.stringify(valueMaps)} />}
      {children}

      <div className="rounded-lg border-2 border-dashed border-slate-300 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {!scanOnly && <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-700"><FileSpreadsheet size={14} /> Excel faylni tanlash</span>
              {/* Tanlov tozalanadi — tuzatilgan o'sha faylni qayta tanlasa ham o'qilsin (reset endi buni qilmaydi) */}
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
            </label>}
            {scan?.enabled && <DocScan endpoint={scan.endpoint} label={scan.label} onResult={onScan} />}
            {!scanOnly && <span className="text-sm text-slate-500">{fileName || ".xlsx, .xls yoki .csv"}</span>}
            {!scanOnly && <InfoButton title="Excel fayl">
              <p>Birinchi qator — ustun sarlavhalari. Ustunlar tartibi muhim emas: quyida har bir maydon qaysi ustundan olinishini tanlaysiz.</p>
              {scan?.enabled && <p>Nakladnoy qog&apos;ozda bo&apos;lsa — kamera bilan suratga oling, qatorlar o&apos;zi to&apos;ldiriladi.</p>}
            </InfoButton>}
            {sheetNames.length > 1 && (
              <label className="inline-flex items-center gap-2 text-sm text-slate-600">
                Varaq:
                <Select value={String(sheetIdx)} onChange={(e) => loadSheet(sheetNames, Number(e.target.value))} className="h-8 w-auto py-0 text-sm">
                  {sheetNames.map((n, i) => <option key={i} value={i}>{n}</option>)}
                </Select>
              </label>
            )}
          </div>
          {!scanOnly && <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1 text-xs text-slate-600 hover:underline"><Download size={13} /> Namuna faylni yuklab olish</button>}
        </div>
        {scan && !scan.enabled && <p className="mt-1 text-xs text-slate-400">Kamera bilan o&apos;qish uchun AI kaliti sozlanmagan (.env → ANTHROPIC_API_KEY yoki GROQ_API_KEY).</p>}
        {scanNote && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-sky-50 px-3 py-1.5 text-xs text-sky-800">
            <ScanLine size={13} /> Skanerdan: {scanNote}. Saqlashdan oldin qatorlarni tekshiring.
          </p>
        )}
        {shapeNote && headers.length > 0 && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-sky-50 px-3 py-1.5 text-xs text-sky-800">
            <Grid3x3 size={13} /> Fayldan {shapeNote}.
          </p>
        )}
        {parseErr && <p className="mt-2 text-sm text-red-600">{parseErr}</p>}
        {/* Fayl tanlanmagan bo'lsa ham ustun qo'shish mumkin — qo'shilgan ustunlar namuna faylga tushadi */}
        {allowExtra && headers.length === 0 && (
          <div className="mt-3 border-t border-slate-200 pt-3">
            {/* Namuna fayl va jadval shu ustunlar bo'yicha: keraksizini «×» bilan olib tashlaysiz */}
            <div className="mb-2">{fieldChips}</div>
            <div className="flex flex-wrap items-end gap-2">
              {extra.map((e) => <div key={e.key} className="w-44">{extraName(e)}</div>)}
              {addExtraBtn}
              <InfoButton title="Ustunlar" className="mb-2">
                <p>Faylingizda qo&apos;shimcha ustun bo&apos;lsa — shu yerga nomini yozib qo&apos;shasiz; namuna faylga ham tushadi, fayl tanlangach qaysi ustundan olinishini belgilaysiz.</p>
                <p>Keraksiz ustunni «×» bilan olib tashlasangiz — namuna faylda ham, jadvalda ham chiqmaydi.</p>
              </InfoButton>
            </div>
            {restoreRow}
          </div>
        )}
      </div>

      {headers.length > 0 && (
        <>
          {modeToggle && (
            <div className="flex flex-wrap items-center gap-3">
              {modeToggle}
              <InfoButton title="Ro'yxat yoki matritsa">
                {mx
                  ? "Faylda har mijoz alohida ustun bo'lsa — matritsa. Pastda qaysi qator/ustun nima ekanini to'g'rilaysiz."
                  : "Har qator bitta yozuv bo'lsa — ro'yxat. Ustunlar mijozlar bo'lsa \u00abMatritsa\u00bb ni tanlang."}
              </InfoButton>
            </div>
          )}
          {matrixPanel}
          <div className={cn(mx && "hidden")}>
            <div className="mb-2 text-sm font-medium text-slate-700">Ustunlarni moslash <span className="font-normal text-slate-500">· {allFields.length} ta ustun · {rows.length} ta qator topildi{blankCount > 0 && ` (${blankCount} tasi bo'sh — o'tkazib yuboriladi)`}</span></div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {shownFields.map((f) => (
                <div key={f.key} className="text-sm">
                  <div className="mb-1 flex items-center justify-between gap-1">
                    <span className="text-xs text-slate-500">{f.label}{f.required && " *"}</span>
                    {/* Kerak bo'lmagan tayyor ustunni butunlay olib tashlash (majburiysi qoladi) */}
                    {allowExtra && !f.required && (
                      <button type="button" onClick={() => removeField(f.key)} aria-label={`${f.label} ustunini olib tashlash`} title="Ustunni olib tashlash"
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-100 hover:text-red-600"><X size={12} /></button>
                    )}
                  </div>
                  <Select value={map[f.key] ?? ""} onChange={(e) => pickColumn(f.key, e.target.value)} className={cn(f.required && !map[f.key] && "border-red-300")}>
                    <option value="">— olinmaydi —</option>
                    {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                  {f.hint && <span className="mt-0.5 block text-[11px] text-slate-400">{f.hint}</span>}
                </div>
              ))}
              {/* «+» bilan qo'shilgan ustun: nomini o'zi yozadi, keyin fayldagi qaysi ustundan olinishini tanlaydi */}
              {extra.map((e) => (
                <div key={e.key} className="text-sm">
                  <div className="mb-1">{extraName(e)}</div>
                  <Select value={map[e.key] ?? ""} onChange={(ev) => {
                    pickColumn(e.key, ev.target.value);
                    // nomi hali yozilmagan bo'lsa — fayldagi sarlavha nom bo'lib qoladi
                    if (ev.target.value && !e.label.trim()) setExtra((l) => l.map((x) => (x.key === e.key ? { ...x, label: ev.target.value } : x)));
                  }}>
                    <option value="">— olinmaydi —</option>
                    {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                  <span className="mt-0.5 block text-[11px] text-slate-400">{e.label.trim() ? "Qo'shilgan ustun" : "Nomini yozing yoki ustunni tanlang"}</span>
                </div>
              ))}
              {allowExtra && <div className="flex items-end">{addExtraBtn}</div>}
            </div>
            {restoreRow}
          </div>

          {vmPanel}

          <div>
            <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
              <span className="inline-flex items-center gap-1 font-medium text-slate-700">Oldindan ko&apos;rish
                {ac?.fill && <InfoButton title="Oldindan ko'rish">Summa/NDS faylda bo&apos;lmasa miqdor × narxdan hisoblanadi (kursiv bilan).</InfoButton>}
              </span>
              {ready
                ? <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 size={13} /> Hammasi joyida — {allRows.length} ta qator import qilinadi</span>
                : <span className="inline-flex items-center gap-1 text-xs text-amber-700"><AlertTriangle size={13} /> {missingRequired.length ? `Majburiy maydon moslanmagan: ${missingRequired.map((f) => f.label).join(", ")}` : `${badList.length} ta qatorda ${emptyCells} ta katak bo'sh yoki noto'g'ri`}</span>}
              {mismatches > 0 && <span className="inline-flex items-center gap-1 text-xs text-amber-700"><AlertTriangle size={13} /> {mismatches} ta qatorda summa miqdor × narxga to&apos;g&apos;ri kelmadi</span>}
              {editCount > 0 && <span className="text-xs text-emerald-700">{editCount} ta katak qo&apos;lda tahrirlandi</span>}
            </div>
            {merge && (
              <div className="mb-2 flex flex-wrap items-center gap-3">
                {mergeToggle}
                <span className="text-xs text-slate-500">
                  {mergeOn
                    ? `Nomi va boshqa ustunlari bir xil qatorlar bitta bo'ldi — ${merge.sum.length > 1 ? "miqdor va summalar" : "miqdorlar"} qo'shildi. Bironta ustunda farq bo'lsa (masalan narxi), qator alohida qoladi.`
                    : "Har bir fayl qatori alohida yuboriladi."}
                </span>
              </div>
            )}
            <Table>
              <thead>{headRow}</thead>
              <tbody>
                {source.slice(0, PREVIEW).map((x) => renderRow(x, false))}
                {source.length === 0 && emptyRow}
              </tbody>
              {totalsRow}
            </Table>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => setModal(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-400 hover:bg-slate-50">
                <Maximize2 size={13} /> Batafsil ko&apos;rish va tahrirlash ({source.length} ta qator)
              </button>
              {badFilterBtn}
              {source.length > PREVIEW && <span className="text-xs text-slate-500">… va yana {source.length - PREVIEW} ta qator</span>}
            </div>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending || !ready}><Upload size={15} /> {pending ? "Import qilinmoqda…" : `${submitLabel}${allRows.length ? ` (${allRows.length})` : ""}`}</Button>
        {canSkip && (
          <>
            <Button type="button" variant="secondary" disabled={pending} onClick={submitValid}>
              <Upload size={15} /> {pending ? "Import qilinmoqda…" : `Bo'sh kataklarsiz qo'shish (${validRows.length} ta)`}
            </Button>
            <span className="text-xs text-slate-500">{badList.length} ta muammoli qator o&apos;tkazib yuboriladi</span>
          </>
        )}
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm sm:p-6"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setModal(false); }}>
          <div className="flex max-h-full w-full max-w-[96rem] flex-col overflow-hidden rounded-(--radius-card) border border-slate-200 bg-white shadow-2xl">
            <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
              <span className="font-semibold text-slate-900">{fileName || "Import"} <span className="font-normal text-slate-500">· {source.length} ta qator · {allFields.length} ta ustun</span></span>
              {merge && mergeOn
                ? <span className="text-xs text-slate-500">Tahrirlash uchun &ldquo;Bir xil qatorlarni birlashtirish&rdquo;ni o&apos;chiring</span>
                : (
                  <button type="button" onClick={() => setEditing((v) => !v)}
                    className={cn("inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium transition",
                      editing ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50")}>
                    {editing ? <><Check size={13} /> Tahrirni tugatish</> : <><PencilLine size={13} /> Tahrirlash</>}
                  </button>
                )}
              {mergeToggle}
              {badFilterBtn}
              {editCount > 0 && <span className="text-xs text-emerald-700">{editCount} ta katak tahrirlandi</span>}
              {badList.length > 0 && <span className="text-xs text-amber-700">{badList.length} ta qatorda {emptyCells} ta katak bo&apos;sh yoki noto&apos;g&apos;ri</span>}
              <button type="button" onClick={() => setModal(false)} aria-label="Yopish"
                className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-900"><X size={18} /></button>
            </header>

            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full text-sm">
                <thead>{headRow}</thead>
                <tbody>
                  {source.map((x) => renderRow(x, editing))}
                  {source.length === 0 && emptyRow}
                </tbody>
              </table>
            </div>

            <footer className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-4 py-3">
              {ac && totals.total > 0 && (
                <span className="text-xs text-slate-500">{source.length} ta qator · {ac.vat ? "QQS'siz" : "summa"} {money(totals.sum)} · {ac.vat ? "QQS" : "NDS"} {money(totals.nds)} · {ac.vat ? "jami (QQS bilan)" : "jami"} <span className="font-semibold text-slate-800">{money(totals.total)}</span></span>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {canSkip && <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={submitValid}><Upload size={14} /> Bo&apos;sh kataklarsiz qo&apos;shish ({validRows.length} ta)</Button>}
                <Button type="button" variant={ready ? "primary" : "ghost"} size="sm" onClick={() => setModal(false)}>{ready ? "Tayyor" : "Yopish"}</Button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </form>
  );
}
