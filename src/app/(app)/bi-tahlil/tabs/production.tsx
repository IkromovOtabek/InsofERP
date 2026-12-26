import Link from "next/link";
import { Layers, Target, Factory, AlertTriangle, ShieldAlert, Wallet, Gauge, ClipboardList, Boxes } from "lucide-react";
import { productionTab } from "@/lib/bi/production";
import { type Range, type Gran, autoGran } from "@/lib/bi/core";
import { fmtNum, qty, moneyShort, date as fmtDate } from "@/lib/format";
import { fmtUnitTotals } from "@/lib/unit";
import { Table, Th, Td, Tr, Empty, Badge } from "@/components/ui";
import { HBarList, LineChart } from "@/components/ui/charts";
import { Kpi, Panel, Insight, Action, Note, Chip, ProgressBar, tabHref } from "../ui";
import type { SP } from "../page";
import { cn } from "@/lib/utils";

const pct = (v: number | null, frac = 0) => (v === null ? "—" : `${fmtNum(v, frac)}%`);
const m3 = (v: number) => `${qty(v)} m³`;

/**
 * Tahlil → Ishlab chiqarish. Faqat ishlab chiqarish (dona mahsulot, reja, brigadalar, brak, xomashyo);
 * reys / mikser / haydovchi — «Logistika tahlili»da. Ma'lumot manbalari — `lib/bi/production.ts` bosh izohida.
 */
