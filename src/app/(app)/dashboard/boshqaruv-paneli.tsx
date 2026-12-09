import type { Panel } from "@/lib/fin-report/panel";
import { fmtNum, moneyShort, pct } from "@/lib/format";
import { Table, Td, Th, Tr } from "@/components/ui";
import { niceStep } from "@/components/ui/charts";
import { cn } from "@/lib/utils";

/**
 * «INSOF MCHJ — BOSHQARUV PANELI» bloklari («Insof 2026» → Dashboard) — atamalar va ustunlar jadvaldagidek.
 * Ma'lumot — `lib/fin-report/panel.ts`. Server komponenti; direktor «Bugun» tabi va ish boshqaruvchi bosh sahifasi.
 */
const n0 = (v: number | null | undefined) => (v === null || v === undefined || Math.abs(v) < 0.005 ? "–" : fmtNum(v));
const n1 = (v: number) => (Math.abs(v) < 0.0005 ? "–" : fmtNum(v, 1));
const neg = (v: number) => (v < 0 ? "text-red-600" : undefined);

function Block({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    // Ustun sarlavhalari jadvaldagidek ikki qatorga o'tadi — 8 ustunli bloklar sahifa eniga sig'adi
    // Ustun sarlavhalari — sariq fonda, kattaroq (direktor iltimosi, 2026-12-09)
    <section className={cn("min-w-0 [&_th]:whitespace-normal [&_th]:align-bottom [&_th]:border-amber-200 [&_th]:bg-amber-100 [&_th]:text-[14px] [&_th]:text-slate-800", className)}>
      <h3 className="mb-2 rounded-lg bg-slate-900 px-3.5 py-2 text-[15px] font-bold uppercase tracking-[0.06em] text-white">{title}</h3>
      {children}
    </section>
  );
}

const TotalTr = ({ children }: { children: React.ReactNode }) => <tr className="bg-slate-50 font-bold text-slate-900 [&>td]:border-t [&>td]:border-slate-200 [&>td]:px-4 [&>td]:py-2.5 [&>td:not(:first-child)]:whitespace-nowrap">{children}</tr>;

/**
 * Har hisob qatori o'zi tekshiriladi (Sarvar rejasi 3-bosqich): oy boshi + oy kirim − oy chiqim + o'tkazma kirdi − o'tkazma chiqdi
 * = hozirgi qoldiq. Ichki o'tkazmalar (hisobdan hisobga, naqd yechish, inkassa) kirim/chiqimga — oborotga — kirmaydi.
 */
export function PulQoldiqlari({ p }: { p: Panel }) {
  const t = p.accounts.reduce((s, a) => ({ open: s.open + a.open, inToday: s.inToday + a.inToday, outToday: s.outToday + a.outToday, inMonth: s.inMonth + a.inMonth, outMonth: s.outMonth + a.outMonth, trInMonth: s.trInMonth + a.trInMonth, trOutMonth: s.trOutMonth + a.trOutMonth, balance: s.balance + a.balance }), { open: 0, inToday: 0, outToday: 0, inMonth: 0, outMonth: 0, trInMonth: 0, trOutMonth: 0, balance: 0 });
  return (
    <Block title="Pul qoldiqlari (kassa va bank hisoblari)" className="[&_td:first-child]:whitespace-nowrap">
      <Table>
        <thead><tr><Th>Hisob</Th><Th right>Oy boshi</Th><Th right>Bugun kirim</Th><Th right>Bugun chiqim</Th><Th right>Oy kirim</Th><Th right>Oy chiqim</Th><Th right>O&apos;tkazma kirdi (oy)</Th><Th right>O&apos;tkazma chiqdi (oy)</Th><Th right>Hozirgi qoldiq</Th></tr></thead>
        <tbody>
          {p.accounts.map((a) => (
            <Tr key={a.id}><Td>{a.name}</Td><Td right>{n0(a.open)}</Td><Td right>{n0(a.inToday)}</Td><Td right>{n0(a.outToday)}</Td><Td right>{n0(a.inMonth)}</Td><Td right>{n0(a.outMonth)}</Td><Td right className="text-slate-500">{n0(a.trInMonth)}</Td><Td right className="text-slate-500">{n0(a.trOutMonth)}</Td><Td right className={cn("font-semibold", neg(a.balance))}>{n0(a.balance)}</Td></Tr>
          ))}
          <TotalTr><td>JAMI</td><td className="text-right">{n0(t.open)}</td><td className="text-right">{n0(t.inToday)}</td><td className="text-right">{n0(t.outToday)}</td><td className="text-right">{n0(t.inMonth)}</td><td className="text-right">{n0(t.outMonth)}</td><td className="text-right">{n0(t.trInMonth)}</td><td className="text-right">{n0(t.trOutMonth)}</td><td className="text-right">{n0(t.balance)}</td></TotalTr>
        </tbody>
      </Table>
      <p className="mt-1.5 px-1 text-[12px] italic text-slate-500">
        Har qator: oy boshi + oy kirim − oy chiqim + o&apos;tkazma kirdi − o&apos;tkazma chiqdi = hozirgi qoldiq. Ichki o&apos;tkazmalar (hisobdan hisobga, naqd yechish, inkassa) oborotga kirmaydi; bugun: kirdi {n0(p.transfers.inToday)}, chiqdi {n0(p.transfers.outToday)}.
      </p>
    </Block>
  );
}

