import { ArrowUpCircle, Banknote, Calculator, FileWarning, Landmark, Percent, PiggyBank, Receipt, Scale, TrendingUp, Wallet } from "lucide-react";
import { db } from "@/lib/db";
import { delta, goLiveDate, loadRevenue, type SaleRow } from "@/lib/bi/core";
import { pnlReport, pnlSum } from "@/lib/fin-report/pnl";
import { incomeBreakdown } from "@/lib/fin-report/income-breakdown";
import { getSession } from "@/lib/auth";
import { canSeeLogiMoney } from "@/lib/logistics-finance";
import { balanceReport } from "@/lib/fin-report/balance";
import { type MonthKey, addMonths, isMonthKey, monthDiff, monthKeyOf, monthRange, monthStart } from "@/lib/fin-report/period";
import type { FinRow } from "@/lib/fin-report/rows";
import { isoDate, moneyShort, pct } from "@/lib/format";
import { biContext, BiPage, type SP } from "../shell";
import { Chip, Kpi } from "../ui";
import { ProfitBreakdown, type BreakdownLine } from "./profit-breakdown";
import { FinReportView, type ReportTab } from "../../moliya/report-view";
import { pnlPeriod, type PnlPeriod } from "../../moliya/pnl-period";
import { DateRangeBar } from "@/components/date-range-bar";

/**
 * Tahlil → Moliya bo'limining sahifalari: «Tahlil» (`/bi-tahlil/moliya`) va «Insof 2026» jadvalidagi rasmiy hisobotlar —
 * Foyda va zarar (`/pnl`), Pul oqimi (`/dds` — o'z sahifasi, kirim-chiqim manba bo'yicha), Balans (`/balans`), To'lov kalendari va To'lov rejasi, Mahsulot foydasi va
 * Tannarx hisobi. Ular orasida o'tish — sidebar'da «Moliya» ostida (`lib/nav.ts`).
 */
export type MoliyaKey = "tahlil" | ReportTab | "kalendar" | "tolov-rejasi" | "mahsulot-foydasi" | "tannarx";
const BASE = "/bi-tahlil/moliya";
export const MOLIYA_LINKS: { key: MoliyaKey; label: string; href: string }[] = [
  { key: "tahlil", label: "Tahlil", href: BASE },
  { key: "pnl", label: "Foyda va zarar (PNL)", href: `${BASE}/pnl` },
  { key: "dds", label: "Pul oqimi (DDS)", href: `${BASE}/dds` },
  { key: "balans", label: "Balans (BSH)", href: `${BASE}/balans` },
  { key: "kalendar", label: "To'lov kalendari", href: `${BASE}/kalendar` },
  { key: "tolov-rejasi", label: "To'lov rejasi", href: `${BASE}/tolov-rejasi` },
  { key: "mahsulot-foydasi", label: "Mahsulot foydasi", href: `${BASE}/mahsulot-foydasi` },
  { key: "tannarx", label: "Tannarx hisobi", href: `${BASE}/tannarx` },
];

/** Hisobot davri — `FinReportView` bilan aynan bir xil (`oy`, `n`, sukut: tizimga o'tilgan oydan), KPI jadval bilan bir raqam bersin. */
async function reportMonths(sp: SP): Promise<MonthKey[]> {
  const now = monthKeyOf(new Date());
  const live = await goLiveDate();
  const liveKey = live ? monthKeyOf(live) : addMonths(now, -2);
  const defN = Math.min(12, Math.max(1, monthDiff(liveKey, now) + 1));
  const n = Math.min(12, Math.max(1, Number(sp.n) || defN));
  const from: MonthKey = isMonthKey(sp.oy) ? sp.oy : addMonths(now, -(n - 1));
  return monthRange(from, n);
}

const rowOf = (rows: FinRow[], key: string) => rows.find((r) => r.key === key);
/** Qatorning davr jami (PNL/DDS) — yo'q bo'lsa 0. */
const totalOf = (rows: FinRow[], key: string) => rowOf(rows, key)?.total ?? 0;
/** Balans qatorining `i`-ustuni (0 — davr boshi, oxirgisi — oxirgi oy oxiri). */
const valueAt = (rows: FinRow[], key: string, i: number) => rowOf(rows, key)?.values[i] ?? 0;
const signTone = (v: number) => (v >= 0 ? "success" : "danger");

