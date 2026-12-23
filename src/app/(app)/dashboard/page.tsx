import Link from "next/link";
import { redirect } from "next/navigation";
import { ClipboardList, Factory, Truck, Wallet, ShieldAlert, ArrowRight, Layers, ScanFace } from "lucide-react";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getCompany } from "@/lib/company";
import { customerMarks } from "@/lib/finance";
import { receivablesReport } from "@/lib/receivables";
import { CustomerName } from "@/components/customer-name";
import { materialOutlook, mixerStatus, todayTrips } from "@/lib/dashboard";
import { dateTime, money, qty, fmtNum, pct, tripAt } from "@/lib/format";
import { MODULE_OFF_MESSAGE } from "@/lib/platform-modules";
import { unitLabel, fmtUnitTotals, soleUnit, donePercent } from "@/lib/unit";
import { Badge, Callout, Card, Empty, LinkButton, Progress, Section, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { TripStatusBadge } from "../trips/status";
import { LiveDrivers } from "../trips/live-drivers";
import { ecoEnabled } from "@/lib/eco/client";
import { OrderStatusBadge } from "../orders/status";
import { PRODUCTION_HOME_ROLES } from "@/lib/production-day";
import { ApprovalBanners, MechanicPayBanner, ProductionHome } from "./production-home";
import { OwnerHome } from "./owner-home";
import { PanelHome, TodayHome } from "./today-home";
import { NazoratHome } from "./nazorat-home";
import { PROCUREMENT_HOME_ROLES, type ProcFilters } from "@/lib/procurement-home";
import { ProcurementHome } from "./procurement-home";
import { LogisticsHome } from "./logistics-home";
import { MechanicHome } from "./mechanic-home";
import { HrHome } from "./hr-home";
import { DispatcherHome } from "./dispatcher-home";
import { WarehouseHome } from "./warehouse-home";
import { SalesStatusSection } from "./sales-status";
import { PulQabulSection } from "./pul-qabul-section";
import { methodsFor } from "@/lib/payment-requests";
import { pathAllowed } from "@/lib/nav";
import { MECHANIC_HOME_ROLES } from "@/lib/sklad-logistika";
import { parseDay } from "@/lib/logistics";
import { faceScope } from "@/lib/face-id";
import { parseRange } from "@/lib/bi/core";
import { BI_ROLES } from "../bi-tahlil/shell";
import { OverviewTab } from "../bi-tahlil/tabs/overview";
import { canSeeLogiMoney } from "@/lib/logistics-finance";
import { visibleBlocks } from "@/lib/home-blocks";
import type { Session } from "@/lib/auth";
import { PositionHome } from "./home-blocks";
import { DuePromisesBanner } from "@/components/due-promises";

/** Xodim lavozimining bosh sahifa bloklari (ruxsati yopiq bo'limlarnikisi tashlanadi). */
async function positionBlocks(s: Session) {
  const emp = await db.employee.findUnique({ where: { userId: s.userId }, select: { position: true } });
  const pos = emp?.position ? await db.workPosition.findFirst({ where: { name: { equals: emp.position.trim(), mode: "insensitive" }, isActive: true }, select: { name: true, homeBlocks: true } }) : null;
  const list = pos?.homeBlocks.length ? visibleBlocks(pos.homeBlocks, s.role, s.perms) : [];
  return { list, title: pos?.name ?? "" };
}

/** Operatsion ko'rinishdagi xomashyo va qarzdorlar ro'yxati — sukut bo'yicha shuncha qator. */
const SHORT_LIST = 15;

/** Qisqartirilgan ro'yxat ostida: «15 / 510 — hammasini ko'rsatish». `href` null — hammasi ko'rinib turibdi. */
function MoreLink({ shown, total, href, hint, className }: { shown: number; total: number; href: string | null; hint: string; className?: string }) {
  if (total <= SHORT_LIST) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-2 text-sm text-slate-500 ${className ?? ""}`}>
      <span className="tabular">{shown} / {total}</span>
      {href ? <><span>· {hint}</span><Link href={href} scroll={false} className="font-medium text-slate-700 hover:underline">Hammasini ko&apos;rsatish <ArrowRight size={13} className="inline" /></Link></> : <span>· hammasi ko&apos;rsatilgan</span>}
    </div>
  );
}

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function endOfToday() { const d = startOfToday(); d.setDate(d.getDate() + 1); return d; }
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Xayrli tong" : h < 18 ? "Xayrli kun" : "Xayrli kech"; };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ denied?: string; view?: string; date?: string; birlik?: string; hammasi?: string } & ProcFilters> }) {
  const sp = await searchParams;
  const { denied, view, date: dayParam } = sp;
  const s = await getSession();
  // Sessiya yo'q (bloklangan / paroli o'zgargan) — RSC navigatsiyada layout o'tkazib yuborilishi mumkin, ma'lumot o'qilmasin
  if (!s) redirect("/api/logout");
  // Lavozim bo'yicha bosh sahifa (direktor lavozim sahifasida belgilagan bloklar): xodim kartasidagi lavozim → bloklar.
  // Belgilanmagan bo'lsa yoki boshqa ko'rinish (?view) so'ralsa — avvalgidek rol bo'yicha
  if (!view && s.role !== "DIRECTOR") {
    const blocks = await positionBlocks(s);
    if (blocks.list.length) {
      return (
        <div>
          <div className="mb-6 animate-fade-up">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">{blocks.title} · bosh sahifa</div>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{greeting()}, {s.fullName.split(" ")[0]}</h1>
          </div>
          {denied && <Callout tone="warning">{denied === "modul" ? MODULE_OFF_MESSAGE : "Bu sahifa sizning bo'limingizga tegishli emas."}</Callout>}
          <div className="mb-4"><DuePromisesBanner s={s} /></div>
          <PositionHome s={s} blocks={blocks.list} />
        </div>
      );
    }
  }
  // Ishlab chiqarish bo'limi bosh sahifada o'z ko'rinishini ko'radi; direktor ikkalasi orasida almashadi
  const isDirector = s?.role === "DIRECTOR";
  // Ish boshqaruvchi — bosh sahifa «BOSHQARUV PANELI» (jadvaldagidek; Moliya sahifalari unga ochiq), ishlab chiqarish ko'rinishi tabda.
  // Direktor unga PNL'ni yopib qo'ygan bo'lsa — avvalgidek ishlab chiqarish ko'rinishi
  const supervisorPanel = !!s && s.role === "SUPERVISOR" && pathAllowed("/bi-tahlil/moliya/pnl", s.role, s.perms);
  const panelView = supervisorPanel && view !== "production";
  const productionView = !!s && !panelView && ((PRODUCTION_HOME_ROLES as readonly string[]).includes(s.role) || (isDirector && view === "production"));
  // Snabjeniye bo'limi — o'z kabineti (ta'minot holati, shoshilinch xarid, kechikish, kritik qoldiq)
  const procurementView = !!s && ((PROCUREMENT_HOME_ROLES as readonly string[]).includes(s.role) || (isDirector && view === "procurement"));
  // Logistika bo'limi (Biton Logistika TZ): bosh sahifa — dispetcher paneli; direktor tabda ko'radi
  const logisticsView = !!s && (s.role === "LOGISTICS" || (isDirector && view === "logistics"));
  // Mexanik — "Sklad & Logistika" nazorati: bugun/ertaga zayavka, mahsulot ehtiyoji, qoldiq, transport
  const mechanicView = !!s && ((MECHANIC_HOME_ROLES as readonly string[]).includes(s.role) || (isDirector && view === "mechanic"));
  // Direktor (egasi) uchun bosh sahifa — Owner Dashboard (TZ v2.0); eski operatsion ko'rinish alohida tabda
  // Otdel kadr — o'z bosh sahifasi (xodimlar, bugungi davomat, tug'ilgan kunlar, muddati yaqin hujjatlar); direktor tabda ko'radi
  const hrView = !!s && (s.role === "HR" || (isDirector && view === "hr"));
  // Dispetcher — haydovchilar va transport holati, muddati o'tayotgan hujjat va texnik xizmat
  const dispatcherView = !!s && (s.role === "DISPATCHER" || (isDirector && view === "dispatcher"));
  // Sklad xodimi — xomashyo holati va brigadaga berilmagan mahsulot; operatsion ko'rinish (debitorka, reyslar) unga kerak emas
  const warehouseView = !!s && (s.role === "WAREHOUSE" || (isDirector && view === "warehouse"));
  const ownerView = isDirector && view === "owner";
  const nazoratView = isDirector && view === "nazorat";
  // Direktor bosh sahifasi — «Bugun» (pul, sotuv, qarzlar, 30 kunlik kassa prognozi); BI tahlil «Tahlil» tabida (?view=tahlil)
  // BI davr paneli (period/from/to) havolasi `?view` siz keladi — direktorda ham Tahlil ochilsin
  const biParams = ["period", "from", "to"].some((k) => !!(sp as Record<string, unknown>)[k]);
  const todayView = isDirector && !view && !biParams;
  // Tahlil ko'radigan rollar (direktor, moliya, buxgalteriya) uchun bosh sahifa — BI tahlil ko'rinishi;
  // /bi-tahlil shu yerga yo'naltiriladi. Boshqa ko'rinishlar tabda (?view=…)
  const biView = !!s && (isDirector ? view === "tahlil" || (!view && biParams) : !view || view === "tahlil") && (BI_ROLES as readonly string[]).includes(s.role) && pathAllowed("/bi-tahlil", s.role, s.perms);
  const tabKey = panelView ? "panel" : productionView ? "production" : procurementView ? "procurement" : logisticsView ? "logistics" : mechanicView ? "mechanic" : hrView ? "hr" : dispatcherView ? "dispatcher" : warehouseView ? "warehouse" : ownerView ? "owner" : nazoratView ? "nazorat" : todayView ? "today" : biView ? "" : "operations";
  const biTabs = !!s && !isDirector && (BI_ROLES as readonly string[]).includes(s.role) && pathAllowed("/bi-tahlil", s.role, s.perms);
  // Xodimlarga mas'ul lavozimlar (otdel kadr, direktor, sex boshliqlari) — Face ID davomat skaneri
  const faceAttendance = !!s && !!faceScope(s);
  const davomat = faceAttendance && <LinkButton href="/dashboard/davomat" variant="brand"><ScanFace size={17} /> Davomat</LinkButton>;
  const nav = (
    <>
      {isDirector && <Tabs current={tabKey} items={[{ key: "today", label: "Bugun", href: "/dashboard" }, { key: "nazorat", label: "Nazorat", href: "/dashboard?view=nazorat" }, { key: "", label: "Tahlil", href: "/dashboard?view=tahlil" }, { key: "owner", label: "Egasi", href: "/dashboard?view=owner" }, { key: "production", label: "Ishlab chiqarish", href: "/dashboard?view=production" }, { key: "procurement", label: "Snabjeniye", href: "/dashboard?view=procurement" }, { key: "warehouse", label: "Sklad", href: "/dashboard?view=warehouse" }, { key: "logistics", label: "Logistika", href: "/dashboard?view=logistics" }, { key: "mechanic", label: "Mexanik", href: "/dashboard?view=mechanic" }, { key: "dispatcher", label: "Dispetcher", href: "/dashboard?view=dispatcher" }, { key: "hr", label: "Kadrlar", href: "/dashboard?view=hr" }, { key: "operations", label: "Operatsion", href: "/dashboard?view=operations" }]} />}
      {supervisorPanel && <Tabs current={tabKey} items={[{ key: "panel", label: "Boshqaruv paneli", href: "/dashboard" }, { key: "production", label: "Ishlab chiqarish", href: "/dashboard?view=production" }]} />}
      {biTabs && <Tabs current={tabKey} items={[{ key: "", label: "Tahlil", href: "/dashboard" }, { key: "operations", label: "Operatsion", href: "/dashboard?view=operations" }]} />}
      {denied && <Callout tone="warning">{denied === "modul" ? MODULE_OFF_MESSAGE : "Bu sahifa sizning bo'limingizga tegishli emas."}</Callout>}
      {/* Sanasi kelgan qarz va'dalari (akt sverka yonida kiritiladi) — debitorka / kreditorka huquqi borlarga */}
      <div className="mb-4 empty:hidden"><DuePromisesBanner s={s} /></div>
    </>
  );
  const header = (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3 animate-fade-up">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">{panelView ? "Ish boshqaruvchi · boshqaruv paneli" : productionView ? "Ishlab chiqarish · bosh sahifa" : procurementView ? "Snabjeniye · ta'minot kabineti" : logisticsView ? "Logistika · dispetcher paneli" : mechanicView ? "Mexanik · sklad va logistika nazorati" : hrView ? "Otdel kadr · bosh sahifa" : dispatcherView ? "Dispetcher · haydovchilar va transport" : warehouseView ? "Sklad · bosh sahifa" : ownerView ? "Owner dashboard · boshqaruv ekrani" : todayView ? "Bugun · direktor kabineti" : nazoratView ? "Nazorat · kunlik tekshiruv" : "Bosh sahifa"}</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{greeting()}, {s?.fullName.split(" ")[0]}</h1>
        </div>
        {davomat}
      </div>
      {nav}
    </>
  );
  // BI ko'rinishida salomlashuv BI blokining o'zida — sarlavha takrorlanmaydi
  if (biView && s) return <div>{davomat && <div className="mb-3 flex justify-end">{davomat}</div>}{nav}<OverviewTab range={parseRange(sp)} name={s.fullName} /></div>;
  if (panelView && s) return <div>{header}<div className="space-y-6"><ApprovalBanners s={s} /><PanelHome date={dayParam} allow={(href) => pathAllowed(href, s.role, s.perms)} /></div></div>;
  if (productionView && s) return <div>{header}<ProductionHome s={s} /></div>;
  if (procurementView) return <div>{header}<ProcurementHome filters={sp} base={isDirector ? "/dashboard?view=procurement" : "/dashboard"} /></div>;
  if (logisticsView) return <div>{header}<LogisticsHome day={dayParam ? parseDay(dayParam) : undefined} money={!!s && canSeeLogiMoney(s)} /></div>;
  if (mechanicView) return <div>{header}<MechanicHome day={dayParam} unit={sp.birlik} base={isDirector ? "/dashboard?view=mechanic" : "/dashboard"} /></div>;
  if (hrView) return <div>{header}<HrHome /></div>;
  if (dispatcherView) return <div>{header}<DispatcherHome /></div>;
  if (warehouseView && s) return <div>{header}<WarehouseHome s={s} /></div>;
  if (ownerView) return <div>{header}<OwnerHome /></div>;
  if (todayView) return <div>{header}<TodayHome date={dayParam} /></div>;
  if (nazoratView) return <div>{header}<NazoratHome date={dayParam} /></div>;
  const today = startOfToday(), tomorrow = endOfToday();

  const [ordersToday, producedToday, receivableRows, blocked, materials, mixers, trips, upcoming, company] = await Promise.all([
    db.order.findMany({ where: { deliveryDate: { gte: today, lt: tomorrow }, status: { notIn: ["CANCELLED", "DRAFT"] } }, include: { items: { include: { product: true } } } }),
    db.productionBatch.aggregate({ where: { cancelledAt: null, date: { gte: today }, product: { unit: "m3" } }, _sum: { qtyM3: true } }),
    receivablesReport(), // yagona debitorka: schyotlar − barcha to'lovlar (avans ham)
    db.order.count({ where: { status: "BLOCKED" } }),
    materialOutlook(),
    mixerStatus(),
    todayTrips(),
    db.order.findMany({ where: { status: { in: ["CONFIRMED", "IN_PRODUCTION"] } }, include: { customer: true, items: { include: { product: true } }, batches: { include: { product: true } }, trips: true }, orderBy: { deliveryDate: "asc" }, take: 8 }),
    getCompany(), // xomashyo chegaralari (necha kunga yetadi): stockCritDays / stockWarnDays
  ]);
  const debts = receivableRows.rows.map((c) => ({ id: c.customerId, name: c.name, debt: c.debt }));
  const marks = await customerMarks([...debts.map((c) => c.id), ...trips.map((t) => t.order.customerId), ...upcoming.map((o) => o.customerId), ...mixers.map((m) => m.active?.customerId).filter((x): x is string => !!x)]);
  const receivable = receivableRows.total;
  // Reja mahsulot birligida: beton m³, dona mahsulot dona — bitta songa qo'shilmaydi
  const todayPlan = fmtUnitTotals(ordersToday.flatMap((o) => o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 }))));
  const deliveredToday = trips.filter((t) => t.status === "DELIVERED" && t.deliveredAt && t.deliveredAt >= today).reduce((x, t) => x + Number(t.qtyM3), 0);
  const busyMixers = mixers.filter((m) => m.active).length;
  // Bosh sahifa — xulosa: 500 xomashyo va barcha qarzdorlarning hammasi emas (sahifa 2.5 MB bo'lardi), avval e'tibor
  // kerak bo'lganlari — tugayotgan xomashyo (kam kun qolgani yuqorida), eng katta qarzlar. To'liq ro'yxat — `?hammasi=`
  const levelOf = (m: (typeof materials)[number]) => m.short || (m.days !== null && m.days < company.stockCritDays) || m.balance < m.minStock ? "danger" as const : m.days !== null && m.days < company.stockWarnDays ? "warning" as const : "success" as const;
  const RANK = { danger: 0, warning: 1, success: 2 };
  const rated = materials.map((m) => ({ m, level: levelOf(m) })).sort((a, b) => RANK[a.level] - RANK[b.level] || (a.m.days ?? Infinity) - (b.m.days ?? Infinity));
  const allMaterials = sp.hammasi === "xomashyo", allDebts = sp.hammasi === "qarzdor";
  const shownMaterials = allMaterials ? rated : rated.slice(0, SHORT_LIST);
  const shownDebts = allDebts ? debts : debts.slice(0, SHORT_LIST);
  const fullHref = (what: string) => `/dashboard?${new URLSearchParams({ ...(view ? { view } : {}), hammasi: what }).toString()}`;
  // Buxgalteriya kabinetida Logistika yo'q: jonli xarita, mikserlar va bugungi reyslar bloklari chiqmaydi
  const showLogistics = s?.role !== "ACCOUNTING";
  // Kassir va buxgalter — tepada «Pul qabul qilish» (zayavka bosh to'lovi so'rovlari): kassir naqdni, buxgalter perechisleniyeni
  const payReqMethods = s && (s.role === "CASHIER" || s.role === "ACCOUNTING") && pathAllowed("/pul-qabul", s.role, s.perms) ? methodsFor(s) : [];

  return (
    <div>
      {header}

      {s && <MechanicPayBanner s={s} />}
      {payReqMethods.length > 0 && <PulQabulSection methods={payReqMethods} />}

      <div data-tour="stats" className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <StatCard label="Bugungi zayavkalar" value={`${ordersToday.length}`} hint={`${todayPlan} rejada`} icon={ClipboardList} tone="info" href="/orders" />
        <StatCard label="Ishlab chiqarildi" value={`${qty(producedToday._sum.qtyM3 ?? 0)} m³`} hint="bugun" icon={Factory} tone="brand" href="/production" />
        <StatCard label="Yetkazildi" value={`${qty(deliveredToday)} m³`} hint={`${busyMixers} / ${mixers.length} mikser yo'lda`} icon={Truck} tone="success" href={showLogistics ? "/trips" : undefined} />
        <StatCard label="Debitorka" value={money(receivable)} hint={debts.length ? `${debts.length} ta qarzdor` : "qarz yo'q"} icon={Wallet} tone={receivable > 0 ? "warning" : "default"} href="/invoices" />
        <StatCard label="Bloklangan" value={String(blocked)} hint="kredit limit" icon={ShieldAlert} tone={blocked > 0 ? "danger" : "default"} href="/orders?status=BLOCKED" />
      </div>

      {/* Buxgalteriya kabineti: qabul qilingan zayavkalar holat bo'yicha — summa, to'langan, qoldiq */}
      {(s?.role === "ACCOUNTING" || s?.role === "FINANCE") && <SalesStatusSection />}

      {/* Yo'ldagi mashinalar — bir qarashda. Ruxsatni server hal qiladi: sotuvchiga faqat
          o'zi ochgan zayavkalarning reyslari ko'rinadi, yo'lda hech kim bo'lmasa blok chiqmaydi. */}
      {showLogistics && ecoEnabled() && <LiveDrivers title="Hozir yo'lda" compact />}

      {showLogistics && (
      <Section title="Mikserlar" action={<Link href="/drivers" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">Haydovchilar <ArrowRight size={14} /></Link>}>
        {mixers.length === 0 ? (
          <Card className="text-sm text-slate-500">Texnika kiritilmagan — Xodimlar sahifasida haydovchi qo'shsangiz, mikser ham shu yerda ochiladi.</Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {mixers.map((m) => (
              <Card key={m.id} className={m.active ? "border-amber-300 ring-2 ring-amber-100" : ""}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Truck size={15} /></div><span className="font-semibold tabular">{m.plate}</span></div>
                  {m.active ? <TripStatusBadge status={m.active.status} /> : <Badge color="green">Bo'sh</Badge>}
                </div>
                {m.active ? (
                  <div className="mt-3 text-sm">
                    <Link href={`/trips/${m.active.id}`} prefetch={false} className="font-medium tabular hover:underline">reys {dateTime(m.active.at)}</Link> · {m.active.qtyM3} m³
                    <div className="mt-0.5 truncate text-slate-500"><CustomerName name={m.active.customer} blacklisted={marks.black.has(m.active.customerId)} contracted={marks.contract.has(m.active.customerId)} short /></div>
                    <div className="truncate text-slate-500">{m.active.driver}</div>
                  </div>
                ) : <div className="mt-3 text-sm text-slate-500">Sig'imi {m.capacityM3 ? `${m.capacityM3} m³` : "—"}</div>}
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2 text-xs text-slate-500"><span>Bugun</span><span className="tabular">{m.todayCount} reys · {qty(m.todayM3)} m³</span></div>
              </Card>
            ))}
          </div>
        )}
      </Section>
      )}

      <div className={"mt-8 grid grid-cols-1 gap-6" + (showLogistics ? " xl:grid-cols-2" : "")}>
        {showLogistics && (
        <Section title="Bugungi reyslar" className="mt-0" action={<Link href="/trips" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">Hammasi <ArrowRight size={14} /></Link>}>
          <Table>
            <thead><tr><Th>Sana</Th><Th>Mijoz</Th><Th>Mikser</Th><Th right>Miqdor</Th><Th>Holat</Th></tr></thead>
            <tbody>
              {trips.length === 0 && <Empty text="Bugun reys yo'q" icon={Truck} />}
              {trips.map((t) => (
                <Tr key={t.id}>
                  <Td><Link href={`/trips/${t.id}`} prefetch={false} className="whitespace-nowrap tabular hover:underline">{dateTime(tripAt(t))}</Link></Td>
                  <Td><CustomerName name={t.order.customer.name} blacklisted={marks.black.has(t.order.customerId)} contracted={marks.contract.has(t.order.customerId)} short /></Td><Td className="tabular">{t.vehicle.plate}</Td><Td right>{qty(t.qtyM3)}</Td><Td><TripStatusBadge status={t.status} /></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Section>
        )}

        <Section title="Navbatdagi zayavkalar" className="mt-0" action={<Link href="/orders" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">Hammasi <ArrowRight size={14} /></Link>}>
          <Table>
            <thead><tr><Th>Mijoz</Th><Th>Marka</Th><Th className="w-40">Bajarilishi</Th><Th>Holat</Th></tr></thead>
            <tbody>
              {upcoming.length === 0 && <Empty text="Tasdiqlangan zayavka yo'q" icon={ClipboardList} />}
              {upcoming.map((o) => {
                const need = o.items.map((i) => ({ unit: i.product.unit, qty: i.qtyM3 }));
                const made = o.batches.map((b) => ({ unit: b.product.unit, qty: b.qtyM3 }));
                const u = soleUnit(need); // aralash birlikli zayavkada son emas, foiz ko'rsatiladi
                const needQty = need.reduce((x, r) => x + Number(r.qty), 0);
                const madeQty = made.reduce((x, r) => x + Number(r.qty), 0);
                const shipped = o.trips.filter((t) => t.status !== "CANCELLED").reduce((x, t) => x + Number(t.qtyM3), 0);
                const madePct = donePercent(made, need);
                const shipPct = needQty > 0 ? Math.min(100, (shipped / needQty) * 100) : 0;
                return (
                  <Tr key={o.id}>
                    <Td><CustomerName name={o.customer.name} href={`/orders/${o.id}`} blacklisted={marks.black.has(o.customerId)} contracted={marks.contract.has(o.customerId)} short /></Td><Td>{o.items.map((i) => i.product.name).join(", ")}</Td>
                    <Td>
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] text-slate-500"><span>Ishlab ch.</span><span className="tabular">{u ? `${qty(madeQty)}/${qty(needQty)} ${unitLabel(u)}` : pct(madePct, 0)}</span></div><Progress value={madePct} max={100} tone="default" />
                        <div className="flex justify-between text-[11px] text-slate-500"><span>Jo'natildi</span><span className="tabular">{u ? `${qty(shipped)}/${qty(needQty)} ${unitLabel(u)}` : pct(shipPct, 0)}</span></div><Progress value={shipPct} max={100} tone="success" />
                      </div>
                    </Td>
                    <Td><OrderStatusBadge status={o.status} /></Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </Section>
      </div>

      <Section title="Xomashyo: necha kunga yetadi"
        info={<><p>Kunlik sarf — so&apos;nggi 30 kun o&apos;rtachasi.</p><p>Rejadagi ehtiyoj — tasdiqlangan, hali ishlab chiqarilmagan zayavkalar uchun retsept bo&apos;yicha.</p></>} action={<Link href="/stock" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">Sklad <ArrowRight size={14} /></Link>}>
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr><Th>Xomashyo</Th><Th right>Qoldiq</Th><Th right>Kunlik sarf</Th><Th className="w-48">Yetadi</Th><Th right>Rejadagi ehtiyoj</Th><Th>Holat</Th></tr></thead>
              <tbody>
                {shownMaterials.map(({ m, level }) => {
                  const badge = { danger: "red", warning: "amber", success: "green" } as const;
                  const label = m.short ? "Zayavkalarga yetmaydi" : m.balance < m.minStock ? "Minimaldan kam" : level === "warning" ? "Buyurtma bering" : "Yetarli";
                  return (
                    <Tr key={m.id}>
                      <Td><span className="inline-flex items-center gap-2"><Layers size={14} className="text-slate-400" />{m.name}</span></Td>
                      <Td right>{qty(m.balance)} <span className="text-slate-400">{m.unit}</span></Td>
                      <Td right className="text-slate-500">{m.perDay > 0 ? `${fmtNum(m.perDay, 1)} ${m.unit}` : "—"}</Td>
                      <Td>
                        {m.days === null ? <span className="text-slate-400">—</span> : (
                          <div className="space-y-1">
                            <div className={`text-[13px] font-semibold tabular ${level === "danger" ? "text-red-600" : level === "warning" ? "text-amber-600" : "text-slate-900"}`}>{m.days > 999 ? ">999" : fmtNum(m.days, 1)} kun</div>
                            <Progress value={Math.min(m.days, 30)} max={30} tone={level} />
                          </div>
                        )}
                      </Td>
                      <Td right className={m.short ? "text-red-600" : ""}>{m.planned > 0 ? `${qty(m.planned)} ${m.unit}` : "—"}</Td>
                      <Td><Badge color={badge[level]}>{label}</Badge></Td>
                    </Tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <MoreLink shown={shownMaterials.length} total={rated.length} href={allMaterials ? null : fullHref("xomashyo")} hint="e'tibor kerak bo'lganlari yuqorida" className="border-t border-slate-100 px-5 py-2.5" />
        </Card>
      </Section>

      {debts.length > 0 && (
        <Section title="Qarzdor mijozlar">
          <Table>
            <thead><tr><Th>Mijoz</Th><Th right>Qarz</Th></tr></thead>
            <tbody>{shownDebts.map((c) => <Tr key={c.id}><Td><CustomerName name={c.name} blacklisted={marks.black.has(c.id)} contracted={marks.contract.has(c.id)} href={`/customers/${c.id}`} /></Td><Td right className="font-semibold text-red-600">{money(c.debt)}</Td></Tr>)}</tbody>
          </Table>
          <MoreLink shown={shownDebts.length} total={debts.length} href={allDebts ? null : fullHref("qarzdor")} hint="eng katta qarzlar" className="mt-2 px-1" />
        </Section>
      )}
    </div>
  );
}
