import type { PayType } from "@/generated/prisma";
import { db } from "@/lib/db";
import { monthTitle } from "@/lib/davomat";
import { date, fmtNum, money } from "@/lib/format";
import { addrOf, type Cell, type SheetData, type SheetStyle } from "@/lib/sheet-calc";
import { calcBrigadeSheet, equalDays } from "./brigade-calc";
import { tabelBase, tabelExtras } from "./tabel-earnings";
import { dayFactor } from "./tabel-value";
import { driverPayMonth, payEarned } from "@/lib/driver-pay";
import { brigadeSheet } from "./brigade-sheet";
import { DEDUCTION_CATS } from "./deduction-cats";
import { deductionsMonth, listWithholdings } from "./deductions";
import { listDebts } from "./employee-debt";
import { calculate, payrollSettings } from "./payroll";
import { groupOf, groupOrder, tabelMonth, type TabelEmp } from "./tabel";
import { parseTabelValue } from "./tabel-value";
import { SHEET_COLS, sheetGroups, type SheetSrcLine } from "./vedomost-sheet";

/**
 * «Oylik varaqlari» Excel fayli yuklanmagan oy uchun ham: ERP'ning o'z ma'lumotidan Excel kitobi ko'rinishi (faqat
 * ko'rish va .xlsx yuklab olish). Varaqlar — Excel'dagi oylik fayl tartibida:
 *   · har komanda / biriktirilmaganlar — tabel (kun × soat, jami, hisob);
 *   · har brigada — brigada varag'i (a'zolar soati, mahsulot soni × narx, kunlik fond, ulush, brak);
 *   · Ushlanmalar (C2026 G–K), C2026 (oy yakuni vedomosti — hisoblanmagan bo'lsa taxminiy), Avans («Аванс наличка»,
 *     vedomost №1), Zarplata 2 («Зарплата 2», vedomost №2 — qoldiq naqd/plastik, imzo), Qarzlar (Карз), Ijro (Миб).
 *     Avans va Zarplata 2 — Excel'dagidek komanda / brigada bo'limlari bilan, imzo ustuni va imzolar.
 * Raqamlar sahifalardagi bilan bir xil manbadan (`tabelMonth`, `brigadeSheet`, `deductionsMonth`, vedomost qatorlari);
 * soat jamilari — Excel formulasi (SUM), pul — ERP hisobi.
 */

/** «Stavka» va «Hisob» kataklaridagi qalam (tahrir oynasi) — manzil (A1) → xodim. Ko'rsatish ruxsatini sahifa hal qiladi (payroll.rate). */
export type RateCell = {
  employeeId: string; fullName: string; payType: PayType; rate: number;
  /** «Hisob» katagidagi qalam: avtomatik hisob (tuzatishsiz) va joriy qo'lda tuzatish (±) */
  hisob?: { month: string; calc: number; fix: number };
};
/** Guruh filtri («Barcha xodimlar»): har komanda / brigada bo'limi qatorlari (bo'sh qator + sarlavha + xodimlar) va Jami qatori. */
export type SheetFilter = { groups: { label: string; r1: number; r2: number }[]; total: number };
export type ErpSheet = { id: string; name: string; hidden: boolean; data: SheetData; rates?: Record<string, RateCell>; filter?: SheetFilter };

const S = {
  title: { b: 1, fs: 1.25 } as SheetStyle,
  note: { i: 1, fc: "64748B" } as SheetStyle,
  head: { b: 1, bg: "E2E8F0", ha: "center", va: "center", w: 1, bd: 15 } as SheetStyle,
  headWe: { b: 1, bg: "DBEAFE", ha: "center", va: "center", bd: 15 } as SheetStyle,
  txt: { bd: 15 } as SheetStyle,
  txtB: { bd: 15, b: 1 } as SheetStyle,
  numB: { bd: 15, b: 1, z: "#,##0;-#,##0;" } as SheetStyle,
  num: { bd: 15, z: "#,##0;-#,##0;" } as SheetStyle,
  dec: { bd: 15, z: "0.##;-0.##;", ha: "center" } as SheetStyle,
  hrs: { bd: 15, ha: "center" } as SheetStyle,
  auto: { bd: 15, ha: "center", i: 1, fc: "94A3B8" } as SheetStyle,
  live: { bd: 15, ha: "center", i: 1, fc: "059669", b: 1 } as SheetStyle,
  autoNum: { bd: 15, z: "#,##0;-#,##0;", i: 1, fc: "0369A1" } as SheetStyle,
  autoNumB: { bd: 15, z: "#,##0;-#,##0;", i: 1, b: 1, fc: "0369A1" } as SheetStyle,
  /** 0 ham ko'rinadi (Avans: berilmagan — 0) */
  num0: { bd: 15, z: "#,##0;-#,##0" } as SheetStyle,
  code: { bd: 15, ha: "center", b: 1, fc: "DC2626" } as SheetStyle,
  /** Grafik bo'yicha dam olish kuni (6/1, 5/2, 4/3) — bo'sh katakda «D» */
  off: { bd: 15, ha: "center", b: 1, bg: "EFF6FF", fc: "60A5FA" } as SheetStyle,
  /** Bayram (dam) — bo'sh katakda «B»; sarlavhada ham */
  hol: { bd: 15, ha: "center", b: 1, bg: "FFF1F2", fc: "FB7185" } as SheetStyle,
  headHol: { b: 1, bg: "FFE4E6", fc: "BE123C", ha: "center", va: "center", bd: 15 } as SheetStyle,
  tot: { bd: 15, b: 1, bg: "F1F5F9", z: "#,##0;-#,##0;" } as SheetStyle,
  totDec: { bd: 15, b: 1, bg: "F1F5F9", z: "0.##;-0.##;", ha: "center" } as SheetStyle,
  group: { b: 1, bg: "FEF3C7", bd: 15 } as SheetStyle,
  groupNum: { b: 1, bg: "FEF3C7", bd: 15, z: "#,##0;-#,##0;" } as SheetStyle,
  groupDec: { b: 1, bg: "FEF3C7", bd: 15, z: "0.##;-0.##;", ha: "center" } as SheetStyle,
};

/** Kichik varaq yasovchi: uslublar indekslanadi, kataklar A1 manzil bilan. */
class Sheet {
  private st: SheetStyle[] = [{}];
  private idx = new Map<string, number>();
  cells: Record<string, Cell> = {};
  cw: Record<number, number> = {};
  mg: [number, number, number, number][] = [];
  rates: Record<string, RateCell> = {};
  filter?: SheetFilter;
  nr = 0; nc = 0;
  frz?: [number, number];
  /** Sarlavha / izoh qatorlari — butun eniga birlashtiriladi (matn qisqa ustunda kesilmasin) */
  private wideRows: number[] = [];
  private style(s: SheetStyle) {
    const k = JSON.stringify(s);
    let i = this.idx.get(k);
    if (i == null) { i = this.st.length; this.st.push(s); this.idx.set(k, i); }
    return i;
  }
  set(r: number, c: number, v: number | string | null | undefined, s?: SheetStyle, f?: string) {
    const has = v !== null && v !== undefined && v !== "";
    if (!has && !f && !s) return;
    this.cells[addrOf(r, c)] = { ...(has ? { v: v! } : {}), ...(f ? { f } : {}), ...(s ? { s: this.style(s) } : {}) };
    this.nr = Math.max(this.nr, r + 1); this.nc = Math.max(this.nc, c + 1);
  }
  merge(r1: number, c1: number, r2: number, c2: number) { this.mg.push([r1, c1, r2, c2]); }
  /** Butun eniga yoziladigan matn qatori (sarlavha, izoh). */
  line(r: number, text: string, s: SheetStyle) { this.set(r, 0, text, s); this.wideRows.push(r); }
  width(c: number, px: number) { this.cw[c] = px; }
  data(): SheetData {
    const nc = Math.max(1, this.nc);
    const mg = [...this.mg, ...(nc > 1 ? this.wideRows.map((r): [number, number, number, number] => [r, 0, r, Math.min(nc - 1, 20)]) : [])];
    return { nr: Math.max(1, this.nr), nc, cw: this.cw, rh: {}, dcw: 64, drh: 20, mg, st: this.st, cells: this.cells, ...(this.frz ? { frz: this.frz } : {}) };
  }
}