export function SotuvBlock({ p }: { p: Panel }) {
  const t = p.salesTotal;
  return (
    <Block title="Sotuv (Realizatsiya, QQS bilan)">
      <Table>
        <thead><tr><Th>Guruh</Th><Th right>Bugun miqdor</Th><Th right>Bugun summa</Th><Th right>Oy miqdor</Th><Th right>Oy summa</Th><Th right>Oy ulushi</Th><Th right>O&apos;rtacha narx (oy)</Th></tr></thead>
        <tbody>
          {p.sales.length === 0 && <tr><td colSpan={7} className="px-4 py-3 text-sm text-slate-500">Oy boshidan yetkazilgan sotuv yo&apos;q</td></tr>}
          {p.sales.map((s) => (
            <Tr key={s.group}><Td>{s.group}</Td><Td right>{n1(s.qtyToday)}</Td><Td right>{n0(s.sumToday)}</Td><Td right>{n1(s.qtyMonth)}</Td><Td right>{n0(s.sumMonth)}</Td><Td right>{pct(s.share)}</Td><Td right>{n0(s.avgPrice)}</Td></Tr>
          ))}
          <TotalTr><td>JAMI</td><td className="text-right">{n1(t.qtyToday)}</td><td className="text-right">{n0(t.sumToday)}</td><td className="text-right">{n1(t.qtyMonth)}</td><td className="text-right">{n0(t.sumMonth)}</td><td className="text-right">{t.sumMonth ? pct(100) : "–"}</td><td /></TotalTr>
          <tr className="text-[13px] italic text-slate-500 [&>td]:border-t [&>td]:border-slate-100 [&>td]:px-4 [&>td]:py-2">
            <td colSpan={2}>Naqd sotuv / «Naqd» kassaga tushum (oy, faqat naqd hisob)</td>
            <td className="text-right">{n0(p.cashSales.sales)}</td><td /><td className="text-right">{n0(p.cashSales.cashIn)}</td><td className="text-right">Farq:</td>
            <td className={cn("text-right font-semibold not-italic", p.cashSales.diff > 0 ? "text-red-600" : "text-slate-700")}>{n0(p.cashSales.diff)}</td>
          </tr>
        </tbody>
      </Table>
    </Block>
  );
}

