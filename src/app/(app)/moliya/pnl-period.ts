import { goLiveDate } from "@/lib/bi/core";
import { type Clip, type MonthKey, addMonths, clipLabel, isMonthKey, monthDiff, monthEnd, monthKeyOf, monthRange, monthStart } from "@/lib/fin-report/period";
import { isoDate } from "@/lib/format";
import { parseDayRange } from "../bi-tahlil/month-bar";

/** Jadvalga sig'adigan eng ko'p oy ustuni — uzunroq davrda oxirgi oylar olinadi. */
const MAX_MONTHS = 24;

export type PnlPeriod = {
  months: MonthKey[];
  /** Hisob oralig'i `[from, to)` */
  from: Date; to: Date;
  /** Oy o'rtasidan boshlangan yoki tugagan davr; yo'q — to'liq oylar */
  clip?: Clip;
  /** Filtrda ko'rinadigan oxirgi kun (kiradi) */
  last: Date;
  label: string;
  /** Havolalar uchun: `from`, `to` */
  query: { from: string; to: string };
  live: Date | null;
};

/**
 * Foyda va zarar sahifasining davri — kartalar, jadval, divident va manba paneli hammasi shundan oladi.
 * URL: `from` + `to` (YYYY-MM-DD, ikkalasi kiradi); eski `oy` + `n` havolalari ham ishlaydi; sukut — tizim ishga tushgan oydan bugungacha.
 * Oyning 1-sanasidan bugungacha tanlansa joriy oy to'liq olinadi (ish haqi va amortizatsiya kunlarga bo'linmaydi) —
 * Bosh sahifa va «Moliya — umumiy» dagi son bilan bir xil chiqsin.
 */
export async function pnlPeriod(sp: Record<string, string | undefined>): Promise<PnlPeriod> {
  const live = await goLiveDate();
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const nowKey = monthKeyOf(today);
  let from: Date, to: Date;
  if (sp.from || sp.to) ({ from, to } = parseDayRange({ dan: sp.from, gacha: sp.to }));
  else {
    const liveKey = live ? monthKeyOf(live) : addMonths(nowKey, -2);
    const n = Math.min(12, Math.max(1, Number(sp.n) || monthDiff(liveKey, nowKey) + 1));
    const start = isMonthKey(sp.oy) && sp.oy <= nowKey ? sp.oy : addMonths(nowKey, -(n - 1));
    const end = addMonths(start, n - 1);
    from = monthStart(start); to = monthEnd(end < nowKey ? end : nowKey);
  }
  const lastKey = monthKeyOf(new Date(to.getTime() - 1));
  const minKey = addMonths(lastKey, -(MAX_MONTHS - 1));
  if (monthKeyOf(from) < minKey) from = monthStart(minKey);
  if (from.getDate() === 1 && to > today) to = monthEnd(lastKey);
  const firstKey = monthKeyOf(from);
  const months = monthRange(firstKey, monthDiff(firstKey, lastKey) + 1);
  const whole = from.getTime() === monthStart(firstKey).getTime() && to.getTime() === monthEnd(lastKey).getTime();
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 1), last = end > today ? today : end;
  return {
    months, from, to, clip: whole ? undefined : { from, to }, last, live,
    label: clipLabel({ from, to: new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1) }),
    query: { from: isoDate(from), to: isoDate(last) },
  };
}