const r0 = (n: number) => Math.round(n);
const sumF = (r1: number, c1: number, r2: number, c2: number) => `SUM(${addrOf(r1, c1)}:${addrOf(r2, c2)})`;
/** Excel varaq nomi: ko'pi 31 belgi, `[]:*?/\` siz, takrorlanmasin. */
function sheetName(name: string, used: Set<string>) {
  const base = name.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 28) || "Varaq";
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 26)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}

type PayRow = { name: string; pos: string; emp?: TabelEmp; a: number; b: number };
type PayGroup = { label: string; rows: PayRow[] };

/** Qatorlarni komanda / brigada bo'limlariga (tabel va C2026 dagi `groupOf` tartibida), bo'lim ichida — ism bo'yicha. */
function groupRows(rows: PayRow[]): PayGroup[] {
  const m = new Map<string, PayGroup & { order: number }>();
  for (const x of rows) {
    const g = x.emp ? groupOf(x.emp) : { key: "-", label: "Biriktirilmagan" };
    const cur = m.get(g.key) ?? { label: g.label, rows: [], order: groupOrder(g.key) };
    cur.rows.push(x);
    m.set(g.key, cur);
  }
  return [...m.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label)).map((g) => ({ label: g.label, rows: g.rows.sort((p, q) => p.name.localeCompare(q.name)) }));
}

/** Qatorlar komanda / brigada bo'limlariga: Tabel tartibi (komandalar → brigadalar → biriktirilmagan), bo'lim ichida ism bo'yicha. */
function byGroup<T>(rows: T[], groupOfRow: (r: T) => { key: string; label: string }, nameOf: (r: T) => string) {
  const m = new Map<string, { key: string; label: string; rows: T[] }>();
  for (const r of rows) { const g = groupOfRow(r); const cur = m.get(g.key) ?? { key: g.key, label: g.label, rows: [] }; cur.rows.push(r); m.set(g.key, cur); }
  return [...m.values()]
    .sort((a, b) => groupOrder(a.key) - groupOrder(b.key) || a.label.localeCompare(b.label))
    .map((g) => ({ ...g, rows: g.rows.sort((p, q) => nameOf(p).localeCompare(nameOf(q))) }));
}

/** Xodimlarning guruhi (komanda / brigada) — daftar varaqlari (Qarzlar, Ijro) uchun. */
async function groupsOf(employeeIds: string[]) {
  const emps = await db.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, brigadeId: true, teamId: true, brigade: { select: { name: true } }, team: { select: { name: true } } } });
  const m = new Map(emps.map((e) => [e.id, groupOf(e)]));
  return (id: string) => m.get(id) ?? { key: "none", label: "Biriktirilmagan" };
}

/**
 * To'lov vedomosti (Excel «Аванс наличка» / «Зарплата 2» kabi): bo'lim sarlavhasi, № · F.I.O. · Lavozim · ikki summa · Imzo,
 * bo'lim jami, umumiy jami (SUM) va imzolar.
 */
function payList(caption: string, cols: [string, string], groups: PayGroup[]): Sheet {
  const sh = new Sheet();
  sh.line(0, caption, S.title);
  const H = 2;
  ["№", "F.I.O.", "Lavozim", cols[0], cols[1], "Imzo"].forEach((t, i) => sh.set(H, i, t, S.head));
  let r = H + 1, n = 0;
  const totals: number[] = [];
  for (const g of groups) {
    const gr = r++;
    sh.set(gr, 0, null, S.group); sh.set(gr, 1, g.label, S.group); sh.set(gr, 2, `${g.rows.length} kishi`, S.group);
    for (const x of g.rows) {
      sh.set(r, 0, ++n, S.hrs); sh.set(r, 1, x.name, S.txt); sh.set(r, 2, x.pos, S.txt);
      sh.set(r, 3, x.a || null, S.num); sh.set(r, 4, x.b || null, S.num); sh.set(r, 5, null, S.txt);
      r++;
    }
    for (const c of [3, 4]) sh.set(gr, c, null, S.groupNum, sumF(gr + 1, c, Math.max(gr + 1, r - 1), c));
    sh.set(gr, 5, null, S.group);
    totals.push(gr);
  }
  sh.set(r, 1, `Jami (${n})`, S.tot);
  for (const c of [3, 4]) sh.set(r, c, null, S.tot, totals.length ? totals.map((gr) => addrOf(gr, c)).join("+") : "0");
  sh.set(r, 5, null, S.tot);
  r += 2;
  for (const t of ["Direktor  ___________", "Bosh buxgalter  ___________", "Hisobchi  ___________", "Kassir  ___________"]) sh.set(r++, 1, t);
  sh.width(0, 32); sh.width(1, 220); sh.width(2, 140); sh.width(3, 110); sh.width(4, 110); sh.width(5, 140);
  sh.frz = [H + 1, 2];
  return sh;
}

/**
 * Shu oy xodimga berilgan avans — oy yakuni hisobidagi (`calculate` FINAL) manbalar bilan bir xil: avans / alohida to'lov
 * vedomostlarida to'langani (tasdiqlangan, to'langan) va Avans varaqasida «Berildi» belgilangani.
 */
async function givenAdvances(month: string): Promise<Map<string, number>> {
  const [runs, sheets] = await Promise.all([
    db.payrollLine.findMany({ where: { paid: { gt: 0 }, run: { month, kind: { in: ["ADVANCE", "EXTRA"] }, status: { in: ["APPROVED", "PAID"] } } }, select: { employeeId: true, paid: true } }),
    db.advanceLine.findMany({ where: { givenAt: { not: null }, amount: { gt: 0 }, sheet: { month, status: { not: "CANCELLED" } } }, select: { employeeId: true, amount: true } }),
  ]);
  const m = new Map<string, number>();
  for (const l of runs) m.set(l.employeeId, (m.get(l.employeeId) ?? 0) + Number(l.paid));
  for (const l of sheets) m.set(l.employeeId, (m.get(l.employeeId) ?? 0) + Number(l.amount));
  return m;
}