export function IshlabChiqarishBlock({ p }: { p: Panel }) {
  const t = p.productionTotal;
  return (
    <Block title="Ishlab chiqarish va tayyor mahsulot ombori">
      <Table>
        <thead><tr><Th>Guruh</Th><Th right>Bugun ishlab chiq.</Th><Th right>Oy ishlab chiq.</Th><Th right>Oy boshi qoldiq</Th><Th right>Oy jo&apos;natildi</Th><Th right>Qoldiq soni</Th><Th right>Qoldiq (tannarxda)</Th><Th right>Qoldiq (sotuv narxida)</Th></tr></thead>
        <tbody>
          {p.production.map((r) => (
            <Tr key={r.group}>
              <Td>{r.group}</Td><Td right>{n1(r.producedToday)}</Td><Td right>{n1(r.producedMonth)}</Td><Td right>{n1(r.openQty)}</Td><Td right>{n1(r.shippedMonth)}</Td><Td right className="font-semibold">{n1(r.qty)}</Td>
              <Td right>{n0(r.valueCost)}{r.noCostQty > 0 && <div className="text-[11px] font-normal text-amber-700">{n1(r.noCostQty)} dona tannarxsiz</div>}</Td>
              <Td right>{n0(r.valuePrice)}{r.noPriceQty > 0 && <div className="text-[11px] font-normal text-amber-700">{n1(r.noPriceQty)} dona narxsiz</div>}{r.priceFromSales > 0 && <div className="text-[11px] font-normal text-slate-500">{n1(r.priceFromSales)} dona — oy sotuv narxida</div>}</Td>
            </Tr>
          ))}
          <Tr><Td>Beton, m3 (sotilgani = ishlab chiqarilgani)</Td><Td right>{n1(p.concrete.today)}</Td><Td right>{n1(p.concrete.month)}</Td><Td right>–</Td><Td right>{n1(p.concrete.month)}</Td><Td right>–</Td><Td right>–</Td><Td right>–</Td></Tr>
          <TotalTr><td>JAMI buyumlar (dona, betonsiz)</td><td className="text-right">{n1(t.producedToday)}</td><td className="text-right">{n1(t.producedMonth)}</td><td className="text-right">{n1(t.openQty)}</td><td className="text-right">{n1(t.shippedMonth)}</td><td className="text-right">{n1(t.qty)}</td><td className="text-right">{n0(t.valueCost)}</td><td className="text-right">{n0(t.valuePrice)}</td></TotalTr>
        </tbody>
      </Table>
    </Block>
  );
}

export function XomAshyoBlock({ p }: { p: Panel }) {
  return (
    <Block title="Xom-ashyo skladi">
      <Table>
        <thead><tr><Th>Material</Th><Th right>Oy boshi</Th><Th right>Keldi</Th><Th right>Sarflandi</Th><Th right>Qoldiq</Th><Th right>Narx</Th><Th right>Qoldiq summasi</Th><Th right>Normadan farq</Th></tr></thead>
        <tbody>
          {p.materials.length === 0 && <tr><td colSpan={8} className="px-4 py-3 text-sm text-slate-500">Retseptdagi xom-ashyo bo&apos;yicha harakat yo&apos;q</td></tr>}
          {p.materials.map((m) => (
            <Tr key={m.id}>
              <Td>{m.name} <span className="text-[12px] font-normal text-slate-400">{m.unit}</span></Td>
              <Td right>{n1(m.open)}</Td><Td right>{n1(m.received)}</Td><Td right>{n1(m.consumed)}</Td><Td right className={cn("font-semibold", neg(m.balance))}>{n1(m.balance)}</Td>
              <Td right>{n0(m.price)}</Td><Td right>{n0(m.value)}</Td>
              <Td right className={m.normDevPct !== null && m.normDevPct > 0 ? "text-red-600" : undefined}>{m.normDevPct === null ? "–" : pct(m.normDevPct)}</Td>
            </Tr>
          ))}
          <TotalTr><td>Jami xom-ashyo qoldig&apos;i</td><td className="text-right">{n0(p.materialsTotal.open)}</td><td /><td /><td /><td /><td className="text-right">{n0(p.materialsTotal.balance)}</td><td /></TotalTr>
          <tr className="text-[13px] italic text-slate-500 [&>td]:border-t [&>td]:border-slate-100 [&>td]:px-4 [&>td]:py-2"><td colSpan={6}>Zapchast va boshqa tovarlar kirimi (Ombor, oy)</td><td className="text-right">{n0(p.spareParts)}</td><td /></tr>
        </tbody>
      </Table>
    </Block>
  );
}