/**
 * Yetkazilgan sotuvga tushgan dostavka summasi (mijozdan olinadi, lekin zavod daromadi emas): zayavkada — `Order.deliveryFee`
 * yetkazilgan ulush bo'yicha (reys bilan qisman yetkazilsa — qism), reestr qatorida — o'z dostavkasi va uning QQS'i.
 */
async function deliveryBilled(rows: SaleRow[]): Promise<number> {
  let fee = 0;
  const qtyByOrder = new Map<string, number>();
  for (const r of rows) {
    if (r.rz) fee += r.rz.delivery + r.rz.deliveryVat;
    else qtyByOrder.set(r.orderId, (qtyByOrder.get(r.orderId) ?? 0) + r.qty);
  }
  if (!qtyByOrder.size) return fee;
  const orders = await db.order.findMany({ where: { id: { in: [...qtyByOrder.keys()] }, deliveryFee: { gt: 0 } }, select: { id: true, deliveryFee: true, items: { select: { qtyM3: true } } } });
  for (const o of orders) {
    const total = o.items.reduce((s, i) => s + Number(i.qtyM3), 0);
    if (total > 0) fee += Number(o.deliveryFee) * Math.min(1, (qtyByOrder.get(o.id) ?? 0) / total);
  }
  return fee;
}

/**
 * Jami daromad va foyda tarkibi — faqat zavod (QQSsiz, hisoblangan PNL bilan bir hisob): zavod sotuvi + boshqa tushumlar.
 * Logistika moliyasi alohida hisob — bu yerga qo'shilmaydi (foydalanuvchi qarori, 2026-11-27). Har qator PNL manba paneliga
 * (`?drill=`) ochiladi, shuning uchun qatorlar PNL qatorlari bilan bir xil bo'linadi (transport — ishlab chiqarish ichida).
 */
async function totalIncome(p: PnlPeriod) {
  // Logistika daromadi — faqat ma'lumot uchun («kirmaydi»), summasini ko'rish huquqi bor rollarga
  const session = await getSession();
  const b = await incomeBreakdown(await pnlReport(p.months, "accrual", p.clip), p.from, p.to, { logi: !!session && canSeeLogiMoney(session) });
  // Qator bosilsa — PNL'ning manba paneli (hisoblangan rejim, shu davr): qaysi yozuv, qachon, qancha
  const href = (drill: string) => `${BASE}/pnl?${new URLSearchParams({ ...p.query, drill })}`;
  const lines: BreakdownLine[] = b.lines.map((l) => (l.drill && !l.href ? { ...l, href: href(l.drill) } : l));
  const notes = ["Qator ustiga bosing — summa qaysi yozuvlardan, qachon tushgani ochiladi.", ...b.notes];
  return { income: b.income, net: b.net, sales: b.sales, other: b.other, lines, notes };
}

const KPI_GRID = "grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6 [&>*]:min-w-0";