export async function erpWorkbook(month: string): Promise<ErpSheet[]> {
  const title = monthTitle(month);
  const out: ErpSheet[] = [];
  const used = new Set<string>();
  const push = (name: string, sh: Sheet) => {
    const n = sheetName(name, used);
    out.push({ id: `erp:${month}:${out.length}`, name: n, hidden: false, data: sh.data(), ...(Object.keys(sh.rates).length ? { rates: sh.rates } : {}), ...(sh.filter ? { filter: sh.filter } : {}) });
  };

  const [tabel, ded, st, given, extras] = await Promise.all([tabelMonth(month, "all"), deductionsMonth(month), payrollSettings(), givenAdvances(month), tabelExtras(month)]);
  const nDays = tabel.days.length;
  // Har xodimning shu oy ushlanmasi (Ushlanmalar jadvali: yozilgani, bo'sh bo'lsa — avtomatik) — tabel va brigada
  // varaqlarida «Ushlanmalar» ustuni shundan
  const held = new Map(ded.rows.map((r) => [r.id, DEDUCTION_CATS.reduce((sm, c) => sm + (r.values[c.key] ?? r.auto[c.key] ?? 0), 0)]));
  // Soliq (JShDS) — Ish haqi sozlamalaridagi foiz (odatda 12%), oy yakuni vedomostidagi kabi hisoblangan summadan
  const pct = Number(st.incomeTaxPct);
  const taxCol = `Soliq ${String(pct).replace(".", ",")}%`;
  const taxOf = (x: number) => r0((x * pct) / 100);
  const taxF = (r: number, c: number) => `ROUND(${addrOf(r, c)}*${pct}/100,0)`;
  // Jami — xodim qo'liga tegadigan: hisob − brak − soliq − ushlanmalar − berilgan avans
  const jamiF = (r: number, cHisob: number, cBrak: number, cTax: number, cUsh: number, cAdv: number) => `${addrOf(r, cHisob)}-${addrOf(r, cBrak)}-${addrOf(r, cTax)}-${addrOf(r, cUsh)}-${addrOf(r, cAdv)}`;
  const advOf = (id: string) => r0(given.get(id) ?? 0);

  // ── Brigada varaqlari ma'lumoti (parallel yuklanadi) — avval: sdelkachining soliq va jamisi «Barcha xodimlar» da ham ──
  const bGroups = tabel.groups.filter((x) => x.key.startsWith("b:"));
  const bPrep = (await Promise.all(bGroups.map((g) => brigadeSheet(month, g.key.slice(2))))).map((b0) => {
    if (!b0) return null;
    // Varaqda faqat shu oyda soni bor (ishlab chiqarilgan) mahsulot qatorlari
    const has = (m?: Record<number, number>) => !!m && Object.values(m).some((q) => q > 0);
    const b = { ...b0, lines: b0.lines.filter((l) => has(b0.qty[l.name]) || has(b0.autoQty[l.name])) };
    // Son: qo'lda yozilgani (0 ham), bo'sh bo'lsa — ishlab chiqarishda brigada bajargani (kul rang)
    const qtyOf = (line: string, d: number): { q: number; auto: boolean } | null => {
      const m = b.qty[line]?.[d];
      if (m !== undefined) return { q: m, auto: false };
      const a = b.autoQty[line]?.[d];
      return a !== undefined ? { q: a, auto: true } : null;
    };
    // Qo'lda yozilgan soat (0 — ishlamadi) — o'sha, bo'sh — davomatdan (sahifadagi va vedomostdagi qoida)
    const hourOf = (id: string, d: number): { h: number; kind: "m" | "a" | "l" } | null => {
      const m = b.hours[id]?.[d];
      if (m !== undefined) return m > 0 ? { h: m, kind: "m" } : null;
      const a = b.auto[id]?.[d];
      return a ? { h: a.h, kind: a.live ? "l" : "a" } : null;
    };
    // Teng bo'lish (BRU, PB): varaqdagi va vedomostdagi qoida (`equalDays`)
    const equal = b.brigade.equalSplit ? equalDays(b.members, nDays, (id, d) => b.hours[id]?.[d]) : undefined;
    const calc = calcBrigadeSheet({
      days: nDays, brak: b.brakManual ?? b.brakAuto, equal,
      bru: b.bru ? { piece: b.members.filter((m) => m.payType === "PIECE").map((m) => m.id), hasPiece: b.bru.hasPiece, wages: b.bru.wages.reduce((s, w) => s + w.amount, 0) } : undefined,
      // Bugun hali ishda («davom etmoqda») — vedomost kabi pulga kirmaydi, katakda ko'rinadi
      hours: Object.fromEntries(b.members.map((m) => [m.id, Array.from({ length: nDays }, (_, i) => { const x = hourOf(m.id, i + 1); return x && x.kind !== "l" ? x.h : null; })])),
      lines: b.lines.map((l) => ({ ...l, qty: Array.from({ length: nDays }, (_, i) => qtyOf(l.name, i + 1)?.q ?? null) })),
    });
    return { b, qtyOf, hourOf, calc };
  });
  // Har xodimning oylik hisobi — Tabel sahifasidagi «Hisob» bilan bir manba: tabel (oklad/kunbay/soatbay) + brigada varag'i
  // ulushi + haydovchi haqi (Hisob varag'i, `tabelExtras`). Soliq — Hisobdan, haydovchi haqisiz (u logistikadan to'lanadi,
  // vedomostga kirmaydi); Jami = Hisob − Brak − Soliq − Ushlanmalar − Avans.
  type Person = { days: number; hours: number; base: number | null; hisob: number; fix: number; brak: number; trip: number; tax: number; ush: number; adv: number; jami: number };
  const personOut = new Map<string, Person>();
  for (const r of tabel.rows) {
    let days = 0, hours = 0;
    for (let d = Math.max(1, r.from); d <= Math.min(nDays, r.to); d++) {
      const c = r.cells[d];
      const p = c ? parseTabelValue(c.v) : null;
      if (!c || !p || "error" in p || p.kind !== "hours") continue;
      const h = p.hours ?? tabel.hoursPerDay;
      // Bayram yoki dam olish kuni ishlagan — 2 kunlik (`dayFactor`), Tabel sahifasi kabi
      const f = dayFactor(tabel.days[d - 1]!.iso, { holiday: !!tabel.days[d - 1]!.holiday, off: r.off.includes(d) });
      hours += h * f; days += ((c.auto && h > 0) || p.hours == null ? 1 : h / tabel.hoursPerDay) * f;
    }
    const base = tabelBase(r, days, hours);
    const x = extras[r.id];
    const trip = x?.trip ?? 0;
    const hisob = r0(base ?? 0) + (x?.sheet ?? 0) + trip + (x?.fix ?? 0);
    const brak = x?.brak ?? 0;
    const tax = taxOf(hisob - trip), ush = r0(held.get(r.id) ?? 0), adv = advOf(r.id);
    personOut.set(r.id, { days, hours, base, hisob, fix: x?.fix ?? 0, brak, trip, tax, ush, adv, jami: hisob - brak - tax - ush - adv });
  }

  // ── Tabel: komandalar va biriktirilmaganlar; brigadadagi oklad/kunbay/soatbay xodimlar — «<brigada> — tabel» ──
  // `grouped` — «Barcha xodimlar»: har komanda / brigada oldidan bo'sh qator va sarlavha qatori (C2026 kabi), Guruh ustunisiz;
  // sarlavhada guruh jamilari, varaq ustida guruh filtri (`Sheet.filter`)
  const groupLabel = new Map(tabel.groups.map((g) => [g.key, g.label]));
  // `key` — komanda varag'i: asosiy guruhi boshqa a'zo (brigadada ham / qo'shimcha) ham ko'rinadi, puli asosiy guruhda —
  // bu yerda pul ustunlarida «asosiy: …» (SUM matnni o'tkazib yuboradi — ikki marta qo'shilmaydi)
  const tabelSheet = (label: string, rows: typeof tabel.rows, grouped = false, key?: string) => {
    const sh = new Sheet();
    sh.line(0, `${label} — ${title} tabeli`, S.title);
    sh.line(1, `Soat yoki H — kelmadi, K — kasal, T — ta'til, D — dam olish (och-ko'k D — xodim grafigi 6/1, 5/2, 4/3 bo'yicha), B — bayram (dam). Dam olish yoki bayram kuni ishlasa 2 kunlik hisoblanadi (Kun ustunida ham). Kul rang — davomatdan, yashil — bugun ishda (davom etmoqda). Hisob = tabel (oklad / kunbay / soatbay) + brigada varag'i ulushi + haydovchi haqi (Hisob varag'i, ko'k) — Tabel sahifasidagi «Hisob» bilan bir xil. Brak — brigada varag'idagi ulushi; ${taxCol} — Hisobdan (haydovchi haqisiz: u logistika hisobidan to'lanadi); Ushlanmalar — Ushlanmalar jadvalidan; Avans — shu oy berilgan; Jami = Hisob − Brak − Soliq − Ushlanmalar − Avans.`, S.note);
    const H = 3, c0 = 3, cS = c0 + nDays;
    // Ustunlar: cS Soat · +1 Kun · +2 Norma · +3 Stavka · +4 Hisob · +5 Brak · +6 Soliq · +7 Ushlanmalar · +8 Avans · +9 Jami
    const cH = cS + 4, cB = cS + 5, cT = cS + 6, cU = cS + 7, cA = cS + 8, cJ = cS + 9;
    const sumCols = [cS, cS + 1, cH, cB, cT, cU, cA, cJ];
    ["№", "F.I.O.", "Lavozim"].forEach((t, i) => sh.set(H, i, t, S.head));
    tabel.days.forEach((d, i) => sh.set(H, c0 + i, d.day, d.holiday ? S.headHol : d.weekend ? S.headWe : S.head));
    ["Soat", "Kun", "Norma", "Stavka", "Hisob", "Brak", taxCol, "Ushlanmalar", "Avans", "Jami"].forEach((t, i) => sh.set(H, cS + i, t, S.head));
    const rowAt = (rr: number, r: (typeof rows)[number], no: number) => {
      sh.set(rr, 0, no, S.hrs); sh.set(rr, 1, r.fullName, S.txt); sh.set(rr, 2, r.position, S.txt);
      let days = 0, hours = 0;
      for (let d = 1; d <= nDays; d++) {
        const c = r.cells[d];
        const p = c ? parseTabelValue(c.v) : null;
        if (!c || !p || "error" in p || p.kind === "clear") {
          const off = r.off.includes(d) && d >= r.from && d <= r.to;
          const hol = off && !!tabel.days[d - 1]?.holiday;
          sh.set(rr, c0 + d - 1, hol ? "B" : off ? "D" : null, hol ? S.hol : off ? S.off : S.hrs);
          continue;
        }
        if (p.kind === "status") { sh.set(rr, c0 + d - 1, c.v, S.code); continue; }
        const h = p.hours ?? tabel.hoursPerDay;
        const inJob = d >= r.from && d <= r.to;
        // Kun — bayram va dam olish kunida ishlagan kun 2 kunlik (pul shundan); Soat — kataklar yig'indisi (formula)
        if (inJob) { hours += h; days += ((c.auto && h > 0) || p.hours == null ? 1 : h / tabel.hoursPerDay) * dayFactor(tabel.days[d - 1]!.iso, { holiday: !!tabel.days[d - 1]!.holiday, off: r.off.includes(d) }); }
        sh.set(rr, c0 + d - 1, h, !inJob ? S.note : c.live ? S.live : c.auto ? S.auto : S.hrs);
      }
      const whole = r.from === 1 && r.to === nDays;
      sh.set(rr, cS, hours, S.totDec, whole ? sumF(rr, c0, rr, c0 + nDays - 1) : sumF(rr, c0 + r.from - 1, rr, c0 + r.to - 1));
      sh.set(rr, cS + 1, Math.round(days * 100) / 100, S.dec);
      sh.set(rr, cS + 2, r.payType === "SALARY" ? r.normDays : null, S.hrs);
      sh.set(rr, cS + 3, r.rate || null, S.num);
      // Stavka qalami (oklad / kunbay / soatbay); sdelkachining puli brigada varag'idan — stavka ishlatilmaydi
      if (r.payType !== "PIECE") sh.rates[addrOf(rr, cS + 3)] = { employeeId: r.id, fullName: r.fullName, payType: r.payType, rate: r.rate };
      if (key && r.group !== key) {
        sh.set(rr, cH, `asosiy: ${groupLabel.get(r.group) ?? "—"}`, S.note);
        return;
      }
      // Hisob, brak, soliq, jami — `personOut` (Tabel sahifasi bilan bir manba)
      const po = personOut.get(r.id)!;
      const piece = po.base == null && !po.hisob;
      sh.set(rr, cH, piece ? "sdelka" : po.hisob, po.trip || po.fix ? S.autoNum : S.num);
      // Hisob qalami: qo'lda tuzatish (±) — avtomatik hisob ustiga (payroll.rate)
      sh.rates[addrOf(rr, cH)] = { employeeId: r.id, fullName: r.fullName, payType: r.payType, rate: r.rate, hisob: { month, calc: po.hisob - po.fix, fix: po.fix } };
      sh.set(rr, cB, po.brak || null, S.num);
      // Soliq formulasi faqat haydovchi haqisiz qatorda (aks holda Hisobning bir qismidan — qiymat)
      sh.set(rr, cT, po.tax || null, S.num, po.trip || piece ? undefined : taxF(rr, cH));
      sh.set(rr, cU, po.ush || null, S.num);
      sh.set(rr, cA, po.adv, S.num0);
      sh.set(rr, cJ, po.jami, S.numB, piece ? undefined : jamiF(rr, cH, cB, cT, cU, cA));
    };
    let tr: number;
    if (grouped) {
      // Bo'limlar: bo'sh qator → sarlavha (guruh nomi, kishi soni, jamilar) → xodimlar
      const parts: { label: string; rows: typeof rows }[] = [];
      for (const r of rows) {
        const lb = groupLabel.get(r.group) ?? "Biriktirilmagan";
        const last = parts[parts.length - 1];
        if (last && last.label === lb) last.rows.push(r); else parts.push({ label: lb, rows: [r] });
      }
      const heads: number[] = [];
      const fGroups: SheetFilter["groups"] = [];
      let rr = H + 1, no = 0;
      for (const g of parts) {
        const r1 = rr;
        rr++; // bo'sh qator
        const hr = rr++;
        heads.push(hr);
        sh.set(hr, 0, null, S.group); sh.set(hr, 1, g.label, S.group); sh.set(hr, 2, `${g.rows.length} kishi`, S.group);
        for (let d = 0; d < nDays; d++) sh.set(hr, c0 + d, null, S.group);
        for (const c of [cS + 2, cS + 3]) sh.set(hr, c, null, S.group);
        for (const r of g.rows) rowAt(rr++, r, ++no);
        for (const c of sumCols) sh.set(hr, c, null, c === cS || c === cS + 1 ? S.groupDec : S.groupNum, sumF(hr + 1, c, rr - 1, c));
        fGroups.push({ label: g.label, r1, r2: rr - 1 });
      }
      tr = rr;
      sh.set(tr, 1, `Jami (${no})`, S.tot);
      for (let d = 0; d < nDays; d++) sh.set(tr, c0 + d, null, S.totDec, sumF(H + 1, c0 + d, tr - 1, c0 + d));
      // Jami — guruh sarlavhalaridagi jamilar yig'indisi (xodim qatorlari ikki marta qo'shilmasin)
      for (const c of sumCols) sh.set(tr, c, null, c === cS || c === cS + 1 ? S.totDec : S.tot, heads.map((h) => addrOf(h, c)).join("+") || "0");
      if (fGroups.length > 1) sh.filter = { groups: fGroups, total: tr };
    } else {
      rows.forEach((r, i) => rowAt(H + 1 + i, r, i + 1));
      tr = H + 1 + rows.length;
      sh.set(tr, 1, `Jami (${rows.length})`, S.tot);
      for (let d = 0; d < nDays; d++) sh.set(tr, c0 + d, null, S.totDec, sumF(H + 1, c0 + d, tr - 1, c0 + d));
      sh.set(tr, cS, null, S.totDec, sumF(H + 1, cS, tr - 1, cS));
      sh.set(tr, cS + 1, null, S.totDec, sumF(H + 1, cS + 1, tr - 1, cS + 1));
      for (const c of [cH, cB, cT, cU, cA, cJ]) sh.set(tr, c, null, S.tot, sumF(H + 1, c, tr - 1, c));
    }
    sh.width(0, 32); sh.width(1, 220); sh.width(2, 140);
    for (let d = 0; d < nDays; d++) sh.width(c0 + d, 34);
    sh.width(cS + 3, 100);
    for (const c of [cH, cB, cT, cU, cA, cJ]) sh.width(c, 100);
    sh.frz = [H + 1, c0];
    return sh;
  };
  // Birinchi varaq — hamma xodim bitta jadvalda (Tabel → «Barchasi» kabi): komandalar → brigadalar → biriktirilmagan, ichida ism bo'yicha.
  // Sdelkachining puli brigada varag'ida — bu yerda «Hisob» ustunida «sdelka»
  const order = new Map(tabel.groups.map((g, i) => [g.key, i]));
  const allRows = [...tabel.rows].sort((a, b) => (order.get(a.group) ?? 999) - (order.get(b.group) ?? 999) || a.fullName.localeCompare(b.fullName));
  if (allRows.length) push("Barcha xodimlar", tabelSheet("Barcha xodimlar", allRows, true));
  for (const g of tabel.groups) {
    if (g.key === "all" || g.key.startsWith("b:")) continue;
    const rows = tabel.rows.filter((r) => r.group === g.key || r.alsoIn?.includes(g.key));
    if (rows.length) push(g.label, tabelSheet(g.label, rows, false, g.key));
  }

  // ── Brigada varaqlari ──
  for (const [gi, g] of bGroups.entries()) {
    const p = bPrep[gi];
    // Brigada tabeli — Tabel'dagi guruh tarkibi to'liq (sdelkachi ham: «Hisob» da «sdelka», soliq va jami brigada
    // varag'idan — «Barcha xodimlar» dagidek). Faqat sdelkachilardan iborat brigadaga alohida tabel kerak emas.
    const rowsOf = tabel.rows.filter((r) => r.group === g.key);
    if (rowsOf.some((r) => r.payType !== "PIECE")) push(`${g.label} — tabel`, tabelSheet(g.label, rowsOf));
    if (!p) continue;
    const { b, qtyOf, hourOf, calc } = p;
    const hasAny = b.members.some((m) => b.hours[m.id] || b.auto[m.id]) || Object.keys(b.qty).length > 0 || Object.keys(b.autoQty).length > 0;
    if (!hasAny && !b.members.length) continue;
    const sh = new Sheet();
    sh.line(0, `${b.brigade.name} — ${title} (brigada varag'i)`, S.title);
    sh.line(1, `Kunlik fond = Σ soni × narx, ${calc.total.wages != null ? "faqat sdelkachiga; undan jamoadagi oylikchilar oyligi ayiriladi (pastda), brak ham faqat sdelkachidan" : b.brigade.equalSplit ? "shu kuni ishda bo'lgan a'zolarga teng bo'linadi (soatga qaramay); brak ham teng" : "shu kungi soatga bo'linadi; brak soatga qarab"}; oy jami 10 000 ga yaxlitlanadi. Kul rang soat — davomatdan. Kul rang son — ${b.brigade.isBru ? "BRU da yo'q (son qo'lda; sotilgan beton — Tahlil → Ombor → Tayyor mahsulot → Betonlar)" : "ishlab chiqarishda brigada «bajarildi» qayd qilgani"}. ${taxCol} — Hisoblandidan; Ushlanmalar — Ushlanmalar jadvalidan; Avans — shu oy berilgan; Jami = Summa − Soliq − Ushlanmalar − Avans (qo'lga tegadi); ko'k — xodimning butun oyligi bo'yicha (oklad, boshqa varaq yoki haydovchi haqi bilan).`, S.note);
    const H = 3, c0 = 2, cS = c0 + nDays;
    // Ustunlar: cS Soat · +1 Kun · +2 Ulush · +3 Hisoblandi · +4 Brak · +5 Summa · +6 Soliq · +7 Ushlanmalar · +8 Avans · +9 Jami
    const cAm = cS + 3, cSum = cS + 5, cT = cS + 6, cU = cS + 7, cA = cS + 8, cJ = cS + 9;
    ["№", "F.I.O."].forEach((t, i) => sh.set(H, i, t, S.head));
    b.days.forEach((d, i) => sh.set(H, c0 + i, d.day, d.weekend ? S.headWe : S.head));
    ["Soat", "Kun", "Ulush", "Hisoblandi", "Brak", "Summa", taxCol, "Ushlanmalar", "Avans", "Jami"].forEach((t, i) => sh.set(H, cS + i, t, S.head));
    b.members.forEach((m, i) => {
      const rr = H + 1 + i;
      sh.set(rr, 0, i + 1, S.hrs); sh.set(rr, 1, m.fullName + (m.guest ? " (boshqa brigadadan)" : ""), S.txt);
      for (let d = 1; d <= nDays; d++) {
        const x = hourOf(m.id, d);
        sh.set(rr, c0 + d - 1, x?.h ?? null, !x ? S.hrs : x.kind === "l" ? S.live : x.kind === "a" ? S.auto : S.hrs);
      }
      const c = calc.emp[m.id];
      sh.set(rr, cS, c?.hours ?? 0, S.totDec, sumF(rr, c0, rr, c0 + nDays - 1));
      sh.set(rr, cS + 1, c ? Math.round((c.hours / 8) * 100) / 100 : null, S.dec);
      sh.set(rr, cS + 2, c ? r0(c.raw) : null, S.num);
      sh.set(rr, cS + 3, c?.amount ?? null, S.num);
      sh.set(rr, cS + 4, c?.brak || null, S.num);
      sh.set(rr, cS + 5, c ? c.net : null, S.tot);
      // Soliq, ushlanma, avans va jami — xodimning o'z brigadasi varag'ida (boshqa brigadadan kelgani — o'z varag'ida),
      // tabel varaqlaridagi bilan bir xil (`personOut`). Puli faqat shu varaqdan bo'lsa — formula, aks holda (oklad,
      // boshqa brigada, haydovchi haqi) — butun oylik bo'yicha qiymat (ko'k)
      const po = !m.guest ? personOut.get(m.id) : undefined;
      if (po) {
        const only = po.base == null && !po.trip && po.hisob === (c?.amount ?? 0) && po.brak === (c?.brak ?? 0);
        sh.set(rr, cT, po.tax || null, only ? S.num : S.autoNum, only ? taxF(rr, cAm) : undefined);
        sh.set(rr, cU, po.ush || null, S.num);
        sh.set(rr, cA, po.adv, S.num0);
        sh.set(rr, cJ, po.jami, only ? S.numB : S.autoNumB, only ? `${addrOf(rr, cSum)}-${addrOf(rr, cT)}-${addrOf(rr, cU)}-${addrOf(rr, cA)}` : undefined);
      }
    });
    const tr = H + 1 + b.members.length;
    sh.set(tr, 1, "Jami soat", S.tot);
    for (let d = 0; d < nDays; d++) sh.set(tr, c0 + d, calc.dayHours[d] || null, S.totDec, sumF(H + 1, c0 + d, tr - 1, c0 + d));
    sh.set(tr, cS, calc.total.hours, S.totDec, sumF(H + 1, cS, tr - 1, cS));
    sh.set(tr, cS + 2, r0(calc.total.raw), S.tot); sh.set(tr, cS + 3, calc.total.amount, S.tot);
    sh.set(tr, cS + 4, calc.total.brak, S.tot); sh.set(tr, cS + 5, calc.total.net, S.tot);
    for (const c of [cT, cU, cA, cJ]) sh.set(tr, c, null, S.tot, sumF(H + 1, c, tr - 1, c));
    // Mahsulot qatorlari
    const P = tr + 2;
    sh.set(P, 0, "Narx", S.head); sh.set(P, 1, "Mahsulot — soni", S.head);
    b.days.forEach((d, i) => sh.set(P, c0 + i, d.day, d.weekend ? S.headWe : S.head));
    sh.set(P, cS, "Soni", S.head); sh.set(P, cS + 1, "Summa", S.head);
    b.lines.forEach((l, i) => {
      const rr = P + 1 + i;
      sh.set(rr, 0, l.rate, S.num); sh.set(rr, 1, l.name, S.txt);
      let q = 0;
      for (let d = 1; d <= nDays; d++) { const v = qtyOf(l.name, d); q += v?.q ?? 0; sh.set(rr, c0 + d - 1, v?.q || null, v?.auto ? S.auto : S.hrs); }
      sh.set(rr, cS, q, S.totDec, sumF(rr, c0, rr, c0 + nDays - 1));
      sh.set(rr, cS + 1, r0(q * l.rate), S.num, `${addrOf(rr, cS)}*${addrOf(rr, 0)}`);
    });
    // Jami: barcha mahsulot soni (kun bo'yicha), oy jami soni va summasi
    const jr = P + 1 + b.lines.length;
    if (b.lines.length) {
      sh.set(jr, 1, b.brigade.isBru ? "Jami, m³" : "Jami", S.tot);
      for (let d = 0; d < nDays; d++) {
        const q = b.lines.reduce((a, l) => a + (qtyOf(l.name, d + 1)?.q ?? 0), 0);
        sh.set(jr, c0 + d, q || null, S.totDec, sumF(P + 1, c0 + d, jr - 1, c0 + d));
      }
      const qOf = (name: string) => Array.from({ length: nDays }, (_, d) => qtyOf(name, d + 1)?.q ?? 0).reduce((a, x) => a + x, 0);
      sh.set(jr, cS, b.lines.reduce((a, l) => a + qOf(l.name), 0), S.totDec, sumF(P + 1, cS, jr - 1, cS));
      sh.set(jr, cS + 1, b.lines.reduce((a, l) => a + r0(qOf(l.name) * l.rate), 0), S.tot, sumF(P + 1, cS + 1, jr - 1, cS + 1));
    }
    const fr = jr + (b.lines.length ? 1 : 0);
    sh.set(fr, 1, "Kunlik fond", S.tot);
    for (let d = 0; d < nDays; d++) sh.set(fr, c0 + d, calc.pool[d] ? r0(calc.pool[d]!) : null, S.tot);
    sh.set(fr, cS + 1, r0(calc.total.pool), S.tot);
    if (calc.lost > 0) sh.set(fr + 1, 1, `${money(r0(calc.lost))} fond ${calc.total.wages != null ? "sdelkachi ishda bo'lmagan" : "soat yozilmagan"} kunlarda — hech kimga tushmadi`, S.note);
    sh.set(fr + 2, 1, `Brak (oy): ${fmtNum(b.brakManual ?? b.brakAuto)}${b.brakManual == null ? " — brak yozuvlaridan" : ""}`, S.note);
    if (b.bru && calc.total.wages != null) {
      // BRU: ishlagani − oylikchilar = sdelkachiga
      const w = fr + 4;
      sh.set(w, 1, "BRU ishlagani", S.tot); sh.set(w, cS + 1, r0(calc.total.raw), S.tot);
      b.bru.wages.forEach((x, i) => { sh.set(w + 1 + i, 1, `− ${x.fullName} (oylikchi, ${fmtNum(x.days, 2)} kun)`, S.txt); sh.set(w + 1 + i, cS + 1, x.amount, S.num); });
      const e = w + 1 + b.bru.wages.length;
      sh.set(e, 1, "Sdelkachiga", S.tot); sh.set(e, cS + 1, Math.max(0, r0(calc.total.raw) - calc.total.wages), S.tot);
      if (calc.total.short > 0) sh.set(e + 1, 1, `Oyliklarga ${money(calc.total.short)} yetmadi — zavod to'laydi`, S.note);
    }
    sh.width(0, 70); sh.width(1, 220);
    for (let d = 0; d < nDays; d++) sh.width(c0 + d, 40);
    for (let i = 0; i < 10; i++) sh.width(cS + i, 90);
    sh.frz = [H + 1, 2];
    push(b.brigade.name, sh);
  }

  // ── Haydovchilar oyligi (Tabel → «Haydovchilar» ostidagi jadval; Logistika → «Oylik hisoblash» bilan bir hisob) ──
  {
    const pay = await driverPayMonth(month);
    const rows = pay.rows.filter((r) => payEarned(r) > 0 || r.trips || r.unpriced);
    if (rows.length) {
      const sh = new Sheet();
      sh.line(0, `Haydovchilar oyligi — ${title} (Hisob varag'idagi reys haqi va qo'lda haq)`, S.title);
      sh.line(1, "Oylikka — ish boshqaruvchi tasdiqlagan; naqd — kassadan. Jami hisoblangan — tabel varaqlaridagi «Hisob» ga qo'shilgan haydovchi haqi. Logistika hisobidan to'lanadi.", S.note);
      const H = 3;
      const cols = ["№", "Haydovchi", "Raqam", "Reys", "Qo'lda", "Oylikka", "Oylik — tasdiqda", "Naqd berildi", "Naqd — kassada", "Naqd — tasdiqda", "Narxsiz", "Jami hisoblangan"];
      cols.forEach((t, i) => sh.set(H, i, t, S.head));
      rows.forEach((r, i) => {
        const rr = H + 1 + i;
        sh.set(rr, 0, i + 1, S.hrs); sh.set(rr, 1, r.name, S.txt); sh.set(rr, 2, r.plate ?? null, S.txt);
        sh.set(rr, 3, r.trips || null, S.hrs); sh.set(rr, 4, r.manual || null, S.hrs);
        [r.payroll, r.payrollWait, r.cashPaid, r.cashDesk, r.cashWait, r.unpricedSum].forEach((v, k) => sh.set(rr, 5 + k, r0(v) || null, S.num));
        sh.set(rr, 11, r0(payEarned(r)), S.numB, sumF(rr, 5, rr, 9));
      });
      const tr = H + 1 + rows.length;
      sh.set(tr, 1, `Jami (${rows.length})`, S.tot);
      for (let c = 3; c <= 11; c++) sh.set(tr, c, null, c < 5 ? S.totDec : S.tot, sumF(H + 1, c, tr - 1, c));
      sh.width(0, 32); sh.width(1, 220); sh.width(2, 90);
      for (let c = 3; c <= 11; c++) sh.width(c, c < 5 ? 60 : 110);
      sh.frz = [H + 1, 2];
      push("Haydovchilar oyligi", sh);
    }
  }

  // ── Ushlanmalar ──
  {
    const rows = ded.rows.filter((r) => DEDUCTION_CATS.some((c) => r.values[c.key] != null || r.auto[c.key]));
    // Katak qiymati: yozilgani (0 ham), bo'sh bo'lsa — avtomatik
    const val = (r: (typeof rows)[number], c: (typeof DEDUCTION_CATS)[number]["key"]) => { const v = r.values[c]; return v != null ? v : r.auto[c] ?? 0; };
    const sh = new Sheet();
    sh.line(0, `Ushlanmalar — ${title}`, S.title);
    sh.line(1, "Komanda / brigada bo'yicha: sariq qator — guruh va uning jami. Ko'k kursiv — avtomatik (Kirim-Chiqimdan berilgan pul, nasiya va bo'lingan qarz ulushi, aliment daftari), qolgani Ushlanmalar jadvalida yozilgan.", S.note);
    const H = 3, c0 = 3, cJ = c0 + DEDUCTION_CATS.length;
    ["№", "F.I.O.", "Lavozim", ...DEDUCTION_CATS.map((c) => c.label), "Jami"].forEach((t, i) => sh.set(H, i, t, S.head));
    let r = H + 1, n = 0;
    for (const g of byGroup(rows, (x) => ({ key: x.groupKey, label: x.groupKey === "none" ? "Biriktirilmagan" : x.group }), (x) => x.fullName)) {
      sh.set(r, 0, null, S.group); sh.set(r, 1, g.label, S.group); sh.set(r, 2, `${g.rows.length} kishi`, S.group);
      DEDUCTION_CATS.forEach((c, ci) => sh.set(r, c0 + ci, g.rows.reduce((t, x) => t + val(x, c.key), 0) || null, S.groupNum));
      sh.set(r, cJ, g.rows.reduce((t, x) => t + DEDUCTION_CATS.reduce((u, c) => u + val(x, c.key), 0), 0) || null, S.groupNum);
      r++;
      for (const x of g.rows) {
        sh.set(r, 0, ++n, S.hrs); sh.set(r, 1, x.fullName, S.txt); sh.set(r, 2, x.position, S.txt);
        DEDUCTION_CATS.forEach((c, ci) => { const v = x.values[c.key]; sh.set(r, c0 + ci, v != null ? v || 0 : x.auto[c.key] ?? null, v != null ? S.num : S.autoNum); });
        sh.set(r, cJ, null, S.tot, sumF(r, c0, r, cJ - 1));
        r++;
      }
    }
    sh.set(r, 1, `Jami (${n})`, S.tot);
    DEDUCTION_CATS.forEach((c, ci) => sh.set(r, c0 + ci, rows.reduce((t, x) => t + val(x, c.key), 0), S.tot));
    sh.set(r, cJ, rows.reduce((t, x) => t + DEDUCTION_CATS.reduce((u, c) => u + val(x, c.key), 0), 0), S.tot);
    sh.width(0, 32); sh.width(1, 220); sh.width(2, 140);
    for (let c = c0; c <= cJ; c++) sh.width(c, 110);
    sh.frz = [H + 1, 2];
    if (!rows.length) sh.set(H + 1, 1, "Shu oy ushlanma yo'q", S.note);
    push("Ushlanmalar", sh);
  }

  // ── C2026 (oy yakuni vedomosti) ──
  let finalGroups: ReturnType<typeof sheetGroups>["groups"] = [];
  let finalCaption = "";
  {
    const run = await db.payrollRun.findFirst({ where: { month, kind: "FINAL", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { id: true, docNo: true } });
    let lines: SheetSrcLine[];
    let caption: string;
    const empSel = { fullName: true, position: true, brigadeId: true, teamId: true, brigade: { select: { name: true } }, team: { select: { name: true } } } as const;
    if (run) {
      lines = await db.payrollLine.findMany({ where: { runId: run.id }, orderBy: { employee: { fullName: "asc" } }, include: { employee: { select: empSel } } });
      caption = `vedomost ${run.docNo}`;
    } else {
      const calc = await calculate(month, "FINAL");
      const emps = await db.employee.findMany({ where: { id: { in: calc.map((c) => c.employeeId) } }, select: { id: true, ...empSel } });
      const eOf = new Map(emps.map((e) => [e.id, e]));
      lines = calc.filter((c) => eOf.has(c.employeeId)).sort((a, b) => a.fullName.localeCompare(b.fullName)).map((c) => ({ ...c, id: c.employeeId, employee: eOf.get(c.employeeId)! }));
      caption = "taxminiy — oy yakuni vedomosti hali hisoblanmagan";
    }
    const { groups, total } = sheetGroups(lines);
    finalGroups = groups; finalCaption = caption;
    const sh = new Sheet();
    sh.line(0, `C2026 — ${title} (${caption})`, S.title);
    const H = 2, c0 = 3;
    ["№", "F.I.O.", "Lavozim", ...SHEET_COLS.map((c) => c.label)].forEach((t, i) => sh.set(H, i, t, S.head));
    let r = H + 1, n = 0;
    for (const g of groups) {
      sh.set(r, 0, null, S.group); sh.set(r, 1, g.label, S.group); sh.set(r, 2, `${g.rows.length} kishi`, S.group);
      SHEET_COLS.forEach((c, ci) => sh.set(r, c0 + ci, g.total[c.key] || null, S.groupNum));
      r++;
      for (const row of g.rows) {
        sh.set(r, 0, ++n, S.hrs); sh.set(r, 1, row.fullName, S.txt); sh.set(r, 2, row.position, S.txt);
        SHEET_COLS.forEach((c, ci) => sh.set(r, c0 + ci, row.v[c.key] || null, c.key === "net" ? S.numB : S.num));
        r++;
      }
    }
    sh.set(r, 1, `Jami (${n})`, S.tot);
    SHEET_COLS.forEach((c, ci) => sh.set(r, c0 + ci, total[c.key], S.tot));
    sh.width(0, 32); sh.width(1, 220); sh.width(2, 140);
    SHEET_COLS.forEach((_, ci) => sh.width(c0 + ci, 100));
    sh.frz = [H + 1, 2];
    push("C2026", sh);
  }

  // ── Avans («Аванс наличка», vedomost №1) ──
  {
    const runs = await db.payrollRun.findMany({ where: { month, kind: "ADVANCE", status: { not: "CANCELLED" } }, orderBy: { createdAt: "asc" }, select: { id: true, docNo: true } });
    // Ish haqi → Avans varaqalari (jo'natilgan / yopilgan): avans — yozilgani, to'langan — «Berildi» belgilangani
    const sheets = await db.advanceSheet.findMany({ where: { month, status: { in: ["SENT", "DONE"] } }, orderBy: { createdAt: "asc" }, select: { id: true, docNo: true } });
    const empSel = { fullName: true, position: true, brigadeId: true, teamId: true, brigade: { select: { name: true } }, team: { select: { name: true } } } as const;
    let rows: PayRow[];
    let caption: string;
    if (runs.length || sheets.length) {
      const [ls, al] = await Promise.all([
        db.payrollLine.findMany({ where: { runId: { in: runs.map((x) => x.id) } }, include: { employee: { select: empSel } }, orderBy: { employee: { fullName: "asc" } } }),
        db.advanceLine.findMany({ where: { sheetId: { in: sheets.map((x) => x.id) }, amount: { gt: 0 } }, include: { employee: { select: empSel } }, orderBy: { employee: { fullName: "asc" } } }),
      ]);
      rows = [
        ...ls.map((l) => ({ name: l.employee.fullName, pos: l.employee.position, emp: l.employee, a: Number(l.net), b: Number(l.paid) })),
        ...al.map((l) => ({ name: l.employee.fullName, pos: l.employee.position, emp: l.employee, a: Number(l.amount), b: l.givenAt ? Number(l.amount) : 0 })),
      ].sort((x, y) => x.name.localeCompare(y.name));
      caption = [...runs, ...sheets].map((x) => x.docNo).join(", ");
    } else {
      const calc = (await calculate(month, "ADVANCE")).filter((c) => c.net > 0);
      const emps = await db.employee.findMany({ where: { id: { in: calc.map((c) => c.employeeId) } }, select: { id: true, ...empSel } });
      const eOf = new Map(emps.map((e) => [e.id, e]));
      rows = calc.filter((c) => eOf.has(c.employeeId)).map((c) => ({ name: c.fullName, pos: c.position, emp: eOf.get(c.employeeId)!, a: c.net, b: 0 }));
      caption = "taxminiy — avans vedomosti hali hisoblanmagan";
    }
    push("Avans", payList(`To'lov vedomosti №1 — avans, ${title} (${caption})`, ["Avans", "To'langan"], groupRows(rows)));
  }

  // ── Zarplata 2 («Зарплата 2», vedomost №2): oy yakuni qoldig'i — naqd va plastik qismi ──
  {
    const groups = finalGroups.map((g) => ({ label: g.label, rows: g.rows.filter((x) => x.v.net > 0).map((x) => ({ name: x.fullName, pos: x.position, a: x.v.cash, b: x.v.card })) })).filter((g) => g.rows.length);
    push("Zarplata 2", payList(`To'lov vedomosti №2 — oylik qoldig'i, ${title} (${finalCaption})`, ["Naqd", "Plastik"], groups));
  }

  // ── Qarzlar (Карз) va Ijro (Миб) ──
  {
    const debts = (await listDebts()).filter((d) => !d.cancelledAt);
    const grp = await groupsOf([...new Set(debts.map((d) => d.employee.id))]);
    const sh = new Sheet();
    sh.line(0, "Xodim qarzlari (nasiya va boshlang'ich qoldiq) — komanda / brigada bo'yicha", S.title);
    const H = 2;
    ["№", "F.I.O.", "Sana", "Summa", "Oyiga", "Muddat", "Ushlangan", "Qolgan", "Izoh"].forEach((t, i) => sh.set(H, i, t, S.head));
    let r = H + 1, n = 0;
    for (const g of byGroup(debts, (d) => grp(d.employee.id), (d) => d.employee.fullName)) {
      sh.set(r, 0, null, S.group); sh.set(r, 1, g.label, S.group); sh.set(r, 2, `${new Set(g.rows.map((d) => d.employee.id)).size} kishi`, S.group);
      sh.set(r, 3, g.rows.reduce((t, d) => t + d.amount, 0), S.groupNum); sh.set(r, 6, g.rows.reduce((t, d) => t + d.held, 0), S.groupNum); sh.set(r, 7, g.rows.reduce((t, d) => t + d.left, 0), S.groupNum);
      r++;
      for (const d of g.rows) {
        sh.set(r, 0, ++n, S.hrs); sh.set(r, 1, d.employee.fullName, S.txt);
        sh.set(r, 2, date(d.date), S.txt);
        sh.set(r, 3, d.amount, S.num); sh.set(r, 4, d.monthly, S.num); sh.set(r, 5, `${monthTitle(d.startMonth)} — ${monthTitle(d.endMonth)}`, S.txt);
        sh.set(r, 6, d.held, S.num); sh.set(r, 7, d.left, S.numB); sh.set(r, 8, d.note ?? null, S.txt);
        r++;
      }
    }
    sh.set(r, 1, `Jami (${n})`, S.tot);
    sh.set(r, 3, debts.reduce((t, d) => t + d.amount, 0), S.tot); sh.set(r, 6, debts.reduce((t, d) => t + d.held, 0), S.tot); sh.set(r, 7, debts.reduce((t, d) => t + d.left, 0), S.tot);
    sh.width(0, 32); sh.width(1, 220); sh.width(2, 80); sh.width(5, 170); sh.width(8, 200);
    for (const c of [3, 4, 6, 7]) sh.width(c, 100);
    push("Qarzlar", sh);
  }
  {
    const ws = (await listWithholdings()).filter((w) => !w.cancelledAt);
    const grp = await groupsOf([...new Set(ws.map((w) => w.employee.id))]);
    const sh = new Sheet();
    sh.line(0, "Ijro varaqalari va aliment — komanda / brigada bo'yicha", S.title);
    const H = 2;
    ["№", "F.I.O.", "Turi", "Raqami", "Kreditor", "Umumiy qarz", "Oyiga", "Boshlanish", "Ushlangan", "Qolgan"].forEach((t, i) => sh.set(H, i, t, S.head));
    let r = H + 1, n = 0;
    for (const g of byGroup(ws, (w) => grp(w.employee.id), (w) => w.employee.fullName)) {
      sh.set(r, 0, null, S.group); sh.set(r, 1, g.label, S.group); sh.set(r, 2, `${new Set(g.rows.map((w) => w.employee.id)).size} kishi`, S.group);
      sh.set(r, 8, g.rows.reduce((t, w) => t + w.held, 0), S.groupNum); sh.set(r, 9, g.rows.reduce((t, w) => t + (w.left ?? 0), 0), S.groupNum);
      r++;
      for (const w of g.rows) {
        sh.set(r, 0, ++n, S.hrs); sh.set(r, 1, w.employee.fullName, S.txt); sh.set(r, 2, w.kind === "MIB" ? "Ijro (MIB)" : "Aliment", S.txt);
        sh.set(r, 3, w.caseNo ?? null, S.txt); sh.set(r, 4, w.creditor ?? null, S.txt);
        sh.set(r, 5, w.amount ?? "muddatsiz", S.num); sh.set(r, 6, w.monthly ?? (w.percent != null ? `${w.percent}%` : null), S.num);
        sh.set(r, 7, monthTitle(w.startMonth), S.txt); sh.set(r, 8, w.held, S.num); sh.set(r, 9, w.left ?? null, S.numB);
        r++;
      }
    }
    sh.width(0, 32); sh.width(1, 220); sh.width(2, 90); sh.width(4, 140); sh.width(7, 110);
    for (const c of [3, 5, 6, 8, 9]) sh.width(c, 100);
    push("Ijro", sh);
  }
  return out;
}