export function QarzlarBlock({ p }: { p: Panel }) {
  const d = p.debts;
  const rowsD: [string, [number, number]][] = [["Mijozlar (naqd)", d.cashCustomers], ["Mijozlar (perechisleniye)", d.bankCustomers], ["Ta'minotchilar va bank kreditlari", d.suppliers]];
  return (
    <Block title="Qarzlar: haqdorlik va qarzdorlik">
      <Table>
        <thead><tr><Th>Kim bilan</Th><Th right>Bizga qarz (haqdorlik)</Th><Th right>Bizning qarzimiz</Th><Th right>Sof (+ bizga, − bizdan)</Th></tr></thead>
        <tbody>
          {rowsD.map(([k, v]) => <Tr key={k}><Td>{k}</Td><Td right>{n0(v[0])}</Td><Td right>{n0(v[1])}</Td><Td right className={neg(v[0] - v[1])}>{n0(v[0] - v[1])}</Td></Tr>)}
          <TotalTr><td>JAMI</td><td className="text-right">{n0(d.total[0])}</td><td className="text-right">{n0(d.total[1])}</td><td className={cn("text-right", neg(d.total[0] - d.total[1]))}>{n0(d.total[0] - d.total[1])}</td></TotalTr>
          <tr className="text-[13px] italic text-slate-500 [&>td]:border-t [&>td]:border-slate-100 [&>td]:px-4 [&>td]:py-2"><td>shundan bank kreditlari</td><td /><td className="text-right">{n0(d.bankLoans)}</td><td /></tr>
        </tbody>
      </Table>
    </Block>
  );
}

export function FoydaZararBlock({ p }: { p: Panel }) {
  const x = p.pnl;
  const rowsP: [string, number, boolean?][] = [
    ["Daromad (QQSsiz)", x.income], ["Sotuv tannarxi", x.cogs], ["Yalpi foyda", x.gross], ["Operatsion foyda", x.operating],
    ["Zavod sof foydasi", x.net, true], ["Loyihalar", x.projects], ["Divident", x.dividend], ["Taqsimlanmagan foyda", x.retained, true],
  ];
  return (
    <Block title="Foyda va zarar (oy, «PNL» dan)">
      <Table>
        <thead><tr><Th>Ko&apos;rsatkich</Th><Th right>Summa</Th><Th right>Daromadga nisbatan</Th></tr></thead>
        <tbody>
          {rowsP.map(([k, v, bold]) => (
            <Tr key={k} className={bold ? "bg-slate-50 font-bold" : undefined}><Td>{k}</Td><Td right className={neg(v)}>{n0(v)}</Td><Td right className={neg(v)}>{x.income ? pct((v / x.income) * 100) : "–"}</Td></Tr>
          ))}
        </tbody>
      </Table>
    </Block>
  );
}

/**
 * «Kunlik sotuv va tushum (oy)» — jadval va ikki ustunli grafik (sotuv QQS bilan / kassaga savdo tushumi).
 * `fill` — o'ng ustunda (≥1760px) butun oy ko'rinadi, torroq ekranda 28rem dan keyin aylantiriladi.
 */
export function KunlikBlock({ p, fill }: { p: Panel; fill?: boolean }) {
  const dd = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
  return (
    <Block title="Kunlik sotuv va tushum (oy)">
      <Table maxHeight={fill ? undefined : "28rem"} className={fill ? "max-h-[28rem] overflow-y-auto min-[1760px]:max-h-none" : undefined}>
        <thead><tr><Th>Sana</Th><Th right>Sotuv (QQS bilan)</Th><Th right>Kassaga savdo tushumi</Th></tr></thead>
        <tbody>
          {p.daily.map((d) => <Tr key={d.date.toISOString()}><Td>{dd(d.date)}</Td><Td right>{n0(d.sales)}</Td><Td right>{n0(d.cashIn)}</Td></Tr>)}
        </tbody>
      </Table>
    </Block>
  );
}

/**
 * Kunlik sotuv (QQS bilan) va kassaga savdo tushumi — oy boshidan tanlangan kungacha.
 * Har kunda ikki ustun yonma-yon; tepada oy jami va kunlik o'rtacha, shtrixli chiziq — sotuvning kunlik o'rtachasi.
 * Ustun ustiga kursor olib borilsa — aniq summa.
 */
