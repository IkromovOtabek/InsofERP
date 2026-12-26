import Link from "next/link";
import { Droplets, Fuel, Gauge, PackageOpen, Truck, Wallet, Warehouse } from "lucide-react";
import { fuelHolderDrill, fuelPayments, logiSpend, partHolderDrill, purposeDrill, type FuelFlow, type Purpose } from "@/lib/logi-spend";
import { fuelUnit } from "@/lib/driver-trip-pay";
import { FUEL_TYPE } from "@/lib/logistics";
import { stockIssueDrill } from "@/lib/stock-drill";
import { shortName } from "@/lib/hr-docs";
import { unitShort } from "@/lib/unit";
import type { Drill } from "@/lib/drill";
import { fmtNum, money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Card, CardHeader, Empty, Section, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { PlateText } from "@/components/ui/plate";
import { DRILL_LINK, DrillPanel } from "@/components/drill-panel";
import type { DayRange } from "@/app/(app)/bi-tahlil/month-bar";

type Step = Exclude<keyof FuelFlow, "kind" | "price">;
const n = (v: number) => fmtNum(v, 0);
const litr = (q: number, unit: string) => `${fmtNum(q, Math.abs(q) < 100 ? 1 : 0)} ${unit}`;
const Dash = () => <span className="text-slate-300">—</span>;

/** Puli (tepada) va miqdori (pastida); `note` — varaq bilan farqi. */
const Amount = ({ q, price, unit, note }: { q: number; price: number; unit: string; note?: string | null }) => (
  <Td right className={cn("tabular", q < -0.05 && "text-red-600")}>
    {Math.abs(q) < 0.05 ? <Dash /> : <><div className="font-medium">{n(q * price)}</div><div className="text-xs text-slate-500">{litr(q, unit)}</div></>}
    {note && <div className="text-xs text-amber-700">{note}</div>}
  </Td>
);

/**
 * Logistika moliya → «Xarajat nimaga ketdi»: kassadan to'langan xarajat nimalarga ketgani, unga qancha yoqilg'i va zapchast
 * olingani, kimga berilgani, kim qancha ishlatgani va kimda qancha turgani (`lib/logi-spend.ts`). Skladdan berilgani xarajatga
 * qo'shilmaydi. Har qator bosilsa — yozuvlari (`?nima`, `?kim`, `?mol`, `?zap`), davr saqlanadi.
 */
export async function SpendBreakdown({ base, period, sp, can }: {
  base: string; period: DayRange; sp: Record<string, string | undefined>; can: { cash: boolean; receipts: boolean };
}) {
  const s = await logiSpend(period.from, period.to);
  const keep = { tab: "xarajat", davr: sp.davr, dan: sp.dan, gacha: sp.gacha, oy: sp.oy };
  const href = (extra: Record<string, string> = {}) =>
    `${base}?${new URLSearchParams(Object.entries({ ...keep, ...extra }).filter((kv): kv is [string, string] => !!kv[1]))}`;
  const who = (key: string) => (s.drivers.get(key) ?? []).map(shortName).join(", ") || null;
  const { flows, holders } = s.fuel;
  const price = new Map(flows.map((f) => [f.kind, f.price]));
  const sum = (k: Step) => flows.reduce((a, f) => a + f[k] * f.price, 0);
  const text = (k: Step) => flows.filter((f) => Math.abs(f[k]) >= 0.5).map((f) => `${n(f[k])} ${fuelUnit(f.kind)} ${FUEL_TYPE[f.kind].toLowerCase()}`).join(" · ");
  const bought = sum("bought"), owed = bought - s.fuel.paid;
  /** Yozuvlar soni: to'lovlar; yoqilg'ida shu davrda to'lov bo'lmasa — xarajatga kirgan zapravkalar. */
  const count = (p: Purpose) => {
    const pays = p.key === "yoqilgi" ? fuelPayments(p.costs).length : p.costs.length;
    return pays ? `${pays} ta to'lov` : `${p.costs.length} ta zapravka`;
  };

  // Ochilgan panel — faqat shu sahifadagi qator (ixtiyoriy id bilan sklad ma'lumoti ko'rinmasin)
  const purpose = s.purposes.find((p) => p.key === sp.nima);
  const fh = holders.find((h) => `${h.key}|${h.kind}` === sp.kim), ph = s.parts.holders.find((h) => h.key === sp.mol);
  let drill: Drill | null = null;
  if (purpose) drill = purposeDrill(purpose, period.label, { plateOf: (id) => s.plates.get(id) ?? null, cashHref: can.cash });
  else if (fh) drill = fuelHolderDrill(fh, period.label, who(fh.key), price.get(fh.kind) ?? 0);
  else if (ph) drill = partHolderDrill(ph, period.label, who(ph.key), (ref) => href({ zap: ref }));
  else if (sp.zap && s.parts.holders.some((h) => h.rows.some((r) => r.ref === sp.zap))) drill = await stockIssueDrill(sp.zap, { receiptHref: can.receipts });

  const Row = ({ label, k, strong }: { label: string; k: Step | Step[]; strong?: boolean }) => {
    const ks = [k].flat(), v = (f: FuelFlow) => ks.reduce((a, x) => a + f[x], 0);
    return (
      <Tr className={strong ? "bg-slate-50 font-semibold" : undefined}>
        <Td>{label}</Td>
        <Td right className={cn("tabular", !strong && "font-medium")}>{n(flows.reduce((a, f) => a + v(f) * f.price, 0))}</Td>
        {flows.map((f) => <Td key={f.kind} right className={cn("tabular", v(f) < -0.5 && "text-red-600")}>{Math.abs(v(f)) >= 0.5 ? n(v(f)) : <Dash />}</Td>)}
      </Tr>
    );
  };
  const units = [...new Set(holders.map((h) => fuelUnit(h.kind)))];
  const Total = ({ k }: { k: "opening" | "given" | "used" | "held" }) => (
    <Td right className="tabular">
      <div>{n(holders.reduce((a, h) => a + h[k] * (price.get(h.kind) ?? 0), 0))}</div>
      <div className="text-xs font-normal text-slate-500">{units.map((u) => litr(holders.filter((h) => fuelUnit(h.kind) === u).reduce((a, h) => a + h[k], 0), u)).join(" + ")}</div>
    </Td>
  );

  return (
    <div className="space-y-5">
      {drill && <DrillPanel drill={drill} closeHref={href()} />}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5 [&>*]:min-w-0">
        <StatCard label="Xarajat" value={money(s.total)} hint={Math.abs(s.total - s.cash) < 1 ? "kassadan to'langani" : `shu davrda kassadan ${n(s.cash)}`} icon={Wallet} tone="warning" />
        <StatCard label="Yoqilg'i olindi" value={money(bought)} hint={text("bought") || period.label} icon={Fuel} />
        <StatCard label="Yoqilg'i ishlatildi" value={money(sum("used"))} hint={text("used") || period.label} icon={Gauge} />
        <StatCard label="Haydovchilarda qoldi" value={money(sum("held"))} hint={text("held") || "yo'q"} icon={Truck} tone={sum("held") < 0 ? "danger" : "info"} />
        <StatCard label="Skladda qoldi" value={money(sum("stock"))} hint={text("stock") || "yo'q"} icon={Warehouse} />
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-5 [&>*]:min-w-0">
        <Card padded={false} className="xl:col-span-2">
          <div className="px-5 pt-5"><CardHeader title="Xarajat nimaga ketdi" icon={Wallet} info={<>
            <p>Xarajat — kassadan logistikaga to&apos;langan pul. Yo&apos;nalishi kassada tanlangan manbadan, umumiy manbada izohdan olinadi. Qator bosilsa — to&apos;lovlari.</p>
            <p>Yoqilg&apos;i puli mashinaga quyilgan kunlarga yoziladi (Hisob varag&apos;idagidek), shuning uchun bir necha kunlik davrda kassadan to&apos;langanidan farq qilishi mumkin.</p>
            <p>Sklad xodimi bergan yoqilg&apos;i va zapchast xarajatga qo&apos;shilmaydi: u shu pulga olingan mol.</p>
          </>} /></div>
          {s.purposes.length === 0 ? <div className="px-5 pb-5"><Empty text="Bu davrda xarajat yo'q" /></div> : (
            <Table>
              <thead><tr><Th>Nimaga</Th><Th right>Summa</Th><Th right>Ulushi</Th></tr></thead>
              <tbody>
                {s.purposes.map((p) => (
                  <Tr key={p.key}>
                    <Td>
                      <Link href={href({ nima: p.key })} scroll={false} className={cn(DRILL_LINK, "font-medium")}>{p.label}</Link>
                      <div className="text-xs text-slate-500">{count(p)}</div>
                      {p.blank.n > 0 && <div className="text-xs text-amber-700">{p.blank.n} tasi ({n(p.blank.sum)}) nimaga ketgani yozilmagan</div>}
                    </Td>
                    <Td right className="tabular font-medium">{n(p.sum)}</Td>
                    <Td right className="tabular text-slate-500">{s.total ? pct((p.sum / s.total) * 100) : "—"}</Td>
                  </Tr>
                ))}
                <Tr className="bg-slate-50 font-semibold"><Td>Jami xarajat</Td><Td right className="tabular">{n(s.total)}</Td><Td /></Tr>
              </tbody>
            </Table>
          )}
        </Card>
        <Card padded={false} className="xl:col-span-3">
          <div className="px-5 pt-5"><CardHeader title="Yoqilg'i: olingani qayerda" icon={Droplets} info={<>
            <p>Davr boshida bori va olingani = ishlatilgani + haydovchilarda turgani + skladda turgani.</p>
            <p>So&apos;mda hamma miqdor kirim narxida (QQS va dostavka bilan), shuning uchun skladdan chiqim narxidan farq qilishi mumkin.</p>
          </>} /></div>
          {flows.length === 0 ? <div className="px-5 pb-5"><Empty text="Bu davrda yoqilg'i harakati yo'q" icon={Fuel} /></div> : (
            <Table>
              <thead><tr><Th /><Th right>So&apos;m</Th>{flows.map((f) => <Th key={f.kind} right>{FUEL_TYPE[f.kind]}, {fuelUnit(f.kind)}</Th>)}</tr></thead>
              <tbody>
                <Row label="Boshida — skladda" k="stock0" />
                <Row label="Boshida — haydovchilarda" k="held0" />
                <Row label="Olindi" k="bought" />
                {flows.some((f) => f.noStock >= 0.5) && <Row label="Skladdan chiqimi yozilmagan" k="noStock" />}
                {flows.some((f) => Math.abs(f.adjust) >= 0.5) && <Row label="Inventarizatsiya farqi" k="adjust" />}
                <Row label="Jami" k={["stock0", "held0", "bought", "noStock", "adjust"]} strong />
                <Row label="Ishlatildi" k="used" />
                <Row label="Haydovchilarda turibdi" k="held" />
                <Row label="Skladda turibdi" k="stock" />
                <Row label="Jami" k={["used", "held", "stock"]} strong />
                <Tr className="text-slate-500"><Td>1 birlik narxi, so&apos;m</Td><Td />{flows.map((f) => <Td key={f.kind} right className="tabular">{n(f.price)}</Td>)}</Tr>
              </tbody>
            </Table>
          )}
          {(s.fuel.paid > 0 || bought > 0) && (
            <p className="px-5 py-3 text-sm text-slate-600">
              Yoqilg&apos;iga to&apos;landi: <b className="tabular">{money(s.fuel.paid)}</b>
              {owed >= 1000 ? <> · olinganining <b className="tabular">{money(owed)}</b> bu davrda to&apos;lanmagan</> : owed <= -1000 ? <> · olinganidan <b className="tabular">{money(-owed)}</b> ko&apos;p (oldingi qarz yoki oldindan to&apos;lov)</> : null}
            </p>
          )}
        </Card>
      </div>

      <Section title={`Yoqilg'i kimga berildi, kim ishlatdi, kimda turibdi — ${period.label}`} info={<>
        <p>Oldi — sklad chiqimidan (haydovchiga berilgani shu kuni haydagan mashinasiga), skladda yuritilmaydigan yoqilg&apos;ida — varaqdagi zapravkadan. Ishlatdi — km va soat normasi bo&apos;yicha.</p>
        <p>Normasi yo&apos;q texnika va boshqa oluvchilar olganini ishlatgan deb hisoblanadi.</p>
        <p>«Varaqqa yozilmagan» — skladdan berilgan, lekin Hisob varag&apos;iga zapravka qilib kiritilmagan; «varaqda ortiq» — aksincha.</p>
      </>}>
        {holders.length === 0 ? <Card><Empty text="Bu davrda yoqilg'i berilmagan" icon={Fuel} /></Card> : (
          <Table>
            <thead><tr><Th>Kim</Th><Th>Yoqilg&apos;i</Th><Th right>Davr boshida</Th><Th right>Oldi</Th><Th right>Ishlatdi</Th><Th right>Qo&apos;lida turibdi</Th></tr></thead>
            <tbody>
              {holders.map((h) => {
                const p = price.get(h.kind) ?? 0, u = fuelUnit(h.kind), key = `${h.key}|${h.kind}`;
                return (
                  <Tr key={key}>
                    <Td>
                      <Link href={href({ kim: key })} scroll={false} className={cn(DRILL_LINK, "font-medium")}><PlateText text={h.name} /></Link>
                      {h.blank ? <div className="text-xs text-amber-700">kimga berilgani yozilmagan</div> : who(h.key) && <div className="text-xs text-slate-500"><PlateText text={who(h.key)} /></div>}
                    </Td>
                    <Td>{FUEL_TYPE[h.kind]}</Td>
                    <Amount q={h.opening} price={p} unit={u} />
                    <Amount q={h.given} price={p} unit={u} />
                    <Amount q={h.used} price={p} unit={u} />
                    <Amount q={h.held} price={p} unit={u} note={h.unwritten >= 1 ? `${litr(h.unwritten, u)} varaqqa yozilmagan` : h.unwritten <= -1 ? `${litr(-h.unwritten, u)} varaqda ortiq` : null} />
                  </Tr>
                );
              })}
              <Tr className="bg-slate-50 font-semibold"><Td>Jami</Td><Td /><Total k="opening" /><Total k="given" /><Total k="used" /><Total k="held" /></Tr>
            </tbody>
          </Table>
        )}
      </Section>

      <div className="grid gap-5 xl:grid-cols-3 [&>*]:min-w-0">
        <Card padded={false}>
          <div className="px-5 pt-5"><CardHeader title="Moy va ehtiyot qism" icon={PackageOpen} info={<>
            <p>To&apos;landi — kassadan moy, ehtiyot qism va ta&apos;mirga. Skladga kirdi — kirim hujjatlari bo&apos;yicha. Orasidagi farq: usta haqi, to&apos;g&apos;ridan mashinaga olingan qism yoki skladga kirim qilinmagan mol.</p>
            <p>Berilgani va skladdagisi — sklad narxida; xarajatga qo&apos;shilmaydi.</p>
          </>} /></div>
          <Table>
            <tbody>
              {([["To'landi (xarajat)", s.parts.paid], ["Skladga kirdi", s.parts.received], ["Skladdan berildi", s.parts.given], ["Skladda turibdi", s.parts.stock]] as const).map(([label, v]) => (
                <Tr key={label}><Td>{label}</Td><Td right className="tabular font-medium">{Math.abs(v) >= 1 ? money(v) : <Dash />}</Td></Tr>
              ))}
            </tbody>
          </Table>
        </Card>
        <Card padded={false} className="xl:col-span-2">
          <div className="px-5 pt-5"><CardHeader title="Moy va ehtiyot qism kimga berildi" icon={Truck} description={period.label} /></div>
          {s.parts.holders.length === 0 ? <div className="px-5 pb-5"><Empty text="Bu davrda skladdan moy va ehtiyot qism berilmagan" icon={PackageOpen} /></div> : (
            <Table>
              <thead><tr><Th>Kim</Th><Th>Nima berildi</Th><Th right>So&apos;m</Th></tr></thead>
              <tbody>
                {s.parts.holders.map((h) => (
                  <Tr key={h.key}>
                    <Td>
                      <Link href={href({ mol: h.key })} scroll={false} className={cn(DRILL_LINK, "font-medium")}><PlateText text={h.name} /></Link>
                      {h.blank ? <div className="text-xs text-amber-700">kimga berilgani yozilmagan</div> : who(h.key) && <div className="text-xs text-slate-500"><PlateText text={who(h.key)} /></div>}
                    </Td>
                    <Td className="text-sm text-slate-600">{h.items.slice(0, 3).map((i) => `${i.name} ${fmtNum(i.q, 1)} ${unitShort(i.unit)}`).join(", ")}{h.items.length > 3 ? ` va yana ${h.items.length - 3} xil` : ""}</Td>
                    <Td right className="tabular font-medium">{n(h.sum)}</Td>
                  </Tr>
                ))}
                <Tr className="bg-slate-50 font-semibold"><Td>Jami</Td><Td /><Td right className="tabular">{n(s.parts.given)}</Td></Tr>
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}
