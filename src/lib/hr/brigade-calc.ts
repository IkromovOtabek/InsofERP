import { roundHalfAway } from "@/lib/format";

/**
 * Brigada varag'i hisobi — Excel'dagi brigada varag'i formulalarining aynan o'zi (brauzer va server bir xil hisoblaydi):
 *
 *   kunlik fond (d)   = Σ qatorlar  soni(d) × narx                       (Excel: 45-qator SUMPRODUCT)
 *   xodim ulushi (d)  = fond(d) × xodim soati(d) ÷ brigada soati(d)       (Excel: yashirin AL:BP — IFERROR(E4/8*…/E$24))
 *   hisoblangan       = ROUND(Σ ulush, −4)  — 10 000 ga yaxlitlanadi      (Excel: BQ = ROUND(SUM(AL:BP),−4) − brak)
 *   brak ulushi       = brak × xodim oy soati ÷ brigada oy soati          (Excel: BR = soat × koeffitsient)
 *   qo'lga (сумма)    = hisoblangan − brak ulushi
 *
 * Soat yozilmagan kundagi fond hech kimga tushmaydi — `lost` da ko'rsatiladi (Excel'da ham shunday).
 *
 * Teng bo'lish (`equal`, Brigade.equalSplit — BRU, PB): kun fondi shu kuni ishda bo'lgan a'zolar soniga teng bo'linadi
 * (soatga qaramay); `equal[id][d]` — a'zo shu kuni ishdami (ishga kirgan/bo'shagan chegarasi, «0» soat — ishlamadi).
 * Brak ham a'zolarga teng.
 *
 * BRU (`bru`, `lib/hr/bru-wages.ts`): fond faqat sdelkachilarga bo'linadi va undan jamoadagi oylikchilarning oyligi ayiriladi
 * (bir nechta sdelkachi bo'lsa — ulushiga qarab): hisoblangan = ROUND(ulush − oylikchilar, −4), 0 dan kam emas. Brak ham faqat
 * sdelkachilardan. Jamoada sdelkachi bo'lmasa — eskicha (`total.wages` = null).
 */

/** `pin` — «Qator qo'shish» bilan qo'shilgan: soni hali yozilmagan bo'lsa ham varaqda ko'rinib turadi */
export type SheetLine = { name: string; rate: number; productId?: string | null; pin?: boolean };
export type SheetCalcInput = {
  days: number;
  /** xodim id → kunlar (0-indeks) bo'yicha soat */
  hours: Record<string, (number | null | undefined)[]>;
  lines: (SheetLine & { qty: (number | null | undefined)[] })[];
  brak: number;
  /** false — 10 000 ga yaxlitlanmaydi (avans davri uchun) */
  round?: boolean;
  /** Teng bo'lish: xodim id → kunlar (0-indeks) bo'yicha ishdami. Berilsa — ulush soatga emas, kishi soniga */
  equal?: Record<string, boolean[]>;
  /** `piece` — sdelkachilar (mehmon ham), `hasPiece` — jamoaning o'zida sdelkachi bor, `wages` — oylikchilar oyligi */
  bru?: { piece: string[]; hasPiece: boolean; wages: number };
};
export type SheetEmp = { hours: number; raw: number; /** oylikchilar uchun ayirilgani (BRU) */ cut: number; amount: number; brak: number; net: number };
export type SheetCalc = {
  pool: number[]; dayHours: number[]; lost: number;
  emp: Record<string, SheetEmp>;
  total: { pool: number; hours: number; raw: number; amount: number; brak: number; net: number; /** BRU: ayirilgan oyliklar (null — qoida ishlamadi) va fond yetmagan qismi */ wages: number | null; short: number };
};

const n = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function calcBrigadeSheet(x: SheetCalcInput): SheetCalc {
  const pool = Array.from({ length: x.days }, (_, d) => x.lines.reduce((s, l) => s + n(l.qty[d]) * l.rate, 0));
  const eq = x.equal;
  const ids = [...new Set([...Object.keys(x.hours), ...(eq ? Object.keys(eq) : [])])];
  const hOf = (id: string, d: number) => n(x.hours[id]?.[d]);
  // Ulush og'irligi: soat, teng bo'lishda — ishda bo'lgan kun 1
  const w0 = (id: string, d: number) => (eq ? (eq[id]?.[d] ? 1 : 0) : hOf(id, d));
  const pieceIds = new Set(x.bru?.piece);
  const bru = x.bru && (x.bru.hasPiece || ids.some((id) => pieceIds.has(id) && Array.from({ length: x.days }).some((_, d) => w0(id, d) > 0))) ? x.bru : null;
  const wOf = (id: string, d: number) => (bru && !pieceIds.has(id) ? 0 : w0(id, d));
  const dayHours = Array.from({ length: x.days }, (_, d) => ids.reduce((s, id) => s + hOf(id, d), 0));
  const dayW = eq || bru ? Array.from({ length: x.days }, (_, d) => ids.reduce((s, id) => s + wOf(id, d), 0)) : dayHours;
  const lost = pool.reduce((s, p, d) => s + (dayW[d]! > 0 ? 0 : p), 0);
  const totalHours = dayHours.reduce((s, h) => s + h, 0);
  const totalW = dayW.reduce((s, h) => s + h, 0);
  const emp: Record<string, SheetEmp> = {};
  const shared = pool.reduce((s, p, d) => s + (dayW[d]! > 0 ? p : 0), 0);
  const cutPart = bru && shared > 0 ? Math.min(1, bru.wages / shared) : 0;
  for (const id of ids) {
    let raw = 0, hours = 0, w = 0;
    for (let d = 0; d < x.days; d++) {
      hours += hOf(id, d);
      const wd = wOf(id, d);
      w += wd;
      if (wd > 0 && dayW[d]! > 0) raw += (pool[d]! * wd) / dayW[d]!;
    }
    const cut = raw * cutPart;
    const amount = x.round === false ? Math.round(raw - cut) : roundHalfAway(raw - cut, -4);
    const brak = totalW > 0 ? Math.round((x.brak * w) / totalW) : 0;
    emp[id] = { hours, raw, cut, amount, brak, net: amount - brak };
  }
  const vals = Object.values(emp);
  return {
    pool, dayHours, lost,
    emp,
    total: {
      pool: pool.reduce((s, p) => s + p, 0), hours: totalHours,
      raw: vals.reduce((s, e) => s + e.raw, 0), amount: vals.reduce((s, e) => s + e.amount, 0),
      brak: vals.reduce((s, e) => s + e.brak, 0), net: vals.reduce((s, e) => s + e.net, 0),
      wages: bru ? bru.wages : null, short: bru ? Math.max(0, Math.round(bru.wages - shared)) : 0,
    },
  };
}

/**
 * Teng bo'lish uchun a'zolarning ish kunlari: brigada a'zosi — ishga kirgan/bo'shagan chegarasi ichidagi har kun
 * (qo'lda «0» yozilgan kun — ishlamadi); boshqa brigadadan kelgan — faqat soati yozilgan kun.
 * `manual(id, day)` — qo'lda yozilgan soat (1..31 kun), yozilmagan — undefined/null.
 */
export function equalDays(
  members: { id: string; guest: boolean; from: number; to: number }[], days: number,
  manual: (id: string, day: number) => number | null | undefined,
): Record<string, boolean[]> {
  const out: Record<string, boolean[]> = {};
  for (const m of members) out[m.id] = Array.from({ length: days }, (_, i) => {
    const v = manual(m.id, i + 1);
    return m.guest ? v != null && v > 0 : i + 1 >= m.from && i + 1 <= m.to && v !== 0;
  });
  return out;
}