export function KunlikChart({ p, wide }: { p: Panel; wide?: boolean }) {
  // `wide` — sahifaning to'liq enida: viewBox kengroq, yozuvlar kattalashib ketmasin
  const W = wide ? 1080 : 720, H = 260, L = 58, R = 8, T = 14, B = 30;
  const days = p.daily;
  const totalSales = days.reduce((s, d) => s + d.sales, 0), totalCash = days.reduce((s, d) => s + d.cashIn, 0);
  const active = days.filter((d) => d.sales > 0).length;
  const avg = active ? totalSales / days.length : 0;
  const step = niceStep(Math.max(1, ...days.flatMap((d) => [d.sales, d.cashIn])));
  const top = step * 4;
  const slot = (W - L - R) / Math.max(1, days.length);
  const bw = Math.min(16, Math.max(3, slot * 0.36));
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const every = days.length > 20 ? 2 : 1;
  const dd = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
  const Sum = ({ label, value, color }: { label: string; value: string; color: string }) => (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[13px] text-slate-500"><span className={cn("h-2.5 w-2.5 shrink-0 rounded-sm", color)} />{label}</div>
      <div className="font-display text-[20px] font-semibold tracking-tight tabular text-slate-900">{value}</div>
    </div>
  );
  return (
    <section className="min-w-0 rounded-(--radius-card) border border-slate-200/80 bg-white p-4 shadow-(--shadow-card) sm:p-5">
      <h3 className="text-[16px] font-semibold text-slate-900">Kunlik sotuv va kassaga savdo tushumi <span className="font-normal text-slate-500">· oy boshidan</span></h3>
      <div className="mt-3 grid grid-cols-3 gap-4 border-b border-slate-100 pb-3">
        <Sum label="Sotuv (QQS bilan), oy" value={moneyShort(totalSales)} color="bg-blue-500" />
        <Sum label="Kassaga savdo tushumi, oy" value={moneyShort(totalCash)} color="bg-emerald-500" />
        <Sum label="Kunlik o'rtacha sotuv" value={moneyShort(avg)} color="bg-slate-400" />
      </div>
      {totalSales + totalCash === 0 ? <p className="py-10 text-center text-[14px] text-slate-500">Oy boshidan sotuv va kassaga savdo tushumi yo&apos;q.</p> : <>
      <div className="mt-2 overflow-x-auto"><svg viewBox={`0 0 ${W} ${H}`} width="100%" className="min-w-[600px]" role="img" aria-label="Kunlik sotuv va kassaga savdo tushumi">
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}><line x1={L} x2={W - R} y1={y(step * i)} y2={y(step * i)} className={i === 0 ? "stroke-slate-300" : "stroke-slate-100"} /><text x={L - 8} y={y(step * i) + 4} textAnchor="end" className="fill-slate-500 text-[11px]">{i === 0 ? "0" : moneyShort(step * i)}</text></g>
        ))}
        {days.map((d, i) => {
          const cx = L + i * slot + slot / 2;
          const wk = d.date.getDay() === 0;
          return (
            <g key={i}>
              {wk && <rect x={L + i * slot} y={T} width={slot} height={H - T - B} className="fill-slate-50" />}
              <rect x={L + i * slot} y={T} width={slot} height={H - T - B} fill="transparent"><title>{`${dd(d.date)}\nSotuv: ${fmtNum(d.sales)}\nKassaga: ${fmtNum(d.cashIn)}`}</title></rect>
              {d.sales > 0 && <rect x={cx - bw - 1} y={y(d.sales)} width={bw} height={H - B - y(d.sales)} rx={2} className="pointer-events-none fill-blue-500" />}
              {d.cashIn > 0 && <rect x={cx + 1} y={y(d.cashIn)} width={bw} height={H - B - y(d.cashIn)} rx={2} className="pointer-events-none fill-emerald-500" />}
              {i % every === 0 && <text x={cx} y={H - B + 17} textAnchor="middle" className={cn("text-[11px]", wk ? "fill-slate-400" : "fill-slate-600")}>{d.date.getDate()}</text>}
            </g>
          );
        })}
        {avg > 0 && <g className="pointer-events-none"><line x1={L} x2={W - R} y1={y(avg)} y2={y(avg)} className="stroke-slate-500" strokeDasharray="5 4" /><text x={W - R - 2} y={y(avg) - 5} textAnchor="end" className="fill-slate-600 text-[11px] font-medium">o&apos;rtacha {moneyShort(avg)}</text></g>}
      </svg></div>
      <p className="mt-1 text-[12px] text-slate-500">Pastda — oy kunlari ({days.length ? dd(days[0]!.date) : ""} dan), och fon — yakshanba. Ustun ustiga kursor olib boring — aniq summa.</p>
      </>}
    </section>
  );
}
