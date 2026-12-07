import Link from "next/link";
import { PackageSearch, AlertTriangle, UserX, Gauge, CalendarDays, CalendarRange, Activity, Clock } from "lucide-react";
import { forecastTab, anomaliesTab } from "@/lib/bi/forecast";
import { fmtNum, qty, moneyShort, date as fmtDate } from "@/lib/format";
import { Table, Th, Td, Tr, Empty, Badge } from "@/components/ui";
import { BarChart, LineChart } from "@/components/ui/charts";
import { Kpi, Panel, Why, Insight, Action, Tag, Note } from "../ui";
import type { SP } from "../page";
import { cn } from "@/lib/utils";

export async function ForecastTab({ sp }: { sp: SP }) {
  const days = [7, 14, 30, 90].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const [f, a] = await Promise.all([forecastTab(), anomaliesTab({ level: sp.level, source: sp.source, pattern: sp.pattern, days })]);
  const critical = f.matForecast.filter((m) => m.daysLeft !== null && m.daysLeft < f.warnDays);
  const w = f.wape, accuracy = w === null ? "" : w < 30 ? "Yaxshi" : w < 60 ? "O'rtacha" : "Past";
  // Tizimga yangi o'tilganda (tarix < 28 kun) bashorat/trend/zonalar o'rniga ochiq "yetarli emas" holati
  const short = `Ma'lumot yetarli emas (${f.histDays} kun tarix, kamida ${f.minDays} kun kerak)`;
  const wapeNote = f.enough ? "Ma'lumot yetarli emas (tekshiruv davrida sotuv yo'q)" : short;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {f.enough ? <Kpi label="Stockout xavfi" value={String(f.zones.critical)} icon={PackageSearch} tone={f.zones.critical ? "danger" : "success"} badge={<Badge color={f.zones.critical ? "red" : "green"} dot={false}>{f.zones.critical ? "KRITIK" : "OK"}</Badge>} hint={`${f.matForecast.length} xomashyodan ${f.zones.critical} tasi ${f.warnDays} kun ichida tugaydi`} href="#stockout" /> : <Kpi label="Stockout xavfi" value="—" icon={PackageSearch} hint={short} href="#stockout" />}
        <Kpi label="Yuqori anomaliya" value={String(a.cards.high)} icon={AlertTriangle} tone={a.cards.high ? "danger" : "default"} badge={<Badge color={a.cards.high ? "red" : "slate"} dot={false}>HIGH</Badge>} hint={`jami ${a.cards.total} anomaliyaning ${a.cards.total ? fmtNum((a.cards.high / a.cards.total) * 100, 0) : 0}%i`} href="/bi-tahlil/ml/anomaliyalar" />
        <Kpi label="Churn xavfi" value="→" icon={UserX} tone="warning" hint="Mijozlar bo'limida — xavf zonalari va harakat markazi" href="/bi-tahlil/ml/churn" />
        {w === null ? <Kpi label="Model aniqligi" value="—" icon={Gauge} hint={wapeNote} href="#bashorat" /> : <Kpi label="Model aniqligi" value={`WAPE ${fmtNum(w, 1)}%`} icon={Gauge} tone={w < 30 ? "success" : w < 60 ? "warning" : "danger"} badge={<Badge color={w < 30 ? "green" : w < 60 ? "amber" : "red"} dot={false}>{accuracy}</Badge>} hint={`MAE ${fmtNum(f.mae, 1)} m³/kun · bias ${f.bias >= 0 ? "+" : ""}${fmtNum(f.bias, 0)}%`} href="#bashorat" />}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {f.enough ? <>
        <Kpi label="7 kunlik bashorat" value={`${fmtNum(f.next7, 1)} m³`} icon={CalendarDays} tone="brand" hint={`≈ ${moneyShort(f.next7Revenue)} so'm · keyingi hafta`} href="#bashorat" />
        <Kpi label="30 kunlik bashorat" value={`${fmtNum(f.next30, 1)} m³`} icon={CalendarRange} tone="info" hint={`≈ ${moneyShort(f.next30Revenue)} so'm · keyingi oy`} href="#bashorat" />
        <Kpi label="Kerakli quvvat" value={`${fmtNum(f.capacity.needPerDay, 1)} m³/kun`} icon={Activity} tone={f.capacity.needPerDay > f.capacity.peak ? "danger" : "success"} hint={`O'rtacha ${fmtNum(f.capacity.avg, 1)} · eng yuqori ${fmtNum(f.capacity.peak, 1)} m³/kun`} href="/bi-tahlil/ishlab-chiqarish" />
        <Kpi label="Trend" value={f.slope > 0.05 ? "▲ O'smoqda" : f.slope < -0.05 ? "▼ Pasaymoqda" : "→ Barqaror"} icon={Clock} tone={f.slope > 0.05 ? "success" : f.slope < -0.05 ? "danger" : "default"} hint={`${f.slope >= 0 ? "+" : ""}${fmtNum(f.slope, 2)} m³/kun har kuni · ${f.histDays} kun tarix`} href="#bashorat" />
        </> : <>
        <Kpi label="7 kunlik bashorat" value="—" icon={CalendarDays} hint={short} href="#bashorat" />
        <Kpi label="30 kunlik bashorat" value="—" icon={CalendarRange} hint={short} href="#bashorat" />
        <Kpi label="Kerakli quvvat" value="—" icon={Activity} hint={`O'rtacha ${fmtNum(f.capacity.avg, 1)} · eng yuqori ${fmtNum(f.capacity.peak, 1)} m³/kun`} href="/bi-tahlil/ishlab-chiqarish" />
        <Kpi label="Trend" value="—" icon={Clock} hint={short} href="#bashorat" />
        </>}
      </div>

      {!f.enough && <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-[13px] text-slate-700"><b>{short}.</b> Tarix tizimga o'tilgan sanadan hisoblanadi — undan oldingi kunlar ERP'da yozilmagan. Bashorat, trend va zaxira zonalari {f.minDays} kunlik tarix yig'ilgach ko'rsatiladi; hozircha xomashyo uchun qoldiq va haqiqiy sarf tezligiga tayaning.</div>}
      {w !== null && w >= 50 && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900"><b>Bashoratni ehtiyot bilan o'qing.</b> Model xatoligi WAPE = {fmtNum(w, 1)}% (MAE {fmtNum(f.mae, 1)} m³), bias {fmtNum(f.bias, 0)}% — ya'ni bashorat haqiqiy sotuvdan tizimli ravishda {f.bias < 0 ? "PAST" : "YUQORI"}. Bu raqamlarni yo'nalish sifatida ishlating; buyurtma hajmini to'g'ridan-to'g'ri ularga bog'lamang — kritik xomashyo uchun qoldiq + haqiqiy sarf tezligiga tayaning.</div>}

      <Panel id="bashorat" title="Bashorat vs haqiqiy sotuv" info={`Kunlik sotuv, m³. Uzluksiz — tarix (30 kun), uzuq — bashorat (14 kun). Model: chiziqli trend × hafta kuni indeksi (yakshanba — dam olish), ${f.histDays} kunlik tarixda (60 kungacha, tizimga o'tilgan sanadan) o'qitilgan, oxirgi 14 kunda tekshirilgan.`}>
        {!f.enough && <Note>{short} — grafikda faqat tarix.</Note>}
        <LineChart labels={f.labels} series={[{ name: "Haqiqiy", values: f.histVals, color: "#ffa800" }, { name: "Bashorat", values: f.fcVals, color: "#0d78ff", dashed: true }]} formatValue={(v) => `${qty(v)} m³`} labelEvery={4} height={220} />
        <Why label="Model qanday ishlaydi?"><p>1. Har hafta kuni uchun mavsumiylik indeksi hisoblanadi (masalan, dushanba o'rtachadan {fmtNum(f.weekday[1].value, 0)}%).</p><p>2. Mavsumiylikdan tozalangan qatorga chiziqli trend o'tkaziladi.</p><p>3. Kelajak kun = trend × shu kunning indeksi.</p><p>Aniqlik: WAPE = Σ|xato| / Σ haqiqiy. Bias manfiy bo'lsa model kam baholaydi.</p></Why>
      </Panel>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Panel title="Zaxira zonalari" info="14 kunlik bashorat asosida: xomashyo necha kunga yetadi.">
          {f.enough ? <><div className="grid grid-cols-3 gap-2 text-center"><div className="rounded-lg bg-red-50 py-3"><div className="text-2xl font-bold tabular text-red-700">{f.zones.critical}</div><div className="text-xs text-slate-500">&lt;{f.warnDays} kun</div></div><div className="rounded-lg bg-amber-50 py-3"><div className="text-2xl font-bold tabular text-amber-700">{f.zones.mid}</div><div className="text-xs text-slate-500">{f.warnDays}–{f.warnDays * 2} kun</div></div><div className="rounded-lg bg-emerald-50 py-3"><div className="text-2xl font-bold tabular text-emerald-700">{f.zones.ok}</div><div className="text-xs text-slate-500">{f.warnDays * 2}+ kun</div></div></div>
          <div className="mt-4"><div className="mb-1.5 text-xs font-medium text-slate-500">Hafta kuni indeksi (100 = o'rtacha)</div><BarChart data={f.weekday} tone="violet" formatValue={(v) => `${fmtNum(v, 0)}%`} height={90} /></div></> : <Note>{short}</Note>}
        </Panel>
        <Panel className="xl:col-span-2" title={<span id="stockout">Inventory Forecast — 14 kun</span>} info="Qaysi xomashyo qachon tugaydi va qancha buyurtma qilish kerak. Ehtiyoj = 14 kunlik m³ bashorati × so'nggi 30 kun marka aralashmasi × retsept." padded={false}>
          <Table className="rounded-none border-0 shadow-none">
            <thead><tr><Th>Xomashyo</Th><Th right>Qoldiq</Th><Th right>14 kun ehtiyoj</Th><Th right>Sarf/kun (bash.)</Th><Th right>Yetadi</Th><Th right>Tugash sanasi</Th><Th right>Buyurtma</Th><Th>Zona</Th></tr></thead>
            <tbody>{f.matForecast.length === 0 && <Empty text="Xomashyo yo'q" />}{f.matForecast.slice(0, 20).map((m) => { const z = m.daysLeft === null ? "Ma'lumot yo'q" : m.daysLeft < f.warnDays ? "Kritik" : m.daysLeft < f.warnDays * 2 ? "Xavfli" : "Yaxshi"; return <Tr key={m.id}><Td>{m.name} <span className="text-xs text-slate-400">{m.unit}</span></Td><Td right>{fmtNum(m.balance, 0)}</Td><Td right>{m.need ? fmtNum(m.need, 0) : "—"}</Td><Td right className="text-slate-500">{m.perDayFc ? fmtNum(m.perDayFc, 1) : "—"}</Td><Td right className={cn("font-semibold", z === "Kritik" && "text-red-600", z === "Xavfli" && "text-amber-600")}>{m.daysLeft === null ? "—" : `${fmtNum(Math.min(999, m.daysLeft), 0)} kun`}</Td><Td right className="text-slate-500">{m.runsOut ? fmtDate(m.runsOut) : "—"}</Td><Td right className={m.orderQty > 0 ? "font-semibold" : "text-slate-400"}>{m.orderQty > 0 ? `${fmtNum(m.orderQty, 0)} ${m.unit}` : "—"}</Td><Td><Tag>{z}</Tag></Td></Tr>; })}</tbody>
          </Table>
          {critical.length > 0 && <div className="border-t border-slate-100 px-5 py-3"><Action href="/receipts/new">{critical.length} ta xomashyoni BUGUN buyurtma qiling: {critical.map((m) => m.name).join(", ")}</Action></div>}
        </Panel>
      </div>

      <Panel title="Tahlil modellari" info="Tizimdagi tahlil modellari va ularning holati. Holat — ma'lumot yetarliligi bo'yicha; har model sahifa ochilganda qayta hisoblanadi." padded={false}>
        <div className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-4 md:divide-x md:divide-y-0 text-[13px]">
          {[
            { name: "Talab bashorati", href: "#bashorat", ok: f.enough, type: "Trend × mavsumiylik", trained: fmtDate(f.modelTrained), retrain: "Har sahifa ochilganda", metrics: w === null ? [["MAE", "—"], ["WAPE", "—"], ["Bias", "—"]] : [["MAE", `${fmtNum(f.mae, 1)} m³`], ["WAPE", `${fmtNum(w, 1)}%`], ["Bias", `${fmtNum(f.bias, 0)}%`]] },
            { name: "Anomaliyalar", href: "/bi-tahlil/ml/anomaliyalar", ok: true, type: `Qoidalar (${a.patterns.length} ta qolip) + σ-chetlanish`, trained: "jonli", retrain: `Oxirgi ${days} kun`, metrics: [["Anomaliyalar", String(a.cards.total)], ["Yuqori", String(a.cards.high)], ["Qoliplar", String(a.patterns.length)]] },
            { name: "Churn / RFM", href: "/bi-tahlil/ml/churn", ok: true, type: "Recency-Frequency-Monetary ballari", trained: "jonli", retrain: "Har sahifa ochilganda", metrics: [["Manba", "Mijozlar bo'limi"]] },
            { name: "Klasterlar", href: "/bi-tahlil/ml/klasterlar", ok: true, type: "Mijoz va mahsulot guruhlari", trained: "jonli", retrain: "Har sahifa ochilganda", metrics: [["Manba", "Sotuvlar"]] },
          ].map((m) => <div key={m.name} className="p-4"><div className="flex items-center justify-between"><Link href={m.href} className="font-semibold hover:text-brand-700 hover:underline">{m.name}</Link>{m.ok ? <Badge color="green" dot>ishlaydi</Badge> : <Badge color="amber" dot>ma&apos;lumot kam</Badge>}</div><div className="mt-2 space-y-1 text-xs text-slate-600"><div className="flex justify-between"><span className="text-slate-400">Turi</span><span>{m.type}</span></div><div className="flex justify-between"><span className="text-slate-400">Oxirgi hisob</span><span>{m.trained}</span></div><div className="flex justify-between"><span className="text-slate-400">Yangilanish</span><span>{m.retrain}</span></div>{m.metrics.map(([k, v]) => <div key={k} className="flex justify-between"><span className="text-slate-400">{k}</span><span className="font-medium text-slate-800">{v}</span></div>)}</div></div>)}
        </div>
      </Panel>

      <Insight title="XULOSA">{f.enough ? <>Keyingi 7 kunda ≈ {fmtNum(f.next7, 1)} m³ ({moneyShort(f.next7Revenue)} so'm) sotuv kutilmoqda. {f.zones.critical ? `${f.zones.critical} ta xomashyo ${f.warnDays} kun ichida tugaydi — bugun buyurtma bering.` : `Xomashyo zaxirasi ${f.warnDays} kunga yetarli.`}</> : `Bashorat: ${short}.`} {a.cards.high ? `${a.cards.high} ta yuqori xavfli anomaliya birma-bir tekshirishni talab qiladi.` : "Yuqori xavfli anomaliya yo'q."}</Insight>
    </div>
  );
}
