import { cache } from "react";
import { db } from "@/lib/db";
import { cashDayHref, sortDrill, DRILL_LIMIT, type Drill, type DrillItem } from "@/lib/drill";
import { loadCategories, makeResolver, type Resolved } from "./categories";
import { type Clip, type MonthKey, monthEnd, monthKeyOf, monthStart, periodLabel } from "./period";
import { r2 } from "./rows";

/**
 * Divident hisoboti: har egasi (sub manba — «Aziz Divident», «Saida Divident»…) bo'yicha oyma-oy berilgan, qaytgan va sof summa.
 * Berilgan — PNL qatori «Divident» bo'lgan manbaning chiqimi, qaytgan — o'sha manbaning kirimi. PNL'dagi «Divident» qatori
 * shu yerdagi sof summaga teng (`pnl.ts` ham `dividendName` bilan guruhlaydi).
 */
export type DividendPart = "given" | "returned" | "net";
export type DividendRow = { name: string; given: number; returned: number; net: number };
export type DividendMonth = { month: MonthKey; rows: DividendRow[]; total: DividendRow };
export type DividendReport = { months: DividendMonth[]; rows: DividendRow[]; total: DividendRow };

/** Egasi tanlanmagan (sub manbasiz) eski yozuvlar qatori. */
export const NO_OWNER = "Kimniki — ko'rsatilmagan";
export const dividendName = (r: NonNullable<Resolved>) => r.sub?.name ?? NO_OWNER;

const PART_LABEL: Record<DividendPart, string> = { given: "berilgan", returned: "qaytgan", net: "sof" };

type Entry = { date: Date; owner: string; amount: number; income: boolean; title: string; sub: string };

const entries = cache(async (fromMs: number, toMs: number): Promise<Entry[]> => {
  const [nodes, txs] = await Promise.all([
    loadCategories(),
    db.cashTransaction.findMany({
      where: { cancelledAt: null, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: new Date(fromMs), lt: new Date(toMs) } },
      select: { date: true, type: true, amount: true, category: true, subCategory: true, counterparty: true, note: true, cashAccount: { select: { name: true } } },
    }),
  ]);
  const resolve = makeResolver(nodes);
  return txs.flatMap((t) => {
    const r = resolve(t.category, t.subCategory);
    if (r?.top.pnlLine !== "DIVIDEND") return [];
    const owner = dividendName(r), income = t.type === "INCOME";
    return [{
      date: t.date, owner, income, amount: Number(t.amount), title: t.counterparty?.trim() || t.note?.trim() || owner,
      sub: [income ? "Qaytdi" : "Berildi", owner, t.cashAccount.name, t.note?.trim()].filter(Boolean).join(" · "),
    }];
  });
});

const load = (months: MonthKey[], clip?: Clip) => entries((clip?.from ?? monthStart(months[0]!)).getTime(), (clip?.to ?? monthEnd(months[months.length - 1]!)).getTime());

function sumUp(name: string, list: Entry[]): DividendRow {
  const of = (income: boolean) => r2(list.filter((e) => e.income === income).reduce((s, e) => s + e.amount, 0));
  const given = of(false), returned = of(true);
  return { name, given, returned, net: r2(given - returned) };
}

const byOwner = (list: Entry[]) => [...new Set(list.map((e) => e.owner))].map((o) => sumUp(o, list.filter((e) => e.owner === o))).sort((a, b) => b.given - a.given);

/** Oylar — yangisi tepada, yozuvsiz oy ko'rsatilmaydi. */
export async function dividendReport(months: MonthKey[], clip?: Clip): Promise<DividendReport> {
  const all = await load(months, clip);
  return {
    months: [...months].reverse().flatMap((month) => {
      const list = all.filter((e) => monthKeyOf(e.date) === month);
      return list.length ? [{ month, rows: byOwner(list), total: sumUp("Jami", list) }] : [];
    }),
    rows: byOwner(all),
    total: sumUp("Jami", all),
  };
}

/** Manba paneli kaliti: `div:<given|returned|net>:<egasi>`; egasi bo'sh — hammasi. */
export const dividendKey = (part: DividendPart, owner = "") => `div:${part}:${owner}`;

/** Divident katagining yozuvlari (kassa jurnalidagi sana, kimga, izoh va summa bilan). `col` — oy ustuni, null — davr jami. */
export async function dividendDrill(months: MonthKey[], key: string, col: number | null, clip?: Clip): Promise<Drill | null> {
  const m = /^div:(given|returned|net):(.*)$/.exec(key);
  if (!m || (col !== null && !months[col])) return null;
  const part = m[1] as DividendPart, owner = m[2]!;
  const list = (await load(months, clip)).filter((e) =>
    (!owner || e.owner === owner) && (col === null || monthKeyOf(e.date) === months[col]) && (part === "net" || e.income === (part === "returned")));
  // Sof summada qaytgani manfiy — ro'yxat yig'indisi katakdagi songa teng
  const items: DrillItem[] = sortDrill(list.map((e) => ({ date: e.date, title: e.title, sub: e.sub, href: cashDayHref(e.date), amount: part === "net" && e.income ? -e.amount : e.amount })));
  return {
    title: `${owner || "Divident — jami"}: ${PART_LABEL[part]}`, period: periodLabel(months, col, clip), value: r2(items.reduce((s, i) => s + i.amount, 0)), parts: [],
    items: items.slice(0, DRILL_LIMIT),
    note: items.length > DRILL_LIMIT ? `${items.length} ta yozuvdan ${DRILL_LIMIT} tasi ko'rsatildi — jami summaga hammasi kirgan.` : undefined,
  };
}
