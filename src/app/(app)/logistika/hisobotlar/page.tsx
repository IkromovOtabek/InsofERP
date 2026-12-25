import Link from "next/link";
import { Banknote, Blocks, CalendarDays, CircleCheck, Clock, Coins, Container, Fuel, Hourglass, MapPin, Receipt, Route, Send, TrendingUp, Truck, Users, Wallet, Wrench, type LucideIcon } from "lucide-react";
import { requireRoles } from "@/lib/page-guard";
import { logisticsSheetReport, type SheetSum, type SheetTiming } from "@/lib/logistics-sheet-report";
import { fmtNum, isoDate, moneyShort, qty } from "@/lib/format";
import { minutesLabel, VEHICLE_TYPE } from "@/lib/logistics";
import { Card, CardHeader, Empty, PageHeader, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { periodRange, RangeForm } from "../ui";
import { ExcelButton } from "../excel-button";
import { SectionTabs } from "@/components/section-tabs";
import { canSeeLogiMoney } from "@/lib/logistics-finance";

export const dynamic = "force-dynamic";

type Any = SheetSum & SheetTiming & { days?: number; busyMin?: number; utilization?: number };
/** Jadval ustuni: `text` — katak, `raw` — Excel qiymati, `sum` — «Jami» qatorida ham chiqadi. */
type Col = { title: string; text: (r: Any) => string; raw: (r: Any) => string | number | null; sum?: boolean; cls?: (r: Any) => string };

const num = (title: string, f: (r: Any) => number, fmt: (n: number) => string = (n) => fmtNum(n, 1)): Col =>
  ({ title, text: (r) => (f(r) ? fmt(f(r)) : "—"), raw: (r) => Math.round(f(r) * 1000) / 1000, sum: true });
const fuelText = (r: Any) => [r.liters ? `${fmtNum(r.liters)} l` : "", r.gas ? `${fmtNum(r.gas)} m³` : ""].filter(Boolean).join(" · ") || "—";

const WORK: Col[] = [num("Reys", (r) => r.trips), num("Beton, m³", (r) => r.m3, qty), num("Dona", (r) => r.pieces, qty), num("Km", (r) => r.km)];
const FUEL: Col = { title: "Zapravka", text: fuelText, raw: fuelText, sum: true };
const MONEY: Col[] = [
  num("Tushum", (r) => r.revenue, moneyShort), num("Yoqilg'i puli", (r) => r.fuel, moneyShort), num("Haydovchi haqi", (r) => r.pay, moneyShort),
  num("Ta'mir, zapchast", (r) => r.repair, moneyShort), num("Vulkanizator, yo'l, kassa", (r) => r.other, moneyShort), num("Jami xarajat", (r) => r.cost, moneyShort),
  { ...num("Foyda", (r) => r.profit, moneyShort), cls: (r) => (r.profit < 0 ? "font-medium text-red-700" : "") },
];
const LATE: Col = { ...num("Kechikdi", (r) => r.late, String), cls: (r) => (r.late ? "font-medium text-amber-700" : "") };
const ON_TIME: Col = { title: "O'z vaqtida", text: (r) => (r.onTime == null ? "—" : `${r.onTime}%`), raw: (r) => r.onTime };
const AVG: Col = { title: "O'rt. vaqt", text: (r) => (r.avg ? minutesLabel(r.avg) : "—"), raw: (r) => r.avg || null };
const ISSUES: Col = { ...num("Muammo", (r) => r.issues, String), cls: (r) => (r.issues ? "font-medium text-red-700" : "") };
const DAYS: Col = { title: "Ish kuni", text: (r) => (r.days ? String(r.days) : "—"), raw: (r) => r.days ?? null };
const BUSY: Col = { title: "Band vaqt", text: (r) => (r.busyMin ? `${minutesLabel(r.busyMin)} (${r.utilization}%)` : "—"), raw: (r) => (r.busyMin ? Math.round(r.busyMin) : null) };

/** Tepadagi jami kartalari ikonkasi — ustun nomi bo'yicha. */
const ICON: Record<string, LucideIcon> = {
  Reys: Send, "Beton, m³": Container, Dona: Blocks, Km: Route, Zapravka: Fuel, Tushum: Banknote, "Yoqilg'i puli": Fuel, "Haydovchi haqi": Coins,
  "Ta'mir, zapchast": Wrench, "Vulkanizator, yo'l, kassa": Receipt, "Jami xarajat": Wallet, Foyda: TrendingUp, "O'z vaqtida": CircleCheck, "O'rt. vaqt": Clock,
};

/** Davrda birorta ham qiymati yo'q ustun chizilmaydi — bo'sh ustunlar ma'lumotni bosib ketmasin. */
const used = (cols: Col[], rows: Any[]) => cols.filter((c) => rows.some((r) => c.text(r) !== "—"));

function Grid<T extends Any>({ first, rows, cols, total, name, limit = Infinity, empty }: {
  first: string; rows: T[]; cols: Col[]; total: Any; name: (r: T) => React.ReactNode; limit?: number; empty: string;
}) {
  return (
    <Table>
      <thead><tr><Th>{first}</Th>{cols.map((c) => <Th key={c.title} right>{c.title}</Th>)}</tr></thead>
      <tbody>
        {rows.length === 0 && <Empty text={empty} />}
        {rows.slice(0, limit).map((r, i) => <Tr key={i}><Td>{name(r)}</Td>{cols.map((c) => <Td key={c.title} right className={c.cls?.(r)}>{c.text(r)}</Td>)}</Tr>)}
        {rows.length > 0 && <Tr className="bg-slate-50 font-semibold"><Td>Jami</Td>{cols.map((c) => <Td key={c.title} right>{c.sum ? c.text(total) : ""}</Td>)}</Tr>}
      </tbody>
    </Table>
  );
}

const addUp = (rows: Any[]): Any => {
  const out: Any = { trips: 0, m3: 0, pieces: 0, km: 0, liters: 0, gas: 0, revenue: 0, fuel: 0, pay: 0, repair: 0, other: 0, cost: 0, profit: 0, onTime: null, late: 0, avg: null, issues: 0 };
  for (const r of rows) for (const k of ["trips", "m3", "pieces", "km", "liters", "gas", "revenue", "fuel", "pay", "repair", "other", "cost", "profit", "late", "issues"] as const) out[k] += r[k];
  return out;
};

/** Hisobotlar (TZ 14): kunlar, transport, haydovchi va obyekt kesimida — jadval + Excel. Manba — Hisob varag'i (`lib/logistics-sheet-report.ts`). */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  const s = await requireRoles(["LOGISTICS", "ACCOUNTING"], { module: "logistika" });
  // Tushum, xarajat va foyda — faqat Logistika moliyani ko'radiganlarga (Excel'ga ham)
  const m = canSeeLogiMoney(s) ? MONEY : [];
  const sp = await searchParams;
  const r = periodRange(sp, "month");
  const rep = await logisticsSheetReport(r.from, r.to);
  const t: Any = rep.total;

  const dayCols = used([...WORK, FUEL, ...m, LATE, AVG], rep.byDay);
  const carCols = used([DAYS, ...WORK, FUEL, ...m, BUSY], rep.byVehicle);
  // Bu foydalanuvchiga ko'rinadigan birorta qiymati yo'q qator chizilmaydi (summasi yopiq xarajat kuni, turgan mashina)
  const filled = <T extends Any>(rows: T[], cols: Col[]) => rows.filter((x) => cols.some((c) => c.text(x) !== "—"));
  const days = filled(rep.byDay, dayCols), cars = filled(rep.byVehicle, carCols), idle = rep.byVehicle.length - cars.length;
  const drvCols = used([DAYS, ...WORK, ...m.filter((c) => c.title === "Haydovchi haqi"), ON_TIME, AVG, ISSUES], rep.byDriver);
  const siteCols = used([...WORK.slice(0, 3), ...m.filter((c) => c.title === "Tushum"), AVG, LATE], rep.bySite);
  const xl = <T extends Any>(name: string, rows: T[], cols: Col[], head: (r: T) => Record<string, string>) =>
    ({ name, rows: rows.map((x) => ({ ...head(x), ...Object.fromEntries(cols.map((c) => [c.title, c.raw(x)])) })) });
  const sheets = [
    xl("Kunlar", days, dayCols, (d) => ({ Sana: d.day })),
    xl("Transport", cars, carCols, (v) => ({ Transport: v.plate, Turi: v.type ? VEHICLE_TYPE[v.type] : "" })),
    xl("Haydovchilar", rep.byDriver, drvCols, (d) => ({ Haydovchi: d.name })),
    xl("Obyektlar", rep.bySite, siteCols, (o) => ({ Obyekt: o.name, Mijoz: o.customer })),
  ];
  const stats = used([...WORK, FUEL, ...m, ON_TIME, AVG], [t]);

  return (
    <div>
      <SectionTabs section="hisobot" current="/logistika/hisobotlar" />
      <PageHeader title="Logistika hisobotlari" subtitle={`${r.period === "custom" ? "" : `${r.label} · `}${isoDate(r.from)} — ${isoDate(new Date(r.to.getTime() - 86_400_000))}`}
        info={<div className="space-y-2">
          <p>Raqamlar Hisob varag&apos;i bilan bitta manbadan: yetkazilgan reyslar, dispetcher qo&apos;lda yozgan qatorlar va Realizatsiyadan tushgan qatorlar.</p>
          <p><b>Beton va dona</b> — reys hajmidan yoki qatordagi «Yuk» matnidan (masalan, «M-250 10 m³»). Yuk yozilmagan qator reysga sanaladi, hajmga yo&apos;q.</p>
          <p><b>Km, haydovchi haqi</b> — Hisob varag&apos;idagi qatordan. <b>Zapravka</b> — quyilgan yoqilg&apos;i miqdori.</p>
          <p><b>O&apos;z vaqtida, o&apos;rtacha vaqt, band vaqt, muammo</b> — faqat tizimda ochilgan va vaqti belgilangan reysda o&apos;lchanadi.</p>
          <p>«—» — shu qatorda ma&apos;lumot kiritilmagan. Davrda umuman ma&apos;lumoti yo&apos;q ustun ko&apos;rsatilmaydi.</p>
        </div>}
        action={<ExcelButton file={`logistika-${isoDate(r.from)}`} sheets={sheets} />} />
      <RangeForm base="/logistika/hisobotlar" from={r.from} to={r.to} />

      {stats.length === 0 && rep.open === 0 ? <Card className="mb-5 text-sm text-slate-500">Bu davrda ma&apos;lumot yo&apos;q</Card> : (
        <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 [&>*]:min-w-0">
          {stats.map((c) => <StatCard key={c.title} compact label={c.title} value={c.text(t)} icon={ICON[c.title]} tone={c.title === "Foyda" ? (t.profit < 0 ? "danger" : "success") : "default"} />)}
          {rep.open > 0 && <StatCard compact label="Hali yetkazilmagan" value={`${rep.open} reys`} icon={Hourglass} tone="warning" />}
        </div>
      )}

      <Card padded={false} className="mb-5">
        <div className="px-5 pt-5"><CardHeader title="Kunlar bo'yicha" icon={CalendarDays} /></div>
        <Grid first="Sana" rows={days} cols={dayCols} total={t} empty="Bu davrda ish yo'q"
          name={(d) => <Link href={`/dashboard?view=logistics&date=${d.day}`} prefetch={false} className="tabular hover:underline">{d.day}</Link>} />
      </Card>

      <Card padded={false} className="mb-5">
        <div className="px-5 pt-5"><CardHeader title="Transport bo'yicha" description={idle > 0 ? `Yana ${idle} ta transportda bu davrda yozuv yo'q` : undefined} info={`Ish kuni — mashina kamida bitta qatorga ega bo'lgan kunlar (davrda ${rep.workDays} ish kuni). Band vaqt — tizimdagi reyslarda yuklashdan qaytguncha, qavsda smenaga nisbatan foizi. «Mashina yo'q» — varaqda mashinasi tanlanmagan qatorlar va mashinasiz kassa chiqimi.`} icon={Truck} /></div>
        <Grid first="Transport" rows={cars} cols={carCols} total={t} empty="Bu davrda yozuv yo'q"
          name={(v) => <>{v.id ? <Link href={`/logistika/transport/${v.id}`} prefetch={false} className="font-medium tabular hover:underline">{v.plate}</Link> : <span className="font-medium">{v.plate}</span>}{v.type && <span className="ml-1 text-xs text-slate-500">{VEHICLE_TYPE[v.type]}</span>}</>} />
      </Card>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2 [&>*]:min-w-0">
        <Card padded={false}>
          <div className="px-5 pt-5"><CardHeader title="Haydovchilar faoliyati" icon={Users} /></div>
          <Grid first="Haydovchi" rows={rep.byDriver} cols={drvCols} total={addUp(rep.byDriver)} empty="Ma'lumot yo'q"
            name={(d) => (d.id ? <Link href={`/logistika/haydovchilar/${d.id}`} prefetch={false} className="font-medium hover:underline">{d.name}</Link> : <span className="text-slate-500">{d.name}</span>)} />
        </Card>
        <Card padded={false}>
          <div className="px-5 pt-5"><CardHeader title="Obyektlar bo'yicha" description={rep.bySite.length > 50 ? `Eng ko'p reysli 50 tasi, jami ${rep.bySite.length} ta` : undefined} icon={MapPin} /></div>
          <Grid first="Obyekt" rows={rep.bySite} cols={siteCols} total={addUp(rep.bySite)} limit={50} empty="Ma'lumot yo'q"
            name={(o) => <>{o.id ? <Link href={`/logistika/obyektlar/${o.id}`} prefetch={false} className="text-sm font-medium hover:underline">{o.name}</Link> : <span className="text-sm">{o.name}</span>}{o.customer && <div className="text-xs text-slate-500">{o.customer}</div>}</>} />
        </Card>
      </div>
    </div>
  );
}
