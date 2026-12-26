import Link from "next/link";
import {
  AlertTriangle, ArrowRight, Bell, Blocks, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Container, Package, PackageCheck, PackageX, Send, ShoppingBasket, Truck, Warehouse, Weight,
} from "lucide-react";
import { db } from "@/lib/db";
import { SUPPLY_COLOR, SUPPLY_LABEL, SUPPLY_OWNER } from "@/lib/supply";
import { mechanicStatus, nazoratData, nazoratPeriod, skladLogistika, type NazoratPeriod, type SkladLogistika as SkladLogistikaData, type SlLoad, type SlOrder, type SlTone } from "@/lib/sklad-logistika";
import { VEHICLE_TYPE, vehicleServiceDue } from "@/lib/logistics";
import { fleetPeriod, fmtLoad } from "@/lib/vehicle-report";
import { TRIP_STEP } from "@/lib/trips";
import { date, fmtNum, isoDate, moneyShort, opAt } from "@/lib/format";
import { unitLabel, type LoadKind } from "@/lib/unit";
import { Badge, Card, CardHeader, Empty, LinkButton, Section, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { DateRangeBar, rangeText } from "@/components/date-range-bar";
import { cn } from "@/lib/utils";

const more = (href: string, text: string) => (
  <Link href={href} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">{text} <ArrowRight size={14} /></Link>
);
const ALERT_CLS: Record<SlTone, string> = {
  danger: "border-red-200 bg-red-50/70 text-red-900",
  warning: "border-amber-200 bg-amber-50/70 text-amber-900",
  info: "border-blue-200 bg-blue-50/70 text-blue-900",
  success: "border-emerald-200 bg-emerald-50/70 text-emerald-900",
};
const q = (v: number, unit: string) => `${fmtNum(v, 2)} ${unitLabel(unit)}`;

/** Kunlik zayavka kartalari — yuk turi bo'yicha; bosilsa batafsil jadval shu turdagi zayavkalar bilan ochiladi (`?birlik=`). */
export const LOAD_CARD: Record<LoadKind, { label: string; unit: string; icon: typeof Package; tone: "info" | "brand" | "default" }> = {
  m3: { label: "Beton (kub)", unit: "m³", icon: Container, tone: "info" },
  dona: { label: "Dona mahsulot", unit: "dona", icon: Blocks, tone: "brand" },
  t: { label: "Tonna (yuk og'irligi)", unit: "t", icon: Weight, tone: "default" },
};
export const LOAD_FILTER: Record<LoadKind, string> = { m3: "beton (m³)", dona: "dona mahsulot", t: "og'irligi bor (t) yuk" };
export const isLoadKind = (v?: string): v is LoadKind => v === "m3" || v === "dona" || v === "t";
/** Kunlik zayavka holati bo'yicha filtr (`?holat=`) — «Kunlik zayavkalar» sahifasi. */
export const HOLAT = {
  jonatilgan: { label: "Jo'natilgan", test: (o: SlOrder) => o.done },
  qolgan: { label: "Qolgan", test: (o: SlOrder) => !o.done },
  muammoli: { label: "Muammoli / kechikkan", test: (o: SlOrder) => !o.done && (o.late || o.blocked || o.problem) },
  kechikkan: { label: "Oldingi kunlardan", test: (o: SlOrder) => o.overdue },
} as const;
export type Holat = keyof typeof HOLAT;
export const isHolat = (v?: string): v is Holat => !!v && v in HOLAT;
export const byLoad = (o: SlOrder, k: LoadKind) => (k === "t" ? o.tons != null : o.kinds.includes(k));

/** Filtr tanlanmaganda nazorat — bugun, xomashyo va transport — shu oy; tanlansa hammasi shu davr bo'yicha. */
export const homeRange = (p: NazoratPeriod): { from: Date; to: Date } => (p.chosen ? p : { from: new Date(p.from.getFullYear(), p.from.getMonth(), 1), to: p.to });
/** Davrning oxirgi kuni (`to` kirmaydi). */
export const lastDay = (p: { to: Date }) => new Date(p.to.getFullYear(), p.to.getMonth(), p.to.getDate() - 1);

/** Karta bosilganda ochiladigan sahifa: shu kun zayavkalari, yuk turi / holat filtri bilan. */
export function zayavkaHref(p: { day?: Date; range?: NazoratPeriod; birlik?: LoadKind | null; holat?: Holat | null }) {
  const q = new URLSearchParams();
  if (p.range) { q.set("dan", isoDate(p.range.from)); q.set("gacha", isoDate(lastDay(p.range))); }
  else if (p.day) q.set("date", isoDate(p.day));
  if (p.birlik) q.set("birlik", p.birlik);
  if (p.holat) q.set("holat", p.holat);
  const s = q.toString();
  return `/dashboard/zayavkalar${s ? `?${s}` : ""}`;
}
/** "54,5 m³ · 243 dona · ≈ 156,99 t" — kunlik yuk turlari bir qatorda. */
export function loadsText(loads: SlLoad[]) {
  const p = loads.filter((l) => l.orders).map((l) => `${l.kind === "t" && l.approx ? "≈ " : ""}${fmtNum(l.qty, l.kind === "dona" ? 0 : 2)} ${LOAD_CARD[l.kind].unit}`);
  return p.length ? p.join(" · ") : "zayavka yo'q";
}

/** «Jo'natilgan» kartasi izohi: «TTN 12 · reys 1 · 96 m³ · 40 dona». */
export function sentHint(s: SkladLogistikaData["today"]["sent"]) {
  if (!s.count) return "TTN yozilmagan, reys chiqmagan";
  return [s.ttns.length && `TTN ${s.ttns.length}`, s.trips && `TTN'siz reys ${s.trips}`, s.volume].filter(Boolean).join(" · ");
}

export function loadHint(l: SlLoad) {
  if (!l.orders) return "bu kun zayavka yo'q";
  const parts = [`${l.orders} ta zayavka`];
  if (l.extra) parts.push(`+ ${l.extra}`);
  if (l.left > 0.001) parts.push(`qoldi ${fmtNum(l.left, l.kind === "dona" ? 0 : 2)}`);
  if (l.kind === "t" && l.approx) parts.push("taxminiy");
  return parts.join(" · ");
}

/** Mexanik bosh sahifasi: hozirgi holat, bugungi va ertangi nazorat, mahsulotlar, oxirida — transportlar faoliyati. */
export async function MechanicHome({ sp = {}, base = "/dashboard" }: { sp?: { date?: string; dan?: string; gacha?: string }; base?: string }) {
  const p = nazoratPeriod(sp);
  const [path, query] = base.split("?");
  const range = homeRange(p);
  const text = rangeText(range.from, lastDay(range));
  const qs = `dan=${isoDate(range.from)}&gacha=${isoDate(lastDay(range))}`;
  return (
    <div className="space-y-6">
      <DateRangeBar base={path!} from={p.from} to={lastDay(p)} keep={Object.fromEntries(new URLSearchParams(query))} className="mb-6"
        label={p.chosen ? undefined : "Bugun · xomashyo va transport — shu oy"} />
      <HozirgiHolat range={range} text={p.chosen ? "davrda" : "shu oy"} />
      <SkladLogistika period={p} base={base} brief />
      <Transportlar period={p.chosen ? { ...range, label: text, qs } : undefined} />
    </div>
  );
}

/** Eng tepada — hozirgi holat: texnika soz / nosoz (hozir) va davrda kelgan asosiy xomashyo. */
async function HozirgiHolat({ range, text }: { range: { from: Date; to: Date }; text: string }) {
  const h = await mechanicStatus(range);
  return (
    <Section title="Hozirgi holat" className="mt-0" info={<><p>Soz va nosoz soni «Tex sozlik» varag&apos;idan, hozirgi holat — davr filtriga bog&apos;liq emas.</p><p>Xomashyo — tanlangan davrda skladga kirim qilingani (filtr tanlanmasa shu oy). Kirim odatda o&apos;sha zahoti BRU&apos;ga beriladi, shuning uchun skladdagi qoldiq 0 bo&apos;lishi mumkin. Kartani bosing — kimda qancha turgani ochiladi.</p></>}>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <StatCard label="Soz texnika" value={`${h.ok} ta`} hint={`jami ${h.ok + h.broken} ta texnika`} icon={CheckCircle2} tone="success" href="/logistika/tex-sozlik" />
        <StatCard label="Nosoz texnika" value={`${h.broken} ta`} hint={h.broken ? `${h.brokenNames.slice(0, 2).join("; ")}${h.broken > 2 ? ` va yana ${h.broken - 2} ta` : ""}` : "hammasi soz"} icon={AlertTriangle} tone={h.broken ? "danger" : "success"} href="/logistika/tex-sozlik" />
        {h.materials.map((m) => (
          <StatCard key={m.key} label={`${m.label} — ${text} keldi`} value={m.found ? m.came : "—"}
            hint={!m.found ? "skladda bunday xomashyo yo'q" : [`skladda ${m.text}`, m.last ? `oxirgi kirim ${date(m.last.date)}: ${m.last.text}` : "kirim yo'q"].filter(Boolean).join(" · ")}
            icon={Warehouse} tone={m.negative ? "danger" : "default"}
            href={`/dashboard/xomashyo?tur=${m.key}&dan=${isoDate(range.from)}&gacha=${isoDate(lastDay(range))}`} />
        ))}
      </div>
    </Section>
  );
}

type TechPeriod = { from: Date; to: Date; label: string; qs: string };

/** Transportlar jadvali — davr faoliyati (reys, yuk, xarajat, daromad, foyda). `period` berilmasa — shu oy boshidan bugungacha. */
async function Transportlar({ period }: { period?: TechPeriod }) {
  const now = new Date();
  const p = period ?? { from: new Date(now.getFullYear(), now.getMonth(), 1), to: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), label: "Shu oy", qs: "" };
  const cardHref = (id: string) => `/logistika/transport/${id}${p.qs ? `?${p.qs}` : ""}`;
  const [vehicles, stats] = await Promise.all([
    db.vehicle.findMany({ where: { isActive: true }, orderBy: [{ type: "asc" }, { plate: "asc" }], select: { id: true, plate: true, type: true, brand: true, model: true, status: true, statusNote: true } }),
    fleetPeriod(p.from, p.to),
  ]);
  const fleet = vehicles.map((v) => ({ v, x: stats.get(v.id) })).sort((a, b) => (b.x?.trips ?? 0) - (a.x?.trips ?? 0) || a.v.plate.localeCompare(b.v.plate));
  const sum = (f: (x: NonNullable<(typeof fleet)[number]["x"]>) => number) => fleet.reduce((s, r) => s + (r.x ? f(r.x) : 0), 0);
  return (
      /* ── Transportlar: raqam bosilsa — transport kartasi (xarajatlar, qayerga qatnagani, daromad, foyda) shu davr bilan ── */
      <Section id="transportlar" title={`Transportlar — ${p.label}`}
        info="Transport raqamini bosing — qanday xarajat yozilgani, qayerga necha reys qilgani, necha m³ / dona / tonna tashigani, daromad va foyda batafsil." action={more(`/logistika/transport${p.qs ? `?${p.qs}` : ""}`, "Transport ro'yxati")}>
        <Table maxHeight="60vh">
          <thead><tr><Th>Transport</Th><Th>Holat</Th><Th right>Reys / zayavka</Th><Th>Tashilgan yuk</Th><Th right>Probeg</Th><Th right>Xarajat</Th><Th right>Daromad</Th><Th right>Foyda</Th></tr></thead>
          <tbody>
            {fleet.length === 0 && <Empty text="Faol transport yo'q" icon={Truck} />}
            {fleet.map(({ v, x }) => (
              <Tr key={v.id}>
                <Td>
                  <Link href={cardHref(v.id)} className="font-semibold tabular hover:underline"><PlateNo plate={v.plate} /></Link>
                  <div className="text-xs text-slate-500">{VEHICLE_TYPE[v.type]}{v.brand ? ` · ${v.brand}${v.model ? ` ${v.model}` : ""}` : ""}</div>
                </Td>
                <Td>{v.status === "REPAIR" ? <Badge color="red">Ta&apos;mirda</Badge> : v.status === "IDLE" ? <Badge color="amber">Bekor turibdi</Badge> : <Badge color="green">Saflda</Badge>}
                  {v.status !== "ACTIVE" && v.statusNote && <div className="mt-0.5 max-w-40 truncate text-xs text-slate-500">{v.statusNote}</div>}</Td>
                <Td right className="tabular">{x?.trips ? <>{x.trips}<div className="text-xs text-slate-500">{x.orders} zayavka · {x.days} kun</div></> : "—"}</Td>
                <Td className="whitespace-nowrap text-sm tabular">{x?.trips ? fmtLoad(x.load) : "—"}</Td>
                <Td right className="tabular">{x?.km ? `${fmtNum(x.km)} km` : "—"}</Td>
                <Td right className="tabular">{x?.total ? moneyShort(x.total) : "—"}</Td>
                <Td right className="tabular">{x?.revenue ? moneyShort(x.revenue) : "—"}</Td>
                <Td right className={cn("tabular font-medium", x && x.profit < 0 ? "text-red-600" : x?.profit ? "text-emerald-700" : "")}>{x && (x.total || x.revenue) ? moneyShort(x.profit) : "—"}</Td>
              </Tr>
            ))}
            {fleet.length > 1 && (
              <tr className="bg-slate-50 font-semibold text-slate-900">
                <Td>Jami</Td><Td />
                <Td right className="tabular">{fmtNum(sum((x) => x.trips))}</Td><Td />
                <Td right className="tabular">{fmtNum(sum((x) => x.km))} km</Td>
                <Td right className="tabular">{moneyShort(sum((x) => x.total))}</Td>
                <Td right className="tabular">{moneyShort(sum((x) => x.revenue))}</Td>
                <Td right className={cn("tabular", sum((x) => x.profit) < 0 && "text-red-600")}>{moneyShort(sum((x) => x.profit))}</Td>
              </tr>
            )}
          </tbody>
        </Table>
      </Section>
  );
}