export async function ProductionTab({ range, sp }: { range: Range; sp: SP }) {
  const gran: Gran = sp.gran === "day" || sp.gran === "week" || sp.gran === "month" ? sp.gran : autoGran(range.days);
  const d = await productionTab(range, gran);
  const k = d.kpis;
  const keep: Record<string, string> = sp.gran ? { gran: sp.gran } : {};
  const href = (path: string) => `${path}?${new URLSearchParams(tabHref(range, "operations", keep).split("?")[1]).toString()}`;

  return (
    <div className="space-y-6">
      {d.signals.length > 0 && (
        <Panel title={<span className="inline-flex items-center gap-1.5"><AlertTriangle size={15} className="text-red-500" /> Ogohlantirishlar</span>} info={`${d.signals.length} ta signal`} padded={false}>
          <ul className="divide-y divide-slate-100">{d.signals.map((s, i) => <li key={i} className="flex items-start gap-3 px-5 py-2.5 text-[13px]"><span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", s.level === "danger" ? "bg-red-500" : s.level === "warning" ? "bg-amber-500" : "bg-blue-500")} /><div className="min-w-0 flex-1"><div className="font-semibold">{s.title}</div><div className="text-xs text-slate-500">{s.text}</div></div>{s.href && <Link href={s.href} className="text-xs font-medium text-blue-600 hover:underline">Ochish →</Link>}</li>)}</ul>
        </Panel>
      )}

      {/* ── KPI ── */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Kpi label="Dona mahsulot" value={m3(k.outM3.cur)} delta={k.outM3.delta} icon={Layers} tone="brand" hint={`${k.outText} · ${fmtNum(k.perDay, 1)} m³/kun`} href="/stock" />
        <Kpi label="Reja bajarilishi" value={k.hasPlan ? pct(k.planPct) : "Reja yo'q"} icon={Target} tone={k.planPct === null ? "default" : k.planPct >= 95 ? "success" : k.planPct >= 80 ? "warning" : "danger"} hint={k.hasPlan ? `${qty(k.planFact)} / ${qty(k.planTotal)} ${k.planUnit} (davr ulushi)` : "Direktor oy rejasini kiritmagan"} href="/dashboard/hisobot" />
        <Kpi label="Brak" value={pct(d.brak.pct, 1)} icon={ShieldAlert} tone={d.brak.pct !== null && d.brak.pct >= 3 ? "danger" : "success"} hint={`${moneyShort(d.brak.sum.cur)} so'm · ${d.brak.count} ta yozuv`} href="/dashboard/brak" />
        <Kpi label="Unumdorlik" value={k.m3PerHour === null ? "—" : `${fmtNum(k.m3PerHour, 2)} m³/soat`} icon={Gauge} tone="info" hint={k.hours ? `${fmtNum(k.hours, 0)} ishchi soati` : "soat kiritilmagan"} href="/ish-haqi" />
        <Kpi label="Sdelka fondi" value={`${moneyShort(k.fund)}`} icon={Wallet} hint={k.fundPerM3 ? `1 m³ ga ${moneyShort(k.fundPerM3)} so'm` : "—"} href="/brigades?tab=oylik" />
        <Kpi label="Xomashyo: fakt − norma" value={k.material.plan || k.material.fact ? `${k.material.diff > 0 ? "+" : ""}${moneyShort(k.material.diff)}` : "—"} icon={Boxes} tone={k.material.pct !== null && k.material.pct > 5 ? "warning" : "default"} hint={k.material.pct !== null ? `${k.material.pct > 0 ? "+" : ""}${fmtNum(k.material.pct, 1)}% normaga nisbatan` : "norma yo'q"} href={href("/bi-tahlil/ishlab-chiqarish/plan-fakt")} />
        <Kpi label="Muddati o'tgan topshiriq" value={String(d.tasks.late)} icon={ClipboardList} tone={d.tasks.late ? "danger" : "success"} hint={`${d.tasks.open} ta ochiq · ${d.tasks.unassigned} zayavka taqsimlanmagan`} href="/tasks" />
      </div>
      {k.noVolume > 0 && <Note>{k.noVolume} ta mahsulotning 1 birlik hajmi kiritilmagan — m³ jamlarga kirmaydi (Mahsulotlar → «1 birlik, m³»).</Note>}

      {/* ── Dinamika ── */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Panel className="xl:col-span-2" title="Ishlab chiqarish va brak dinamikasi" info="Dona mahsulot (m³ ekvivalent, brigada «Bajarildi» qaydi va «Tayyor mahsulot qo'shish») va brak (m³). Beton bu grafikka kirmaydi." action={<div className="flex gap-1">{(["day", "week", "month"] as const).map((g) => <Chip key={g} active={gran === g} href={tabHref(range, "operations", { gran: g })}>{{ day: "Kunlik", week: "Haftalik", month: "Oylik" }[g]}</Chip>)}</div>}>
          <LineChart labels={d.dyn.pieces.map((x) => x.label)} series={[{ name: "Ishlab chiqarildi", values: d.dyn.pieces.map((x) => x.value), color: "#ffa800" }, { name: "Brak", values: d.dyn.defects.map((x) => x.value), color: "#fa1636" }]} formatValue={(v) => m3(v)} labelEvery={Math.max(1, Math.ceil(d.dyn.pieces.length / 12))} height={200} />
        </Panel>
        <Panel title="Beton (RBU)" info="Zames hajmi. Avtomatik zames reys yuklanganda yoki reyssiz sotuvda yoziladi — jo'natilgan hajmni takrorlaydi; mustaqil ishlab chiqarish ko'rsatkichi faqat qo'lda yozilgan zames. Yetkazish — Logistika tahlilida.">
          <div className="text-2xl font-semibold tabular">{m3(k.concrete.cur)}</div>
          <div className="mt-1 text-xs text-slate-500">oldingi davr: {m3(k.concrete.prev)}</div>
          <div className="mt-4 space-y-2 text-[13px]">
            <div className="flex justify-between"><span>Qo&apos;lda zames</span><span className="tabular font-medium">{m3(k.concreteManual)}</span></div>
            <div className="flex justify-between"><span>Avtomatik (reys / sotuv)</span><span className="tabular font-medium">{m3(k.concreteAuto)}</span></div>
          </div>
          <div className="mt-4 flex flex-col gap-1.5"><Action href="/production">Zameslar</Action><Action href="/bi-tahlil/logistika">Logistika tahlili</Action></div>
        </Panel>
      </div>

      {/* ── Mahsulot × reja ── */}
      <Panel title="Mahsulot bo'yicha: fakt, reja, brak" info="Fakt — davrda ishlab chiqarilgani: brigada topshirig'i va «Tayyor mahsulot qo'shish». Reja — direktor kiritgan oy rejasi × davrga tushgan ish kunlari ulushi (yakshanbasiz). Brak % — brak ÷ (fakt + brak)." padded={false}>
        <Table className="rounded-none border-0 shadow-none">
          <thead><tr><Th>Mahsulot</Th><Th right>Fakt</Th><Th right>m³</Th><Th right>Oldingi</Th><Th right>Reja</Th><Th className="w-40">Bajarilishi</Th><Th right>Brak</Th><Th right>Brak %</Th><Th right>Brak, so&apos;m</Th></tr></thead>
          <tbody>
            {d.products.length === 0 && <Empty text="Davrda dona mahsulot ishlab chiqarilmagan" icon={Factory} />}
            {d.products.map((p) => (
              <Tr key={p.id}>
                <Td><Link href={`/stock/products/${p.id}`} className="hover:underline">{p.name}</Link></Td>
                <Td right>{qty(p.qty)} {p.unit}</Td>
                <Td right>{p.m3 === null ? <span className="text-slate-400">hajmsiz</span> : `${p.approx ? "≈" : ""}${qty(p.m3)}`}</Td>
                <Td right className="text-slate-500">{qty(p.prev)}</Td>
                <Td right>{p.plan === null ? <span className="text-slate-400">—</span> : qty(p.plan)}</Td>
                <Td>{p.planPct === null ? <span className="text-xs text-slate-400">reja yo&apos;q</span> : <div><div className="text-xs tabular">{fmtNum(p.planPct, 0)}%</div><ProgressBar value={Math.min(p.planPct, 100)} max={100} tone={p.planPct >= 95 ? "success" : p.planPct >= 80 ? "warning" : "danger"} /></div>}</Td>
                <Td right>{p.defect ? qty(p.defect) : "—"}</Td>
                <Td right className={p.defectPct !== null && p.defectPct >= 3 ? "font-semibold text-red-600" : ""}>{pct(p.defectPct, 1)}</Td>
                <Td right>{p.defectSum ? moneyShort(p.defectSum) : "—"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      {/* ── Brigadalar ── */}
      <Panel title="Brigadalar samaradorligi" info="Bajardi va sdelka fondi — TaskProgress × sdelka narxi (Brigadalar → «Oylik» bilan bir formula). m³/soat — ishchi soati kiritilgan brigadalarda. O'z vaqtida — muddati shu davrga tushgan topshiriqlardan oxirgi qayd muddatgacha bo'lganlari. Ochiq / kechikkan — hozirgi holat." padded={false}>
        <Table className="rounded-none border-0 shadow-none">
          <thead><tr><Th>Brigada</Th><Th>Bajardi</Th><Th right>m³</Th><Th right>Soat</Th><Th right>m³/soat</Th><Th right>Fond</Th><Th right>1 m³ ga</Th><Th right>Brak %</Th><Th right>Brak, so&apos;m</Th><Th right>O&apos;z vaqtida</Th><Th right>Turib qoldi</Th><Th right>Ochiq / kechikkan</Th></tr></thead>
          <tbody>
            {d.brigades.length === 0 && <Empty text="Brigada yo'q" />}
            {d.brigades.map((b) => (
              <Tr key={b.id}>
                <Td>{b.name}{b.leader && <div className="text-xs text-slate-400">{b.leader}</div>}</Td>
                <Td className="text-xs">{b.output}</Td>
                <Td right>{qty(b.m3)}</Td>
                <Td right>{b.hours ? fmtNum(b.hours, 0) : <span className="text-slate-400">—</span>}</Td>
                <Td right>{b.m3PerHour === null ? "—" : fmtNum(b.m3PerHour, 2)}</Td>
                <Td right>{b.fund ? moneyShort(b.fund) : "—"}</Td>
                <Td right>{b.perM3 ? moneyShort(b.perM3) : "—"}</Td>
                <Td right className={b.defectPct !== null && b.defectPct >= 3 ? "font-semibold text-red-600" : ""}>{pct(b.defectPct, 1)}</Td>
                <Td right>{b.defectSum ? moneyShort(b.defectSum) : "—"}</Td>
                <Td right className={b.onTimePct !== null && b.onTimePct < 80 ? "text-amber-600" : ""}>{b.due ? `${pct(b.onTimePct)} (${b.due})` : "—"}</Td>
                <Td right>{b.downtime ? `${fmtNum(b.downtime / 60, 1)} soat` : b.issues ? `${b.issues} muammo` : "—"}</Td>
                <Td right>{b.open}{b.late ? <span className="ml-1 font-semibold text-red-600">/ {b.late}</span> : ""}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      {/* ── Brak va sabablar ── */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Panel title="Brak sabablari" info="Summa — yozilganda miqdor × sotuv narxi (tannarx emas). Brigadasiz brak hech kimdan ushlanmaydi." action={<Link href="/dashboard/brak" className="text-xs text-blue-600 hover:underline">Brak jurnali →</Link>}>
          {d.brak.reasons.length ? <HBarList data={d.brak.reasons.map((x) => ({ label: x.reason, value: x.sum, hint: `${x.count} ta · ${m3(x.m3)}` }))} formatValue={(v) => moneyShort(v)} tone="danger" /> : <Note>Davrda brak yozilmagan.</Note>}
          {d.brak.noBrigade > 0 && <div className="mt-3 text-xs text-amber-700">Brigadasiz brak: {moneyShort(d.brak.noBrigade)} so&apos;m — hech kimdan ushlanmaydi.</div>}
        </Panel>
        <Panel title="Orqada qolish sabablari" info="Kunlik hisobotdagi «Sababi» ustuni (har kunning oxirgi qayd etilgan nusxasi)." padded={false} action={<Link href="/dashboard/hisobot" className="text-xs text-blue-600 hover:underline">Kunlik hisobot →</Link>}>
          {d.reasons.length ? <ul className="divide-y divide-slate-100">{d.reasons.map((x, i) => <li key={i} className="px-5 py-2 text-[13px]"><span className="tabular text-slate-400">{fmtDate(x.date)}</span> · <b>{x.brigade}</b>: {x.text}</li>)}</ul> : <div className="px-5 py-4"><Note>Davrda sabab yozilmagan (yoki kunlik hisobot qayd etilmagan).</Note></div>}
        </Panel>
      </div>

      {/* ── Topshiriqlar va xomashyo xavfi ── */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Panel title="Muddati o'tgan topshiriqlar" info="Hozirgi holat: muddati o'tgan, hali to'liq bajarilmagan brigada topshiriqlari." padded={false} action={<span className="text-xs">Ishlab chiqarish kerak: <b className="text-slate-800">{fmtUnitTotals(d.tasks.need) || "—"}</b></span>}>
          <Table className="rounded-none border-0 shadow-none">
            <thead><tr><Th>Topshiriq</Th><Th>Brigada</Th><Th>Mahsulot</Th><Th right>Qoldiq</Th><Th right>Kechikdi</Th></tr></thead>
            <tbody>
              {d.tasks.lateList.length === 0 && <Empty text="Muddati o'tgan topshiriq yo'q" icon={ClipboardList} />}
              {d.tasks.lateList.map((t) => <Tr key={t.id}><Td><Link href={`/orders/${t.orderId}`} prefetch={false} className="hover:underline">{t.taskNo}</Link><div className="text-xs text-slate-400">{t.customer}</div></Td><Td>{t.brigade}</Td><Td className="text-xs">{t.product}</Td><Td right>{qty(t.left)} {t.unit}</Td><Td right className="font-semibold text-red-600">{t.days} kun</Td></Tr>)}
            </tbody>
          </Table>
        </Panel>
        <Panel title="Xomashyo xavfi" info="Ishlab chiqarishga kerakli, kam qolgan xomashyo (kunlik hisobot bilan bir chegara: Sozlamalar → Limitlar)." padded={false} action={<Link href={href("/bi-tahlil/ishlab-chiqarish/plan-fakt")} className="text-xs text-blue-600 hover:underline">Plan-fakt →</Link>}>
          <Table className="rounded-none border-0 shadow-none">
            <thead><tr><Th>Xomashyo</Th><Th right>Qoldiq</Th><Th right>Yetadi</Th><Th>Holat</Th></tr></thead>
            <tbody>
              {d.materialRisk.length === 0 && <Empty text="Xavf yo'q — hammasi yetarli" icon={Boxes} />}
              {d.materialRisk.map((m) => <Tr key={m.id}><Td>{m.name}</Td><Td right>{qty(m.balance)} {m.unit}</Td><Td right>{m.days === null ? "—" : `${fmtNum(m.days, 0)} kun`}</Td><Td>{m.level === "short" ? <Badge color="red">Yetmaydi</Badge> : <Badge color="amber">Kam qoldi</Badge>}</Td></Tr>)}
            </tbody>
          </Table>
        </Panel>
      </div>

      <Insight>
        Davrda {m3(k.outM3.cur)} dona mahsulot ({k.outText}) ishlab chiqarildi{k.hasPlan && k.planPct !== null ? `, reja ${fmtNum(k.planPct, 0)}% bajarildi` : ""}.
        {d.brak.count ? ` Brak ${pct(d.brak.pct, 1)} — ${moneyShort(d.brak.sum.cur)} so'm.` : " Brak yozilmagan."}
        {d.tasks.late ? ` ${d.tasks.late} ta topshiriq muddati o'tgan.` : " Muddati o'tgan topshiriq yo'q."}
        {k.fundPerM3 ? ` Ish haqi 1 m³ ga ${moneyShort(k.fundPerM3)} so'm.` : ""}
      </Insight>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Action href="/production/umumiy">Ishlab chiqarish — umumiy</Action>
        <Action href={href("/bi-tahlil/moliya/tannarx")}>Tannarx hisobi</Action>
        <Action href={href("/bi-tahlil/moliya/mahsulot-foydasi")}>Mahsulot foydasi</Action>
      </div>
    </div>
  );
}