/** Foyda va zarar ustidagi statistika — filtrdagi davr bo'yicha, jadval bilan bir xil hisob (`cache`: jadval qayta hisoblamaydi). */
async function PnlKpis({ p, cash }: { p: PnlPeriod; cash: boolean }) {
  const period = p.label;
  /** Karta bosilsa — jadval qatorining manba paneli (davr jami). */
  const dq = (key: string, m = cash) => `${BASE}/pnl?${new URLSearchParams({ ...p.query, ...(m ? { mode: "cash" } : {}), drill: key })}`;
  const { rows } = await pnlReport(p.months, cash ? "cash" : "accrual", p.clip);
  const income = totalOf(rows, "income"), cogs = -totalOf(rows, "cogs"), gross = totalOf(rows, "gross"), net = totalOf(rows, "net");
  const expenses = -["prod", "admin", "comm", "unknown", "tax", "interest"].reduce((s, k) => s + totalOf(rows, k), 0);
  const netPct = rowOf(rows, "net-pct")?.total ?? null, grossPct = rowOf(rows, "gross-pct")?.total ?? null, cogsPct = rowOf(rows, "cogs-pct")?.total ?? null;
  const uncosted = totalOf(rows, "uncosted");
  // «Zavod daromadi» — rejimdan qat'i nazar: yetkazilgan mahsulot (QQS bilan) va shu davrda mijozlardan tushgan pul yonma-yon
  const [sold, cashPnl] = await Promise.all([loadRevenue(p.from, p.to), pnlReport(p.months, "cash", p.clip)]);
  // Reestr qatorining «Jami»si dostavkani ham o'z ichiga oladi — karta va qarz farqi uchun faqat mahsulot (QQS bilan)
  const soldGross = sold.reduce((s, r) => s + r.revenue - (r.rz ? r.rz.delivery + r.rz.deliveryVat : 0), 0), soldNet = sold.reduce((s, r) => s + r.net, 0);
  // Mijoz mahsulot + dostavka uchun to'laydi: qarz farqida dostavka ham hisobga olinadi (daromadga esa kirmaydi — logistikaniki)
  const delivery = await deliveryBilled(sold);
  // Tushgan pul — mijozga qaytarilgani ayirilgan holda
  const collected = pnlSum(cashPnl.parts, "sales") - pnlSum(cashPnl.parts, "refund"), gap = soldGross + delivery - collected;
  const total = await totalIncome(p);
  return (
    <div className="space-y-3">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0">
      <ProfitBreakdown title="Zavod daromadi va foyda tarkibi" period={`${period} · QQSsiz`} base={total.income} lines={total.lines} notes={total.notes}>
        <Kpi label="Jami daromad" value={moneyShort(total.income)} icon={PiggyBank} tone="brand" hint={`sotuv ${moneyShort(total.sales)} · boshqa ${moneyShort(total.other)} · bosing — tarkibi`} />
      </ProfitBreakdown>
      <Kpi label="Zavod daromadi — sotildi" value={moneyShort(soldGross)} icon={TrendingUp} tone="brand" hint={`${period} · yetkazilgan mahsulot · QQSsiz ${moneyShort(soldNet)}`} href={dq("income")} />
      <Kpi label="Pul tushdi" value={moneyShort(collected)} icon={Banknote} tone="success" hint="mijozlar to'lovi + kassaga «Savdo» kirimi − qaytarilgan pul" href={dq("income", true)} />
      <Kpi label={gap >= 0 ? "Qarzga qoldi" : "Eski qarzdan yig'ildi"} value={moneyShort(Math.abs(gap))} icon={Scale} tone={gap > 0 ? "warning" : "success"} hint={`sotilgan + dostavka ${moneyShort(delivery)} − tushgan pul (shu davr)`} href="/bi-tahlil/mijozlar" />
    </div>
    <div className={KPI_GRID}>
      <Kpi label="Daromad" value={moneyShort(income)} icon={TrendingUp} tone="brand" hint={`${period} · ${cash ? "pul asosida" : "QQSsiz"}`} href={dq("income")} />
      <Kpi label="Sotuv tannarxi" value={moneyShort(cogs)} icon={Calculator} tone="info" hint={cogsPct !== null ? `daromadning ${pct(cogsPct)}` : "daromad yo'q"} href={dq("cogs")} />
      <Kpi label="Yalpi foyda" value={moneyShort(gross)} icon={Wallet} tone={signTone(gross)} hint={grossPct !== null ? `marja ${pct(grossPct)}` : undefined} href={dq("gross")} />
      <Kpi label="Xarajatlar" value={moneyShort(expenses)} icon={Receipt} tone="warning" hint="ishlab chiqarish, ma'muriy, tijoriy, soliq, foiz" href={dq("expenses")} />
      <Kpi label="Zavod sof foydasi" value={moneyShort(net)} icon={PiggyBank} tone={signTone(net)} hint={period} href={dq("net")} />
      <Kpi label="Sof rentabellik" value={netPct !== null ? pct(netPct) : "–"} icon={Percent} tone={netPct === null ? "default" : signTone(netPct)} hint={uncosted > 0 ? `tannarxsiz tushum ${moneyShort(uncosted)} — foyda oshib ko'rinadi` : "sof foyda ÷ daromad"} />
    </div>
    </div>
  );
}