/**
 * Texnika bloki (Tahlil → Mexanik, tanlangan davr bilan): transportlar, snabjenetsga ehtiyot qism zayavkalari va texnik xizmat muddati.
 * Mexanik bosh sahifasida faqat transportlar turadi.
 */
export async function MechanicTech({ period }: { period?: TechPeriod } = {}) {
  // Texnik xizmat muddati — logistika moduli hisoblaydi (`vehicleServiceDue`), bu yerda faqat ko'rsatiladi
  // Snabjenetsga zayavkalar (texnika ehtiyoji): bo'limi «Texnika» yoki mexanik yuborgani — hali yopilmaganlari
  const [service, supply] = await Promise.all([
    vehicleServiceDue(),
    db.supplyRequest.findMany({
      where: { status: { in: ["NEW", "PRICED", "APPROVED", "FUNDED"] }, OR: [{ department: "Texnika" }, { createdBy: { role: "MECHANIC" } }] },
      orderBy: { date: "desc" }, take: 10,
      select: { id: true, date: true, createdAt: true, status: true, needBy: true, items: { select: { name: true }, orderBy: { sortOrder: "asc" } }, createdBy: { select: { fullName: true } } },
    }),
  ]);
  return (
    <>
      <Transportlar period={period} />

      {/* ── Snabjenetsga zayavka: ehtiyot qism, moy, shina — sklad kabi «Kerakli mahsulotlar» jadvali ── */}
      <Section title="Snabjenetsga zayavkalar"
        action={<div className="flex items-center gap-3">{more("/taminot", "Hammasi")}<LinkButton href="/stock/supply/new" size="sm"><ShoppingBasket size={15} /> Zayavka yuborish</LinkButton></div>}>
        <Table>
          <thead><tr><Th>Sana</Th><Th>Nima kerak</Th><Th>Kerak sana</Th><Th>Holat</Th></tr></thead>
          <tbody>
            {supply.length === 0 && <Empty text="Ochiq zayavka yo'q — texnikaga kerakli narsani «Zayavka yuborish» orqali so'rang" icon={ShoppingBasket} />}
            {supply.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <Link href={`/taminot/${r.id}`} className="font-medium whitespace-nowrap tabular hover:underline">{opAt(r.date, r.createdAt)}</Link>
                  <div className="text-xs text-slate-500">{r.createdBy.fullName}</div>
                </Td>
                <Td className="max-w-72 truncate text-sm">{r.items.map((i) => i.name).join(", ")}</Td>
                <Td className="tabular text-sm">{r.needBy ? date(r.needBy) : "—"}</Td>
                <Td><Badge color={SUPPLY_COLOR[r.status]}>{SUPPLY_LABEL[r.status]}</Badge><div className="mt-0.5 text-xs text-slate-500">{SUPPLY_OWNER[r.status]}</div></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Section>

      {/* ── Texnik xizmat muddati (moy, filtr, ko'rik…) ── */}
      <Section id="texnik-xizmat" title="Texnik xizmat muddati" action={more("/logistika/transport", "Transport")}>
        {service.length === 0 ? (
          <Card className="flex items-center gap-2 text-sm text-emerald-800"><CheckCircle2 size={16} /> Muddati o&apos;tgan yoki 14 kun / 1000 km ichida keladigan texnik xizmat yo&apos;q</Card>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
            {service.map((x) => (
              <Link key={x.serviceId} href={`/logistika/transport/${x.vehicleId}`} className={cn("block rounded-lg border p-3 text-sm transition hover:brightness-95", ALERT_CLS[x.level === "crit" ? "danger" : "warning"])}>
                <div className="flex items-center justify-between gap-2 font-semibold"><span className="tabular"><PlateNo plate={x.plate} /></span><Badge color={x.level === "crit" ? "red" : "amber"}>{x.level === "crit" ? "Muddati o'tgan" : "Yaqinlashdi"}</Badge></div>
                <div className="mt-0.5 text-[13px] opacity-90">{x.text}</div>
                {(x.dueAt || x.dueKm != null) && <div className="mt-0.5 text-xs opacity-75">{x.dueAt ? `muddat ${date(x.dueAt)}` : ""}{x.dueAt && x.dueKm != null ? " · " : ""}{x.dueKm != null ? `${fmtNum(x.dueKm, 0)} km da` : ""}</div>}
              </Link>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

/**
 * Sklad va logistika nazorati — "ERP — Sklad & Logistika Dashboard" PDF bo'limlari tartibida:
 * bugungi nazorat → ertangi kun → mahsulot bo'yicha → avtomatik ogohlantirish → ish jarayoni.
 * Hamma raqam `skladLogistika()` dan — UI o'zi hisoblamaydi. `brief` — mexanik bosh sahifasi: faqat 1–3-bo'limlar,
 * tonna va «Muammoli / kechikkan» kartalarisiz (Tahlil → Logistika'da to'liq).
 */
export async function SkladLogistika({ day, period, unit, base = "/dashboard", brief = false }: { day?: string; period?: NazoratPeriod; unit?: string; base?: string; brief?: boolean }) {
  const d = await (period ? nazoratData(period) : skladLogistika(day));
  const multi = period && !period.single ? period : undefined;
  const kind = isLoadKind(unit) ? unit : null;
  const alerts = d.alerts;
  const t = d.today, n = d.tomorrow;
  const prev = new Date(d.day); prev.setDate(prev.getDate() - 1);
  const link = (x: Date) => `${base}${base.includes("?") ? "&" : "?"}date=${isoDate(x)}`;
  // Kartadan filtr: kun saqlanadi, `birlik` almashadi (yana bosilsa — filtr olinadi)
  const unitLink = (k: LoadKind | null) => `${base}${base.includes("?") ? "&" : "?"}${new URLSearchParams({ ...(d.isToday ? {} : { date: isoDate(d.day) }), ...(k ? { birlik: k } : {}) })}#kunlik-zayavka`;
  const shown = kind ? d.orders.filter((o) => (kind === "t" ? o.tons != null : o.kinds.includes(kind))) : d.orders;
  // Kartalar alohida «Kunlik zayavkalar» sahifasini ochadi (shu kun, filtr bilan)
  const dayArg = d.isToday ? undefined : d.day;
  const page = (birlik: LoadKind | null, holat: Holat | null = null) => zayavkaHref({ day: dayArg, range: multi, birlik, holat });
  const dayName = multi ? "Davrdagi" : d.isToday ? "Bugungi" : `${date(d.day)} —`;
  const nextName = multi ? "Keyingi davr" : d.isToday ? "Ertangi" : `${date(d.next)} —`;
  // Keyingi teng davr: masalan 01–25-dekabr tanlansa — undan keyingi 25 kun
  const nextRange: NazoratPeriod | undefined = multi && { from: multi.to, to: new Date(multi.to.getTime() + (multi.to.getTime() - multi.from.getTime())), single: false, chosen: true };
  const cur = multi ? "Davrda" : d.isToday ? "Bugun" : date(d.day), nxt = multi ? "Keyingi davr" : d.isToday ? "Ertaga" : date(d.next);
  const flowMax = Math.max(1, d.flow[0]?.count ?? 0);

  return (
    <div className="space-y-6">
      {!period && <div className="flex flex-wrap items-center gap-1 text-sm">
        <Link href={link(prev)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Oldingi kun"><ChevronLeft size={16} /></Link>
        <span className="font-medium tabular">{date(d.day)}</span>
        <Link href={link(d.next)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Keyingi kun"><ChevronRight size={16} /></Link>
        {!d.isToday && <Link href={base} className="ml-2 text-xs text-blue-700 hover:underline">Bugun</Link>}
        {!d.isToday && <Badge>boshqa kun</Badge>}
      </div>}

      {/* ── 1. Bugungi nazorat ── */}
      <Section title={multi ? `1. Nazorat — ${rangeText(multi.from, lastDay(multi))}` : `1. ${dayName} nazorat`} className="mt-0" action={more("/trips", "Reyslar")}>
        <div data-tour="stats" className={cn("grid grid-cols-2 gap-3", brief ? "xl:grid-cols-3" : "xl:grid-cols-4")}>
          <StatCard label={`${dayName} zayavka`} value={`${t.orders} ta`} hint={`${loadsText(t.loads)}${t.drafts ? ` · ${t.drafts} tasi tasdiqlanmagan` : ""}`} icon={Package} tone="brand" href={page(null)} />
          {/* Kunlik zayavka — yuk turi bo'yicha (m³ · dona · tonna); bosilsa «Kunlik zayavkalar» sahifasi shu turdagi zayavkalar bilan */}
          {t.loads.filter((l) => !brief || l.kind !== "t").map((l) => {
            const c = LOAD_CARD[l.kind];
            return <StatCard key={l.kind} label={`${dayName} zayavka — ${c.label}`} value={`${fmtNum(l.qty, l.kind === "dona" ? 0 : 2)} ${c.unit}`} hint={loadHint(l)} icon={c.icon} tone={l.orders ? c.tone : "default"} href={page(l.kind)} />;
          })}
          <StatCard label="Jo'natilgan" value={`${t.sent.count} ta`} hint={sentHint(t.sent)} icon={Send} tone={t.sent.count ? "success" : "default"} href={page(null, "jonatilgan")} />
          <StatCard label="Qolgan zayavka" value={`${t.left} ta`} hint={t.leftVolume} icon={CalendarClock} tone={t.left ? "warning" : "success"} href={page(null, "qolgan")} />
          {!brief && <StatCard label="Muammoli / kechikkan" value={`${t.problem} ta`} hint={t.overdue ? `${t.overdue} tasi oldingi kunlardan` : "kechikish, blok, reys muammosi"} icon={AlertTriangle} tone={t.problem ? "danger" : "success"} href={page(null, "muammoli")} />}
          <StatCard label="Jami hajm" value={t.volume} hint={t.loads.find((l) => l.kind === "t")?.orders ? `og'irligi ${loadsText(t.loads.filter((l) => l.kind === "t"))}` : "zayavkalar, birlik bo'yicha"} icon={ClipboardList} tone="default" href={page(null)} />
        </div>
      </Section>

      {/* ── 2. Ertangi kun ── */}
      <Section title={nextRange ? `2. Keyingi davr — ${rangeText(nextRange.from, lastDay(nextRange))}` : `2. ${nextName} kun nazorati`}
        info="Transport — reys soni: beton mikser sig'imiga bo'linadi, dona mahsulot zayavkasiga bitta yuk mashina." action={more("/logistika/transport", "Transport")}>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
          <StatCard label={`${nextName} zayavka`} value={`${n.orders} ta`} hint={n.drafts ? `${n.drafts} tasi tasdiqlanmagan` : nextRange ? rangeText(nextRange.from, lastDay(nextRange)) : date(d.next)} icon={ClipboardList} tone="info" href={zayavkaHref({ day: d.next, range: nextRange })} />
          <StatCard label="Kerak bo'ladigan mahsulot" value={n.need} icon={Package} tone="brand" href="#mahsulot" />
          <StatCard label="Skladda mavjud" value={n.available} hint={multi ? "qolgan jo'natishdan keyin" : "bugungi jo'natishdan keyin"} icon={Warehouse} tone="default" href="/stock" />
          <StatCard label="Yetishmaydigan mahsulot" value={n.short} hint={n.shortCount ? `${n.shortCount} xil mahsulot` : "hammasi yetarli"} icon={n.shortCount ? PackageX : PackageCheck} tone={n.shortCount ? "danger" : "success"} href="#mahsulot" />
          <StatCard
            label={`${nextName} transport ehtiyoji`} value={`${n.trips} ta mashina`}
            hint={[n.mixerTrips && `${n.mixerTrips} mikser`, n.truckTrips && `${n.truckTrips} yuk`, n.pumps && `${n.pumps} nasos`, `saflda ${n.vehicles.mixer + n.vehicles.truck}`].filter(Boolean).join(" · ")}
            icon={Truck} tone={n.trips > n.vehicles.mixer + n.vehicles.truck ? "warning" : "info"} href="/logistika/transport"
          />
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Biriktirilgan reys: {n.assigned} ta
          {n.vehicles.repair ? ` · ta'mirda ${n.vehicles.repair} ta texnika` : ""}.
        </p>
      </Section>

      <div className={cn("grid grid-cols-1 gap-6", !brief && "xl:grid-cols-3")}>
        {/* ── 3. Mahsulot bo'yicha ── */}
        <Section id="mahsulot" title="3. Mahsulot bo'yicha nazorat" className={cn("mt-0", !brief && "xl:col-span-2")}
          info={<><p>Skladda: dona mahsulot — hovlidagi qoldiq; beton — xomashyo qoldig&apos;i bilan retsept bo&apos;yicha chiqadigani.</p><p>Holat = skladda − shu kun / davrda jo&apos;natilmagan − keyingi kun / davr. Qoldiq hozirgi holat bo&apos;yicha.</p></>} action={more("/stock", "Sklad")}>
          <Table>
            <thead><tr><Th>Mahsulot</Th><Th right>{cur}</Th><Th right>{nxt}</Th><Th right>Skladda</Th><Th right>Holat</Th></tr></thead>
            <tbody>
              {d.products.length === 0 && <Empty text={`${cur} va ${nxt.toLowerCase()} zayavka yo'q`} icon={Package} />}
              {d.products.map((p) => {
                const short = p.balance < -0.001;
                const tight = !short && p.tomorrow > 0 && p.balance < p.tomorrow * 0.1;
                return (
                  <Tr key={p.id}>
                    <Td>
                      <Link href={`/stock/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                    </Td>
                    <Td right className="tabular">
                      {p.today ? q(p.today, p.unit) : "—"}
                      {p.todayLeft > 0.001 && p.todayLeft !== p.today && <div className="text-xs text-slate-500">qoldi {q(p.todayLeft, p.unit)}</div>}
                    </Td>
                    <Td right className="tabular">{p.tomorrow ? q(p.tomorrow, p.unit) : "—"}</Td>
                    <Td right className="tabular">
                      {q(p.onHand, p.unit)}
                      <div className="text-xs text-slate-500">{p.stocked ? (p.canMake ? `+${fmtNum(p.canMake, 0)} chiqarsa bo'ladi` : "hovlida") : "xomashyodan"}</div>
                    </Td>
                    <Td right>
                      {p.tomorrow === 0 ? <span className="text-slate-400">—</span>
                        : short ? <Badge color="red">{fmtNum(p.balance, 2)} {unitLabel(p.unit)}</Badge>
                        : <Badge color={tight ? "amber" : "green"}>Yetarli</Badge>}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </Section>

        {/* ── 4. Avtomatik ogohlantirish ── */}
        {!brief && <Section title="4. Avtomatik ogohlantirish" className="mt-0">
          <Card padded={false}>
            <div className="border-b border-slate-100 px-4 py-3"><CardHeader title={`${alerts.length} ta ogohlantirish`} icon={Bell} /></div>
            <div className="space-y-2 p-3">
              {alerts.length === 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-sm text-emerald-900"><CheckCircle2 size={16} /> Hammasi joyida — yetishmovchilik yo&apos;q</div>
              )}
              {alerts.map((a) => (
                <Link key={a.key} href={a.href} className={cn("block rounded-lg border p-3 text-sm transition hover:brightness-95", ALERT_CLS[a.tone])}>
                  <div className="font-semibold">{a.title}</div>
                  <div className="mt-0.5 text-[13px] opacity-90">{a.text}</div>
                </Link>
              ))}
            </div>
          </Card>
        </Section>}
      </div>

      {!brief && <>
      {/* ── 5. Asosiy ish jarayoni ── */}
      <Section title={`5. Ish jarayoni (${d.isToday ? "bugun" : date(d.day)})`}>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {d.flow.map((s, i) => (
            <div key={s.key} className="relative rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[11px] text-white">{i + 1}</span>{s.label}
              </div>
              <div className="mt-2 text-2xl font-semibold tabular">{s.count}</div>
              <div className="text-xs text-slate-500">{s.hint}</div>
              <div className="mt-2 h-1.5 rounded-full bg-slate-100">
                <div className={cn("h-1.5 rounded-full", s.key === "need" ? "bg-red-400" : "bg-emerald-500")} style={{ width: `${Math.min(100, (s.count / flowMax) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section id="kunlik-zayavka" title={`Kunlik va kechikkan zayavkalar — batafsil (bugun: ${t.volume})`} action={more("/trips", "Reyslar")}>
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[13px]">
          {([null, "m3", "dona", "t"] as const).map((k) => {
            const n = k ? d.orders.filter((o) => (k === "t" ? o.tons != null : o.kinds.includes(k))).length : d.orders.length;
            return (
              <Link key={k ?? "all"} href={unitLink(k)} scroll={false}
                className={cn("rounded-full border px-3 py-1 font-medium transition", kind === k ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>
                {k ? LOAD_CARD[k].label : "Hammasi"} <span className="tabular opacity-70">{n}</span>
              </Link>
            );
          })}
          {kind && <span className="ml-1 text-slate-500">Faqat {LOAD_FILTER[kind]} bor zayavkalar: {shown.length} ta</span>}
        </div>
        <ZayavkaTable orders={shown} empty={kind ? `Bu kunda ${LOAD_FILTER[kind]} zayavkasi yo'q` : "Zayavka yo'q"} />
      </Section>
      </>}
    </div>
  );
}

/** Kunlik zayavkalar jadvali — bosh sahifadagi batafsil bo'lim va «Kunlik zayavkalar» sahifasi (`/dashboard/zayavkalar`). */
export function ZayavkaTable({ orders, empty, orderHref }: { orders: SlOrder[]; empty: string; orderHref?: boolean }) {
  return (
    <Table>
      <thead><tr><Th>Mijoz</Th><Th>Vaqt</Th><Th>Mahsulot — necha m³ / dona</Th><Th>Qayerga</Th><Th>Kimdan (kiritgan)</Th><Th>Reyslar</Th><Th right>Jo&apos;natildi</Th><Th>Holat</Th></tr></thead>
      <tbody>
        {orders.length === 0 && <Empty text={empty} icon={ClipboardList} />}
        {orders.map((o) => (
          <Tr key={o.id} className="align-top">
            <Td className="min-w-44">
              {orderHref ? <Link href={`/orders/${o.id}`} prefetch={false} className="font-semibold text-slate-900 hover:underline">{o.customer}</Link> : <div className="font-semibold text-slate-900">{o.customer}</div>}
              {o.phone && <div className="text-xs font-normal text-slate-500">{o.phone}</div>}
            </Td>
            <Td className="tabular">{o.time ?? "—"}</Td>
            <Td className="min-w-52">
              <ul className="space-y-0.5">
                {o.items.map((i, k) => (
                  <li key={k} className="flex justify-between gap-3">
                    <span className="truncate" title={i.name}><b className="text-slate-900">{i.name}</b></span>
                    <span className="shrink-0 font-semibold tabular text-slate-900">{q(i.qty, i.unit)}</span>
                  </li>
                ))}
              </ul>
              {o.items.length > 1 && <div className="mt-1 border-t border-slate-100 pt-1 text-right text-xs font-semibold text-slate-600">Jami: {o.volume}</div>}
              {o.tons != null && <div className="mt-0.5 text-right text-xs text-slate-500">≈ {fmtNum(o.tons, 2)} t</div>}
              {o.pump && <div className="mt-1"><Badge color="violet">Nasos kerak</Badge></div>}
            </Td>
            <Td className="min-w-48 text-[13px]">{o.address || "—"}{o.note && <div className="mt-0.5 text-xs text-slate-500">{o.note}</div>}</Td>
            <Td className="whitespace-nowrap text-[13px]">{o.createdBy}</Td>
            <Td className="min-w-40 text-[13px]">
              {o.trips.length === 0 ? <span className="text-slate-400">biriktirilmagan</span> : (
                <ul className="space-y-0.5">{o.trips.map((r, k) => <li key={k}><b className="tabular"><PlateNo plate={r.plate} /></b> · {r.driver} <span className="text-slate-500">· {fmtNum(r.qty, 2)} · {TRIP_STEP[r.status] ?? r.status}</span></li>)}</ul>
              )}
            </Td>
            <Td right className="tabular">{fmtNum(o.shipped, 2)} / {fmtNum(o.total, 2)}{o.unit ? ` ${unitLabel(o.unit)}` : ""}</Td>
            <Td>
              <div className="flex flex-wrap gap-1">
                <Badge color={o.done ? "green" : o.blocked ? "red" : o.late ? "amber" : "blue"}>{o.statusLabel}</Badge>
                {o.late && !o.done && o.statusLabel !== "Muddati o'tgan" && <Badge color="amber">Kechikmoqda</Badge>}
                {o.problem && <Badge color="red">Muammo</Badge>}
              </div>
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}