/** Balans ustidagi statistika qatori — jadval bilan bir xil hisob. */
async function BalanceKpis({ sp }: { sp: SP }) {
  const months = await reportMonths(sp);
  const { rows, capitalRows, labels } = await balanceReport(months);
  const last = labels.length - 1;
  const at = (key: string) => valueAt(rows, key, last);
  const ch = (key: string) => delta(at(key), valueAt(rows, key, 0));
  const equity = at("equity"), diff = valueAt(capitalRows, "cap:diff", last);
  const bq = (key: string) => `${BASE}/balans?${new URLSearchParams({ ...(sp.oy ? { oy: sp.oy } : {}), ...(sp.n ? { n: sp.n } : {}), drill: key, m: months[months.length - 1]! })}`;
  return (
    <div className={KPI_GRID}>
      <Kpi label="Aktivlar" value={moneyShort(at("a:total"))} icon={Landmark} tone="brand" delta={ch("a:total")} deltaLabel="davr boshidan" hint={`${labels[last]} holatiga`} href={bq("a:total")} />
      <Kpi label="Majburiyatlar" value={moneyShort(at("liab"))} icon={FileWarning} tone="warning" delta={ch("liab")} invert deltaLabel="davr boshidan" hint="ta'minotchi, avans, kredit, qarz" href={bq("liab")} />
      <Kpi label="Shaxsiy kapital" value={moneyShort(equity)} icon={Scale} tone={signTone(equity)} delta={ch("equity")} deltaLabel="davr boshidan" hint={Math.abs(diff) >= 1 ? `kapital tekshiruvi farqi ${moneyShort(diff)}` : "aktiv − majburiyatlar"} href={bq("equity")} />
      <Kpi label="Debitorka (xaridorlar)" value={moneyShort(at("deb:cust"))} icon={Receipt} tone="info" delta={ch("deb:cust")} invert deltaLabel="davr boshidan" href={bq("deb:cust")} />
      <Kpi label="Kreditorka (ta'minotchilar)" value={moneyShort(at("liab:sup"))} icon={ArrowUpCircle} tone="danger" delta={ch("liab:sup")} invert deltaLabel="davr boshidan" href={bq("liab:sup")} />
      <Kpi label="Pul mablag'lari" value={moneyShort(at("cash"))} icon={Banknote} tone="success" delta={ch("cash")} deltaLabel="davr boshidan" href={bq("cash")} />
    </div>
  );
}

/** Foyda va zarar davri: sanadan — sanagacha, tayyor davrlar va oxirgi oylar. Sahifaning hamma qismi shu davrga o'tadi. */
function PnlFilter({ p, cash }: { p: PnlPeriod; cash: boolean }) {
  const now = monthKeyOf(new Date()), base = `${BASE}/pnl`, today = isoDate(new Date());
  const mode: Record<string, string> = cash ? { mode: "cash" } : {};
  const recent = [3, 6, 12].map((n) => ({ n, from: isoDate(monthStart(addMonths(now, 1 - n))) }));
  return (
    <DateRangeBar base={base} from={p.from} to={p.last} names={{ from: "from", to: "to" }} keep={mode} yearStart allFrom={p.live ? isoDate(p.live) : undefined} label={p.label} size="lg">
      {recent.map((r) => (
        <Chip key={r.n} active={p.query.from === r.from && p.query.to === today} href={`${base}?${new URLSearchParams({ ...mode, from: r.from, to: today })}`}>Oxirgi {r.n} oy</Chip>
      ))}
    </DateRangeBar>
  );
}

export async function MoliyaReportPage({ tab, searchParams }: { tab: ReportTab; searchParams: Promise<SP> }) {
  const { sp, range } = await biContext(searchParams, `${BASE}/${tab}`);
  const pnl = tab === "pnl" ? await pnlPeriod(sp) : null;
  const cash = sp.mode === "cash";
  return (
    <BiPage title={pnl ? "Foyda va zarar" : "Moliya"} info="Foyda va zarar, pul mablag'lari harakati va balans — oylar bo'yicha" tab="finance" range={range} period={false}>
      <div className="space-y-5">
        {pnl && <PnlFilter p={pnl} cash={cash} />}
        {pnl ? <PnlKpis p={pnl} cash={cash} /> : <BalanceKpis sp={sp} />}
        <FinReportView base={MOLIYA_LINKS.find((l) => l.key === tab)!.href} sp={{ ...sp, tab }} tabs={false} />
      </div>
    </BiPage>
  );
}
