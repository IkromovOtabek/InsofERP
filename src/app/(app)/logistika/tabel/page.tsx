import { Fragment } from "react";
import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, Calculator, ChevronLeft, ChevronRight, Coins, FileSpreadsheet, Fuel, Landmark, PencilLine, Route, ShieldCheck, Timer, TrendingUp, Truck, Undo2, Users, Wrench } from "lucide-react";
import { ExcelButton } from "@/app/(app)/logistika/excel-button";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { normMonth } from "@/lib/attendance-report";
import { monthTitle, shiftMonth, today } from "@/lib/davomat";
import { fuelNormText, PAY_TYPE_LABEL, payTrips, pendingApprovalWhere, unpricedWhere, type PayTripRow } from "@/lib/driver-trip-pay";
import { MASTER_PROBLEMS, MECH_STATUS_COLOR, MECH_STATUS_LABEL } from "@/lib/mechanic-requests";
import { driverLedger, fuelBalanceAt, fuelBalances, fuelNormOf, ledgerTotals, NO_VEHICLE, type FuelBalance, type LedgerRow, type LedgerTotals } from "@/lib/driver-ledger";
import { driverEmployees, mainDriverOf } from "@/lib/logistics";
import { driverPayRows, payEarned } from "@/lib/driver-pay";
import { avtoReport } from "@/lib/fin-report/avto";
import { entryRows, pendingEntryWhere, type EntryRow } from "@/lib/logistics-entry";
import { date, dateTime, fmtNum, isoDate, money, moneyShort, noSerial, opAt } from "@/lib/format";
import { Badge, Callout, Card, CardHeader, Empty, InfoButton, PageHeader, Section, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { ApproveButton, EntryEditButton, EntryEditProvider, MasterPayForm, PriceForm, RejectPayForm } from "./tabel-forms";
import { LedgerSheet } from "./ledger-sheet";
import { LedgerCell, LedgerFormsProvider, LedgerRowForm, type LedgerOptions } from "./ledger-forms";
import { ConfirmButton } from "../../payments/confirm-button";
import { cancelEntryAction } from "../actions";
import { canSeeLogiMoney } from "@/lib/logistics-finance";
import { balanceOf, logiQoldiqNow } from "@/lib/logistics-balance";
import { DayRangeBar, parseDayRange } from "@/app/(app)/bi-tahlil/month-bar";
import { DrillPanel } from "@/components/drill-panel";
import { cardPartHref, isCardKey, LedgerRowDetail, ledgerCardDrill, PUBLIC_CARDS } from "./ledger-cards";

export const dynamic = "force-dynamic";

const hours = (min: number | null) => (min == null ? "—" : min < 60 ? `${min} daq` : `${fmtNum(min / 60, 1)} soat`);

/** Yoqilg'i qoldig'i: «66,2 m³», manfiy — qizil (norma bo'yicha zapravkadan ko'p sarflangan). */
const Bal = ({ v, unit }: { v: number; unit: string }) => <span className={v < 0 ? "font-semibold text-red-600" : undefined}>{fmtNum(v, 1)} {unit}</span>;
type BalMap = Map<string, { after: number; unit: string }>;

/** Reys haqi holati: to'lov turi va tasdiq / kassa bosqichi; rad etilgani — sababi bilan. */
function PayStatus({ r }: { r: PayTripRow }) {
  if (!r.pricedAt) return r.rejectReason ? <div className="text-[11px] text-red-600">Rad etildi: {r.rejectReason}</div> : null;
  if (!r.payType) return null;
  const [color, text] = !r.approvedAt ? ["amber", "Tasdiq kutilmoqda"] as const
    : r.payType === "PAYROLL" ? ["green", "Oylikka tasdiqlangan"] as const
    : r.cashStatus === "PAID" ? ["green", "Kassa berdi"] as const : ["blue", "Kassa kutilmoqda"] as const;
  return <div className="mt-0.5 flex flex-wrap justify-end gap-1"><Badge color="slate" dot={false}>{PAY_TYPE_LABEL[r.payType]}</Badge><Badge color={color}>{text}</Badge></div>;
}

/** Qo'lda yozuv holati: bekor qilingan (sababi bilan), tasdiq / oylik / kassa bosqichi; haqsiz yozuv — faqat kirim. */
function EntryStatus({ e }: { e: EntryRow }) {
  if (e.cancelledAt) return <><Badge color="slate">Bekor qilingan</Badge>{e.cancelReason && <div className="mt-0.5 max-w-48 text-[11px] text-slate-500">{noSerial(e.cancelReason)}</div>}</>;
  if (e.pay <= 0) return <Badge color="slate" dot={false}>Faqat kirim</Badge>;
  const [color, text] = !e.approvedAt ? ["amber", "Tasdiq kutilmoqda"] as const
    : e.payType === "PAYROLL" ? ["green", "Oylikka tasdiqlangan"] as const
    : e.cashStatus === "PAID" ? ["green", "Kassa berdi"] as const : ["blue", "Kassa kutilmoqda"] as const;
  return <Badge color={color}>{text}</Badge>;
}

/**
 * Qo'lda yozuvlar jadvali — «Qo'lda yozuvlar» bo'limi va haydovchi oyligi uchun. Naqdi kassaga o'tgani bekor qilinmaydi
 * va tahrirlanmaydi. `edit` — tahrir oynasining haydovchi/transport ro'yxatlari (berilsa har qatorda qalam).
 */
function EntryTable({ rows, canCancel = false, approve = [], edit }: { rows: EntryRow[]; canCancel?: boolean; /** Tasdiqlash / rad tugmasi chiqadigan yozuvlar (ish boshqaruvchi) */ approve?: string[]; edit?: { drivers: { id: string; label: string }[]; vehicles: { id: string; label: string }[] } | null }) {
  const actions = canCancel || !!edit || approve.length > 0;
  const table = (
    <Table>
      <thead><tr><Th>Sana</Th><Th>Haydovchi</Th><Th>Transport</Th><Th>Ish</Th><Th right>Haydovchi haqi</Th><Th right>Kirim</Th><Th>Holat</Th>{actions && <Th className="w-20" />}</tr></thead>
      <tbody>
        {rows.map((e) => (
          <Tr key={e.id} className={e.cancelledAt ? "opacity-60" : undefined}>
            <Td className="text-sm whitespace-nowrap tabular">{opAt(e.date, e.createdAt)}</Td>
            <Td className="text-sm">{e.driver ?? <span className="text-slate-300">—</span>}</Td>
            <Td className="text-sm tabular">{e.plate ?? <span className="text-slate-300">—</span>}</Td>
            <Td className="max-w-72 text-sm">{e.note}<div className="text-xs text-slate-500">{[e.trips ? `${e.trips} reys` : null, e.km != null ? `${fmtNum(e.km, 0)} km` : null, `yozdi: ${e.createdBy}`].filter(Boolean).join(" · ")}</div></Td>
            <Td right className="tabular">{e.pay ? <><span className="font-semibold">{money(e.pay)}</span>{e.payType && <div className="text-[11px] text-slate-500">{PAY_TYPE_LABEL[e.payType]}</div>}</> : <span className="text-slate-300">—</span>}</Td>
            <Td right className="tabular">{e.revenue ? money(e.revenue) : <span className="text-slate-300">—</span>}</Td>
            <Td><EntryStatus e={e} /></Td>
            {actions && <Td>{!e.cancelledAt && !(e.payType === "CASH" && e.approvedAt) && (
              <div className="flex items-center justify-end gap-0.5">
                {approve.includes(e.id) && <><ApproveButton ids={[e.id]} label="Tasdiqlash" entry /><RejectPayForm entryId={e.id} /></>}
                {edit && <EntryEditButton entry={{
                  id: e.id, when: opAt(e.date, e.createdAt), date: isoDate(e.date), driverId: e.driverId, driver: e.driver, vehicleId: e.vehicleId, plate: e.plate,
                  trips: e.trips, km: e.km, pay: e.pay, payType: e.payType, revenue: e.revenue, note: e.note, approved: !!e.approvedAt,
                }} />}
                {canCancel && <ConfirmButton action={cancelEntryAction.bind(null, e.id)} reason="required" label="" title="Bekor qilish" icon={<Undo2 size={14} />}
                  question={`${[opAt(e.date, e.createdAt), e.driver ?? e.plate].filter(Boolean).join(" · ")} yozuvi bekor qilinsinmi?`} okText="Bekor qilindi" className="h-7 px-1.5" />}
              </div>
            )}</Td>}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
  return edit ? <EntryEditProvider options={edit}>{table}</EntryEditProvider> : table;
}

/** Shu oydan tashqarida qolgan ishlar (narxsiz / tasdiq kutayotgan) — oy havolalari bilan, ko'zdan qochmasin. */
function OtherMonths({ label, dates, month, href }: { label: string; dates: Date[]; month: string; href: (oy: string) => string }) {
  const by = new Map<string, number>();
  for (const d of dates) { const k = isoDate(d).slice(0, 7); if (k !== month) by.set(k, (by.get(k) ?? 0) + 1); }
  if (!by.size) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-amber-800">
      {label}:
      {[...by].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => <Link key={k} href={href(k)} className="font-medium underline">{monthTitle(k)} — {n} ta</Link>)}
    </div>
  );
}

/** Hisob varag'i qatori haqi: turi va tasdiq bosqichi (kassa holati — «Oylik hisoblash» da). */
function LedgerPayStatus({ r }: { r: LedgerRow }) {
  if (r.pay <= 0) return <Badge color="amber">Narxsiz</Badge>;
  return (
    <div className="mt-0.5 flex flex-wrap justify-end gap-1">
      {r.payType && <Badge color="slate" dot={false}>{PAY_TYPE_LABEL[r.payType]}</Badge>}
      {r.approvedAt ? <Badge color="green">Tasdiqlangan</Badge> : <Badge color="amber">Tasdiq kutilmoqda</Badge>}
    </div>
  );
}

/**
 * Haydovchining oydagi reyslari: ko'rsatkichlar va narx. `entries` — reys bo'lib ochilmagan ish (Hisob varag'idagi qo'lda va
 * Realizatsiyadan tushgan qator): km, soat va haqi shu yerda qalam bilan yoziladi (`canEdit` — hisob varag'i huquqi).
 */
function TripRows({ rows: trips, entries, canPrice, canEdit, bal }: { rows: PayTripRow[]; entries: LedgerRow[]; canPrice: boolean; canEdit: boolean; bal: BalMap }) {
  const rows = [...trips.map((t) => ({ at: t.deliveredAt, t, e: null })), ...entries.map((e) => ({ at: e.at, t: null, e }))].sort((a, b) => b.at.getTime() - a.at.getTime());
  const cell = (e: LedgerRow, field: "km" | "hours" | "pay", label: string, node: React.ReactNode) => (canEdit ? <LedgerCell kind="entry" id={e.id} field={field} label={label} right>{node}</LedgerCell> : node);
  return (
    <Table>
      <thead>
        <tr>
          <Th>Sana · transport</Th><Th>Obyekt</Th>
          <Th right>Km</Th><Th right>Kutish</Th><Th right>Aylantirish</Th><Th right>Ishladi</Th><Th right>Norma (yoqilg&apos;i)</Th>
          <Th right>Qoldiq (yoqilg&apos;i)</Th><Th right>Taklif</Th><Th right>Narx</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ t: r, e }) => (e ? (
          <Tr key={e.id}>
            <Td className="text-sm"><span className="font-medium whitespace-nowrap tabular">{e.when}</span><div className="text-xs text-slate-500">{e.plate} · {e.realId ? "Realizatsiyadan" : "qo'lda"}{e.trips > 1 ? ` · ${e.trips} reys` : ""}</div></Td>
            <Td className="max-w-48 text-sm"><div className="truncate" title={e.dropoff}>{e.dropoff}</div>{e.cargo && e.cargo !== "—" && <div className="truncate text-xs text-slate-500" title={e.cargo}>{e.cargo}</div>}</Td>
            <Td right className="tabular">{cell(e, "km", "Probeg, km", e.km > 0 ? fmtNum(e.km, 0) : <span className="text-amber-700">kiritilmagan</span>)}</Td>
            <Td right>—</Td><Td right>—</Td>
            <Td right className="tabular">{cell(e, "hours", "Ishlagan soat", e.workHours != null ? `${fmtNum(e.workHours, 1)} soat` : "—")}</Td>
            <Td right className="tabular">{[e.useExtra ? `${fmtNum(e.useExtra, 1)} l` : null, e.use ? `${fmtNum(e.use, 1)} ${e.unit}` : null].filter(Boolean).join(" + ") || "—"}</Td>
            <Td right className="tabular">{e.vehicleId === NO_VEHICLE ? "—" : <Bal v={e.balAfter} unit={e.unit} />}</Td>
            <Td right>—</Td>
            <Td right>{cell(e, "pay", "Haydovchi haqi", <>{e.pay > 0 && <div className="font-semibold tabular">{money(e.pay)}</div>}<LedgerPayStatus r={e} /></>)}</Td>
          </Tr>
        ) : (
          <Tr key={r.id}>
            <Td className="text-sm"><span className="font-medium whitespace-nowrap tabular">{dateTime(r.deliveredAt)}</span><div className="text-xs text-slate-500">{r.plate}</div></Td>
            <Td className="max-w-48 truncate text-sm">{r.customer}</Td>
            <Td right className="tabular">{fmtNum(r.km, 0)}</Td>
            <Td right className="tabular">{r.vehicleType === "MIXER" ? hours(r.waitMin) : "—"}</Td>
            <Td right className="tabular">{r.drumTurns ?? "—"}</Td>
            <Td right className="tabular">{r.workHours != null ? `${fmtNum(r.workHours, 1)} soat` : <span className="text-amber-700">kiritilmagan</span>}</Td>
            <Td right className="tabular">{fuelNormText(r) ?? "—"}</Td>
            <Td right className="tabular">{(() => { const b = bal.get(r.id); return b ? <Bal v={b.after} unit={b.unit} /> : "—"; })()}</Td>
            <Td right className="tabular"><span title={r.suggestText}>{money(r.suggested)}</span><div className="text-[11px] text-slate-400">{r.suggestText}</div></Td>
            <Td right>
              {r.pricedAt && r.amount != null && <div className="font-semibold tabular">{money(r.amount)}</div>}
              {r.note && <div className="text-[11px] text-slate-500">{r.note}</div>}
              <PayStatus r={r} />
              {/* Naqdi kassaga o'tgan reys narxi o'zgarmaydi */}
              {canPrice && !(r.payType === "CASH" && r.approvedAt) ? <PriceForm tripId={r.id} suggested={r.suggested} amount={r.amount} payType={r.payType} priced={!!r.pricedAt} />
                : !canPrice && !r.pricedAt && <Badge color="amber">Narxsiz</Badge>}
            </Td>
          </Tr>
        )))}
      </tbody>
    </Table>
  );
}

/**
 * «Reyslar va narx» ikki manbadan: yetkazilgan reyslar va Hisob varag'idagi qo'lda / Realizatsiya qatorlari — ishning ko'pi
 * reys bo'lib ochilmaydi, faqat reysdan yig'ilganda oyna bo'sh turardi (2026-12-25).
 * Haydovchilar tabeli (dispetcher): yetkazilgan har reys o'zi tushadi — km, obyektda kutish, mikser aylantirish,
 * ishlagan soat, yoqilg'i normasi va taklif. Dispetcher narxni «Reyslar va narx» da haydovchi oyida qo'yadi, ish boshqaruvchi
 * «Oylik hisoblash» da tasdiqlaydi (narxsiz, tasdiq, oy jami, ombor, tarif tablari olib tashlangan — 2026-12-24). Narxlangan reyslar oy yakunida Ish haqi vedomostiga «Reyslar» bo'lib tushadi.
 * «Hisob varag'i» (`?view=hisob`) — dispetcher Excel'i, mashina bo'yicha varaq (tab): gaz qoldig'i/zapravka/sarf, xarajatlar,
 * dastavka daromadi, foyda. Reyslar ECO'dan o'zi tushadi, tushmagani — qo'lda qator (logistika va dispetcher, `ledger`).
 * «Oylik hisoblash» — BARCHA faol haydovchi va transport (reysi yo'q, ECO'ga ulanmagani ham); «Qo'lda yozuvlar» — reys tizimga
 * tushmagan ish, haq, kirim (`lib/logistics-entry.ts`) va transport chiqimi.
 */
/** Sahifa bo'limlari — sarlavha ostidagi bar. Eski havolalar (`?view=hisob`, olib tashlangan tablar — `OLD_SECTIONS`) ham ishlaydi. */
const SECTIONS = ["usta", "reyslar", "hisob", "oylik"] as const;
type SectionKey = (typeof SECTIONS)[number];
/** Olib tashlangan tab → uning ishi hozir qayerda («Qo'lda yozuvlar» — Hisob varag'idagi «Qator qo'shish», 2026-11-26). */
const OLD_SECTIONS: Record<string, SectionKey> = { qolda: "hisob", oy: "hisob", tasdiq: "oylik", narxsiz: "reyslar", tarif: "reyslar", ombor: "reyslar" };

export default async function DriverTabelPage({ searchParams }: { searchParams: Promise<{ oy?: string; driver?: string; view?: string; bolim?: string; transport?: string; kesim?: string; tahrir?: string; davr?: string; dan?: string; gacha?: string; karta?: string; tur?: string; qator?: string; jt?: string; qisman?: string }> }) {
  const s = await requireRoles(["LOGISTICS", "DISPATCHER", "SUPERVISOR", "ACCOUNTING"], { module: "logistika" });
  // Foyda va logistika kassasi — faqat direktor, ish boshqaruvchi, mexanik (Logistika moliya);
  // Hisob varag'ida jami xarajat va bajarilgan ish (perech. / naqd / obyekt) dispetcherga ham ko'rinadi
  const showMoney = canSeeLogiMoney(s);
  const sp = await searchParams;
  const month = normMonth(sp.oy);
  const [y, m] = month.split("-").map(Number);
  const from = new Date(y!, m! - 1, 1), to = new Date(y!, m!, 1);
  const canPrice = canDo(s, "logistika", "pay");
  const canApprove = canDo(s, "logistika", "pay_approve");
  const monthAgo = new Date(Date.now() - 30 * 86_400_000);
  // Bo'limsiz havola (bildirishnoma, menyu): tasdiqlovchi — tasdiqlash joyiga, qolganlar — reyslar va narxga
  const bolim: SectionKey = (SECTIONS as readonly string[]).includes(sp.bolim ?? "") ? (sp.bolim as SectionKey)
    : OLD_SECTIONS[sp.bolim ?? ""] ?? (sp.view === "hisob" ? "hisob" : !sp.driver && canApprove && !canPrice ? "oylik" : "reyslar");
  const view = bolim === "hisob" ? "hisob" : "tabel";
  const canLedger = canDo(s, "logistika", "ledger");
  const [openTrips, monthTrips, full, masters, vehicles, payees] = await Promise.all([
    // Narxsiz (Reyslar va narx) yoki tasdiq kutayotgan (Oylik hisoblash) reyslar — boshqa oylarda qolganini ko'rsatish uchun sanalari
    bolim === "reyslar" || bolim === "oylik"
      ? db.trip.findMany({ where: { ...(bolim === "reyslar" ? unpricedWhere() : pendingApprovalWhere()), ...(sp.driver ? { driverId: sp.driver } : {}) }, select: { deliveredAt: true } })
      : Promise.resolve([]),
    payTrips({ status: "DELIVERED", deliveredAt: { gte: from, lt: to }, ...(sp.driver ? { driverId: sp.driver } : {}) }, 3000),
    // Yoqilg'i qoldig'i mashina bo'yicha — oyning hamma reysidan (haydovchi filtri qoldiqni buzmasin)
    driverLedger(from, to),
    // Usta puli: muddatlilari va ochiqlari hammasi, yopilganlari — oxirgi 30 kun
    db.mechanicRequest.findMany({
      where: { payee: { not: null }, tripId: null, problem: { in: [...MASTER_PROBLEMS] }, OR: [{ status: { in: ["DEFERRED", "NEW", "APPROVED"] } }, { createdAt: { gte: monthAgo } }] },
      orderBy: [{ dueAt: "asc" }, { createdAt: "desc" }], take: 60,
      select: { id: true, createdAt: true, payee: true, problem: true, amount: true, status: true, dueAt: true, note: true, vehicle: { select: { plate: true } } },
    }),
    db.vehicle.findMany({ where: { isActive: true }, select: { id: true, plate: true }, orderBy: { plate: "asc" } }),
    db.mechanicRequest.findMany({ where: { payee: { not: null }, tripId: null }, distinct: ["payee"], select: { payee: true }, orderBy: { payee: "asc" }, take: 200 }),
  ]);

  // Qo'lda yozuvlar: oy ro'yxati (bekor qilinganlari ham) — oylik uchun; tasdiq kutayotganlarining sanasi — boshqa oylar havolasi uchun
  const kesim = sp.kesim === "transport" ? "transport" : "haydovchi";
  const [openEntries, monthEntries, staff, avto, extVehicles] = await Promise.all([
    bolim === "oylik" ? db.logisticsEntry.findMany({ where: { ...pendingEntryWhere(), ...(sp.driver ? { driverId: sp.driver } : {}) }, select: { date: true } }) : Promise.resolve([]),
    bolim === "oylik" ? entryRows({ date: { gte: from, lt: to }, ...(sp.driver ? { driverId: sp.driver } : {}) }, 2000) : Promise.resolve([] as EntryRow[]),
    bolim === "oylik" && kesim === "haydovchi" ? driverEmployees({ activeOnly: true }) : Promise.resolve([]),
    bolim === "oylik" && kesim === "transport" && showMoney ? avtoReport(from, to) : Promise.resolve(null),
    bolim === "oylik" && kesim === "transport" ? db.vehicle.findMany({ where: { external: true }, select: { id: true } }) : Promise.resolve([]),
  ]);
  const liveEntries = monthEntries.filter((e) => !e.cancelledAt);
  // Shu oyda (haydovchi tanlansa — uniki) ish boshqaruvchi tasdig'ini kutayotganlar
  const waitTrips = canApprove ? monthTrips.filter((r) => r.pricedAt && r.payType && !r.approvedAt).map((r) => r.id) : [];
  const waitEntries = canApprove ? liveEntries.filter((e) => e.pay > 0 && e.payType && !e.approvedAt).map((e) => e.id) : [];

  // Hisob varag'i: sana filtri (ro'yxat tepasida) — tayyor davr yoki dan/gacha; bo'lmasa tanlangan oy. Oydan boshqa davr
  // bo'lsa varaq shu davr uchun alohida hisoblanadi (gaz qoldig'i baribir mashina bo'yicha PAY_SINCE dan)
  const ranged = view === "hisob" && !!(sp.davr || sp.dan || sp.gacha);
  const hisobRange = parseDayRange({ davr: sp.davr, dan: sp.dan, gacha: sp.gacha, oy: month });
  // Logistika boshlig'i (`spend`): summalarsiz ham logistika kassasi qoldig'ini ko'radi va o'zi chiqim qiladi (Logistika moliya)
  const canSpend = canDo(s, "logistika", "spend");
  const [hisobFull, qoldiqNow] = await Promise.all([
    ranged ? driverLedger(hisobRange.from, hisobRange.to) : Promise.resolve(full),
    view === "hisob" && (showMoney || canSpend) ? logiQoldiqNow().then((x) => x.qoldiq) : Promise.resolve(null),
  ]);
  // Mashina varag'i (tab) — butun hisobdan filtr (qoldiq baribir mashina bo'yicha hisoblangan)
  const sheetRows = view === "hisob" ? hisobFull.rows.filter((r) => (!sp.transport || r.vehicleId === sp.transport) && (!sp.driver || r.driverId === sp.driver)) : [];
  // «Qisman» filtri (`?qisman=1`): to'ldirilmagan (mashina, haydovchi, km, haq) yoki ehtimoliy takror qatorlar — to'ldirib chiqish uchun
  const needsFill = (r: (typeof sheetRows)[number]) => r.partial.length > 0 || !!r.dup;
  const partialN = sheetRows.filter(needsFill).length;
  const onlyPartial = sp.qisman === "1";
  const ledgerRows = onlyPartial ? sheetRows.filter(needsFill) : sheetRows;
  const ledger = view === "hisob" ? { rows: ledgerRows, total: ledgerTotals(ledgerRows) } : null;
  // Qator qo'shish: hisob varag'i huquqi (logistika, dispetcher) yoki reys narxi huquqi (avvalgi «Qo'lda yozuvlar»)
  const canAddRow = canLedger || canPrice;
  const balances = fuelBalances(full.rows);
  const cur = today().slice(0, 7);
  const ledgerOpts: LedgerOptions | null = view === "hisob" ? await ledgerOptions(canAddRow, month === cur ? balances : []) : null;
  // Tablar: faol o'z transporti va shu davrda qatori borlari (ko'chadan mashina ham)
  const sheetCount = new Map<string, number>();
  for (const r of hisobFull.rows) if (!sp.driver || r.driverId === sp.driver) sheetCount.set(r.vehicleId, (sheetCount.get(r.vehicleId) ?? 0) + 1);
  const sheetTabs = ledgerOpts ? [...new Map([
    ...ledgerOpts.vehicles.map((v) => [v.id, v.plate] as const),
    ...hisobFull.rows.filter((r) => sheetCount.has(r.vehicleId)).map((r) => [r.vehicleId, r.plate] as const),
  ])].sort((a, b) => a[1].localeCompare(b[1])) : [];
  const balOf: BalMap = new Map(full.rows.map((r) => [r.id, { after: r.balAfter, unit: r.unit }]));
  const balById = new Map(balances.map((b) => [b.vehicleId, b]));
  // Haydovchi oxirgi yurgan mashinalari (yangisi oldin) — jadvaldagi qoldiq ustuni uchun
  const driverVehicles = new Map<string, string[]>();
  for (const r of [...full.rows].reverse()) {
    if (!r.driverId) continue;
    const list = driverVehicles.get(r.driverId) ?? [];
    if (!list.includes(r.vehicleId)) list.push(r.vehicleId);
    driverVehicles.set(r.driverId, list);
  }

  // Haydovchilar bo'yicha oy jami
  const byDriver = new Map<string, { id: string; name: string; trips: number; km: number; wait: number; hours: number; turns: number; fuelL: number; fuelM3: number; sum: number; unpriced: number }>();
  for (const r of monthTrips) {
    const d = byDriver.get(r.driverId) ?? { id: r.driverId, name: r.driver, trips: 0, km: 0, wait: 0, hours: 0, turns: 0, fuelL: 0, fuelM3: 0, sum: 0, unpriced: 0 };
    d.trips++; d.km += r.km; d.wait += r.vehicleType === "MIXER" ? r.waitMin ?? 0 : 0; d.hours += r.workHours ?? 0; d.turns += r.drumTurns ?? 0;
    // Norma birligi bo'yicha alohida: dizel — l, metan — m³ («Dizel + metan» reysda ikkalasi)
    if (r.fuelUnit === "m³") d.fuelM3 += r.fuelNorm ?? 0; else d.fuelL += r.fuelNorm ?? 0;
    d.fuelM3 += r.gasNorm ?? 0;
    if (r.pricedAt) d.sum += r.amount ?? 0; else d.unpriced++;
    byDriver.set(r.driverId, d);
  }
  // Reys bo'lib ochilmagan ish — Hisob varag'i qatorlari (qo'lda yozilgan va Realizatsiyadan tushgan). Haydovchisi yozilmagani — alohida qatorda
  const handRows = bolim === "reyslar" ? full.rows.filter((r) => r.kind === "entry" && (!sp.driver || r.driverId === sp.driver)) : [];
  const NO_DRIVER = "-";
  for (const r of handRows) {
    const id = r.driverId ?? NO_DRIVER;
    const d = byDriver.get(id) ?? { id, name: r.driver ?? "Haydovchi yozilmagan", trips: 0, km: 0, wait: 0, hours: 0, turns: 0, fuelL: 0, fuelM3: 0, sum: 0, unpriced: 0 };
    d.trips += r.trips; d.km += r.km; d.hours += r.workHours ?? 0; d.fuelL += r.useExtra ?? 0;
    if (r.unit === "m³") d.fuelM3 += r.use ?? 0; else d.fuelL += r.use ?? 0;
    if (r.pay > 0) d.sum += r.pay; else d.unpriced++;
    byDriver.set(id, d);
  }
  const drivers = [...byDriver.values()].sort((a, b) => Number(a.id === NO_DRIVER) - Number(b.id === NO_DRIVER) || b.sum - a.sum || b.trips - a.trips || a.name.localeCompare(b.name));
  const picked = sp.driver ? drivers.find((d) => d.id === sp.driver) ?? null : null;
  const qs = (o: { oy?: string; driver?: string | null; bolim?: SectionKey; transport?: string | null; kesim?: "transport" | null }) => {
    const b = o.bolim ?? bolim;
    const p = new URLSearchParams({ bolim: b, oy: o.oy ?? month });
    const driver = o.driver === undefined ? sp.driver : o.driver, tr = o.transport === undefined ? sp.transport : o.transport;
    const k = o.kesim === undefined ? (kesim === "transport" ? "transport" : null) : o.kesim;
    if (driver) p.set("driver", driver);
    if (b === "hisob" && tr) p.set("transport", tr);
    // Hisob varag'i ichida (mashina tablari) sana filtri saqlanadi; oy almashtirilsa — tushib qoladi
    if (b === "hisob" && bolim === "hisob" && o.oy === undefined) for (const k of ["davr", "dan", "gacha"] as const) if (sp[k]) p.set(k, sp[k]!);
    if (b === "oylik" && k) p.set("kesim", k);
    return `/logistika/tabel?${p}`;
  };
  // Oylik hisoblash: BARCHA faol haydovchi (reysi yo'q, ECO'ga ulanmagani ham) — reys haqi va qo'lda yozilgan haq:
  // oylikka (vedomost), naqd (kassa) va hali hal bo'lmagani. Ro'yxatda yo'q (ko'chadan, ishdan ketgan) — shu oyda haqi bo'lsa, pastda
  const plateOf = new Map(vehicles.map((v) => [v.id, v.plate]));
  const { rows: payRows, total: payTotal } = driverPayRows({ staff, entries: liveEntries, trips: monthTrips, plates: plateOf, driverId: sp.driver });
  const payMap = new Map(payRows.map((r) => [r.id, r]));
  // Ro'yxatdan tashqaridagilar: ko'chadan chaqirilgan yoki faol emas — belgisi bilan
  const outsideIds = payRows.filter((r) => r.outside).map((r) => r.id);
  const outsideInfo = new Map(outsideIds.length ? (await db.employee.findMany({ where: { id: { in: outsideIds } }, select: { id: true, external: true } })).map((e) => [e.id, e.external ? "ko'chadan" : "faol emas"]) : []);
  const earned = payEarned;
  const pickedName = picked?.name ?? (sp.driver ? payMap.get(sp.driver)?.name ?? null : null);
  const openMasters = masters.filter((m) => m.status === "DEFERRED" || m.status === "NEW" || m.status === "APPROVED").length;
  // Oy tanlash — oyga bog'liq bo'limlarda (oy jami, reyslar, hisob varag'i)
  const monthNav = (
    <div className="flex items-center gap-1 text-sm">
      {sp.driver && <Link href={qs({ driver: null })} className="mr-2 text-blue-700 hover:underline">Hamma haydovchilar</Link>}
      <Link href={qs({ oy: shiftMonth(month, -1) })} scroll={false} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Oldingi oy"><ChevronLeft size={16} /></Link>
      <span className="font-medium">{monthTitle(month)}</span>
      {month < cur && <Link href={qs({ oy: shiftMonth(month, 1) })} scroll={false} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Keyingi oy"><ChevronRight size={16} /></Link>}
    </div>
  );
  // Karta paneli (`?karta=`): varaqning joriy havolasi + karta/tur/qator parametrlari
  const hisobLabel = ranged ? hisobRange.label : monthTitle(month);
  const cardHref = (p: Record<string, string>) => {
    const u = new URLSearchParams(qs({ bolim: "hisob" }).split("?")[1]);
    for (const [k, v] of Object.entries(p)) u.set(k, v);
    return `/logistika/tabel?${u}`;
  };
  const karta = view === "hisob" && ledger && isCardKey(sp.karta) && (showMoney || PUBLIC_CARDS.includes(sp.karta)) ? sp.karta : null;
  const cardDrill = karta && ledger ? ledgerCardDrill(karta, sp.tur ?? null, ledger.rows, null, hisobLabel, cardHref) : null;
  const cardBack = karta ? cardHref({ karta, ...(sp.tur ? { tur: sp.tur } : {}) }) : "";
  const detailRow = karta && sp.qator ? ledger?.rows.find((r) => r.id === sp.qator) ?? null : null;
  const monthTitleText = picked ? `${picked.name} — ${monthTitle(month)}` : monthTitle(month);

  return (
    // Hisob varag'i — keng Excel varaq: qobiqning eni cheklovi va yon bo'shliqlari olinadi (`data-wide`, app-shell)
    <div {...(bolim === "hisob" ? { "data-wide": "" } : {})}>
      <PageHeader title="Haydovchilar tabeli" info="Yetkazilgan reyslar va Hisob varag'i qatorlari o'zi tushadi · narx va to'lov turini dispetcher qo'yadi · ish boshqaruvchi tasdiqlaydi: naqd — kassa, oylik — Ish haqi" />

      <Tabs scroll={false} current={bolim} items={[
        { key: "usta", label: "Remont usta puli", href: qs({ bolim: "usta" }), icon: Wrench, ...(openMasters ? { count: openMasters } : {}) },
        { key: "reyslar", label: "Reyslar va narx", href: qs({ bolim: "reyslar" }), icon: Route },
        { key: "hisob", label: "Hisob varag'i", href: qs({ bolim: "hisob" }), icon: FileSpreadsheet },
        { key: "oylik", label: "Oylik hisoblash", href: qs({ bolim: "oylik" }), icon: Calculator },
      ]} />

      {/* ── Remont usta puli: joyida (tasdiq → kassa) yoki N kunda (muddat kuni eslatma va tasdiq) ── */}
      {bolim === "usta" && <Card padded={false}>
        <div id="usta" className="scroll-mt-20 px-5 pt-5">
          <CardHeader title="Remont usta puli" icon={Wrench}
            info="Ta'mir, vulkanizatsiya, zapchast. Joyida berish — ish boshqaruvchi tasdiqlaydi, kassa beradi. N kunda berish — muddat kuni «… ga remont puli berish vaqti keldi» eslatmasi keladi va tasdiqqa o'tadi"
            action={canApprove ? <Link href="/mexanik-sorovlar?tab=NEW" className="text-sm text-blue-700 hover:underline">Tasdiqlash — Mexanik so&apos;rovlari</Link> : undefined} />
          {canPrice && <div className="pb-4"><MasterPayForm vehicles={vehicles} payees={payees.map((p) => p.payee!).filter(Boolean)} problems={MASTER_PROBLEMS} /></div>}
        </div>
        {(() => {
          // Muddatli qarzlar usta bo'yicha: soni, jami, eng yaqin muddat
          const due = new Map<string, { n: number; sum: number; dueAt: Date }>();
          for (const m of masters.filter((x) => x.status === "DEFERRED" && x.dueAt)) {
            const g = due.get(m.payee!) ?? { n: 0, sum: 0, dueAt: m.dueAt! };
            g.n++; g.sum += Number(m.amount); if (m.dueAt! < g.dueAt) g.dueAt = m.dueAt!;
            due.set(m.payee!, g);
          }
          const days = (d: Date) => Math.max(0, Math.ceil((d.getTime() - Date.now()) / 86_400_000));
          return (
            <>
              {due.size > 0 && (
                <div className="flex flex-wrap gap-2 px-5 pb-3">
                  {[...due].map(([payee, g]) => (
                    <div key={payee} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                      <div className="font-medium">{payee}</div>
                      <div className="text-xs text-slate-500">{g.n} ta xarajat · <span className="font-semibold tabular text-slate-800">{money(g.sum)}</span> · {date(g.dueAt)} ({days(g.dueAt)} kun qoldi)</div>
                    </div>
                  ))}
                </div>
              )}
              {masters.length === 0 ? <div className="px-5 pb-5 text-sm text-slate-500">Usta puli yozuvlari yo&apos;q</div> : (
                <Table>
                  <thead><tr><Th>Sana</Th><Th>Usta</Th><Th>Transport</Th><Th>Turi</Th><Th right>Summa</Th><Th>Holat</Th><Th>Izoh</Th></tr></thead>
                  <tbody>
                    {masters.map((m) => (
                      <Tr key={m.id}>
                        <Td className="text-sm whitespace-nowrap tabular">{dateTime(m.createdAt)}</Td>
                        <Td className="text-sm font-medium">{m.payee}</Td>
                        <Td className="text-sm">{m.vehicle?.plate ?? "—"}</Td>
                        <Td className="text-sm">{m.problem}</Td>
                        <Td right className="font-semibold tabular">{money(Number(m.amount))}</Td>
                        <Td>
                          <Badge color={MECH_STATUS_COLOR[m.status]}>{MECH_STATUS_LABEL[m.status]}</Badge>
                          {m.status === "DEFERRED" && m.dueAt && <div className="mt-0.5 text-[11px] text-slate-500">muddat {date(m.dueAt)}</div>}
                        </Td>
                        <Td className="max-w-56 truncate text-sm text-slate-600">{noSerial(m.note)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </>
          );
        })()}
      </Card>}

      {/* ── Hisob varag'i (dispetcher Excel'i ko'rinishida): har mashina — alohida varaq ── */}
      {bolim === "hisob" && ledger && ledgerOpts && <Section title={ranged ? `${picked ? `${picked.name} — ` : ""}${hisobRange.label}` : monthTitleText} className="mt-0" action={monthNav}>
        {/* Eng tepada — kirim va chiqim: logistika moliyasi zavod kassasidan alohida (summalar faqat `canSeeLogiMoney`) */}
        <LedgerSummary total={ledger.total} money={showMoney} qoldiqNow={qoldiqNow} label={hisobLabel}
          href={(k) => cardHref({ karta: k })} kassaHref="/logistika/moliya" />
        {cardDrill && karta && <DrillPanel drill={cardDrill} closeHref={sp.tur ? cardHref({ karta }) : qs({})} partHref={cardPartHref(karta, cardHref)} />}
        {detailRow && <LedgerRowDetail r={detailRow} closeHref={cardBack} showMoney={showMoney}
          editHref={canLedger && detailRow.kind === "trip" ? `${qs({})}&tahrir=${detailRow.id}` : null} />}
        <DayRangeBar base="/logistika/tabel" range={hisobRange} keep={{ bolim: "hisob", transport: sp.transport, driver: sp.driver }} />
        {(partialN > 0 || onlyPartial) && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <Link href={onlyPartial ? qs({}) : `${qs({})}&qisman=1`} scroll={false}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-medium ${onlyPartial ? "border-amber-400 bg-amber-100 text-amber-900" : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"}`}>
              <PencilLine size={14} /> {onlyPartial ? `Faqat qisman: ${partialN} ta — hammasini ko'rsatish` : `Qisman qatorlar: ${partialN} ta — to'ldirish uchun ko'rsatish`}
            </Link>
            <span className="text-xs text-slate-500">mashina, haydovchi, km yoki haq yozilmagan; «Takror?» — Realizatsiyadan tushgan qator bilan shu kun, shu mashinada boshqa qator bor</span>
          </div>
        )}
        <Tabs scroll={false} current={sp.transport ?? "all"} className="[&_a]:tabular" items={[
          { key: "all", label: "Hammasi", href: qs({ transport: null }), count: [...sheetCount.values()].reduce((a, n) => a + n, 0) },
          ...sheetTabs.map(([id, plate]) => ({ key: id, label: plate, href: qs({ transport: id }), ...(sheetCount.get(id) ? { count: sheetCount.get(id) } : {}) })),
        ]} />
        {/* Qator qo'shish va qatorni tahrirlash oynasi ro'yxatlarni bitta joydan oladi */}
        <LedgerFormsProvider options={ledgerOpts} canPay={canPrice}>
          <LedgerSheet rows={ledger.rows} month={month} showDriver={!picked} showPlate={!sp.transport} canEdit={canLedger} money={showMoney} openTrip={sp.tahrir ?? null}
            vehicleId={sp.transport ?? null}
            file={`Hisob varag'i ${ranged ? hisobRange.label : month}${picked ? ` ${picked.name}` : ""}${sp.transport ? ` ${sheetTabs.find(([id]) => id === sp.transport)?.[1] ?? ""}` : ""}`} />
          {canAddRow && <div className="mt-3"><LedgerRowForm vehicleId={sp.transport ?? null} clientToken={crypto.randomUUID()} /></div>}
        </LedgerFormsProvider>
      </Section>}

      {/* ── Reyslar va narx: haydovchilar bo'yicha oy, haydovchi tanlansa — uning reyslari ── */}
      {bolim === "reyslar" && <Section title={monthTitleText} className="mt-0" action={monthNav} info={<>
        <p>Yoqilg&apos;i normasi: km × 100 km normasi + ishlagan soat × turib ishlash normasi (metan — m³, dizel — l).</p>
        <p>Yetkazilgan reyslar va Hisob varag&apos;idagi qatorlar (qo&apos;lda yozilgan, Realizatsiyadan tushgan) {date(new Date(y!, m!, 0))} gacha.</p>
        <p>Haydovchi ustiga bosing — reyslari ochiladi, haq shu yerda qo&apos;yiladi. «Haydovchi yozilmagan» — Hisob varag&apos;ida haydovchisi tanlanmagan qatorlar.</p>
      </>}>
        <OtherMonths label="Boshqa oylarda narxsiz reys" dates={openTrips.map((t) => t.deliveredAt!)} month={month} href={(oy) => qs({ oy })} />
        {picked ? (
          <Card padded={false}>
            <TripRows rows={monthTrips} entries={handRows} canPrice={canPrice} canEdit={canLedger} bal={balOf} />
          </Card>
        ) : (
          <Card padded={false}>
            <Table>
              <thead><tr><Th>Haydovchi</Th><Th right>Reys</Th><Th right>Km</Th><Th right>Kutish</Th><Th right>Ishlagan soat</Th><Th right>Aylantirish</Th><Th right>Yoqilg&apos;i normasi</Th><Th right>Yoqilg&apos;i qoldig&apos;i</Th><Th right>Narxsiz</Th><Th right>Summa</Th></tr></thead>
              <tbody>
                {drivers.length === 0 && <Empty text="Bu oyda reys ham, Hisob varag'ida qator ham yo'q" icon={Users} />}
                {drivers.map((d) => (
                  <Tr key={d.id}>
                    <Td><Link href={d.id === NO_DRIVER ? `${qs({ bolim: "hisob" })}&qisman=1` : qs({ driver: d.id })} className={d.id === NO_DRIVER ? "text-amber-800 hover:underline" : "font-medium hover:underline"}>{d.name}</Link></Td>
                    <Td right className="tabular">{d.trips}</Td>
                    <Td right className="tabular">{fmtNum(d.km, 0)}</Td>
                    <Td right className="tabular">{hours(d.wait || null)}</Td>
                    <Td right className="tabular">{d.hours ? fmtNum(d.hours, 1) : "—"}</Td>
                    <Td right className="tabular">{d.turns || "—"}</Td>
                    <Td right className="tabular">{[d.fuelL ? `${fmtNum(d.fuelL, 0)} l` : null, d.fuelM3 ? `${fmtNum(d.fuelM3, 0)} m³` : null].filter(Boolean).join(" + ") || "—"}</Td>
                    <Td right className="tabular text-sm">
                      {(driverVehicles.get(d.id) ?? []).map((vid) => balById.get(vid)).filter((b) => !!b && b.vehicleId !== NO_VEHICLE).map((b) => b!).map((b) => (
                        <div key={b.vehicleId} className="whitespace-nowrap"><span className="text-xs text-slate-500">{b.plate}</span> <Bal v={b.closing} unit={b.unit} /></div>
                      ))}
                    </Td>
                    <Td right>{d.unpriced ? <Badge color="amber">{d.unpriced}</Badge> : <span className="text-slate-400">0</span>}</Td>
                    <Td right className="font-semibold tabular">{money(d.sum)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        )}
      </Section>}

      {/* ── Oylik hisoblash: BARCHA haydovchi (reys haqi + qo'lda haq: oylikka / naqd) va BARCHA transport (kirim, chiqim, foyda) ── */}
      {bolim === "oylik" && <Section title={`Oylik hisoblash: ${pickedName && kesim === "haydovchi" ? `${pickedName} — ` : ""}${monthTitle(month)}`} className="mt-0" action={monthNav}>
        <Tabs scroll={false} current={kesim} className="w-fit" items={[
          { key: "haydovchi", label: "Haydovchilar", href: qs({ kesim: null }), icon: Users },
          { key: "transport", label: "Transport", href: qs({ kesim: "transport", driver: null }), icon: Truck },
        ]} />
        {kesim === "haydovchi" && <>
        <OtherMonths label="Boshqa oylarda tasdiq kutmoqda" dates={[...openTrips.map((t) => t.deliveredAt!), ...openEntries.map((e) => e.date)]} month={month} href={(oy) => qs({ oy })} />
        <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4 [&>*]:min-w-0">
          <StatCard label="Oylikka (tasdiqlangan)" value={money(payTotal.payroll)} hint="oy yakuni vedomostiga tushadi" icon={Calculator} tone="success" />
          <StatCard label="Naqd berildi" value={money(payTotal.cashPaid)} hint={payTotal.cashDesk ? `kassada kutmoqda ${money(payTotal.cashDesk)}` : "kassadan"} icon={Coins} tone="info" />
          <StatCard label="Tasdiq kutmoqda" value={money(payTotal.payrollWait + payTotal.cashWait)} hint={`oylik ${money(payTotal.payrollWait)} · naqd ${money(payTotal.cashWait)}`} icon={ShieldCheck} tone={payTotal.payrollWait + payTotal.cashWait ? "warning" : "default"} />
          <StatCard label="Narxsiz" value={payTotal.unpriced} hint={payTotal.unpriced ? `taklif bo'yicha ${money(payTotal.unpricedSum)}` : "hammasi narxlangan"} icon={Timer} tone={payTotal.unpriced ? "warning" : "default"} href={qs({ bolim: "reyslar" })} />
        </div>
        {payRows.length === 0 ? <Card><Empty text="Faol haydovchi yo'q (Otdel kadr → haydovchi lavozimi)" icon={Users} /></Card> : (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <InfoButton title="Oylik hisoblash">
                <p>Hamma faol haydovchi — reysi yo&apos;q yoki ECO&apos;ga ulanmagani ham.</p>
                <p>Reys tizimga tushmagan ishni <Link href={qs({ bolim: "hisob" })} className="text-blue-700 hover:underline">Hisob varag&apos;i → «Qator qo&apos;shish»</Link> bilan yozing.</p>
                <p>Oklad, avans va ushlanmalar bilan to&apos;liq oylik — Ish haqi bo&apos;limida.</p>
              </InfoButton>
              <div className="flex flex-wrap items-center gap-2">
              {waitTrips.length > 0 && <ApproveButton ids={waitTrips} label={`Reys haqini tasdiqlash (${waitTrips.length})`} />}
              {waitEntries.length > 0 && <ApproveButton ids={waitEntries} label={`Qo'lda haqni tasdiqlash (${waitEntries.length})`} entry />}
              <ExcelButton file={`Haydovchilar oyligi ${month}`} sheets={[{ name: "Oylik hisoblash", rows: [...payRows, payTotal].map((r) => ({
                Haydovchi: r.name, ECO: r === payTotal ? "" : r.eco == null ? outsideInfo.get(r.id) ?? "" : r.eco ? "ulangan" : "ulanmagan", Transport: r.plate ?? "",
                Reys: r.trips, "Qo'lda yozuv": r.manual, "Oylikka (tasdiqlangan)": r.payroll, "Oylik — tasdiq kutmoqda": r.payrollWait,
                "Naqd berildi": r.cashPaid, "Naqd — kassada": r.cashDesk, "Naqd — tasdiq kutmoqda": r.cashWait, "Narxsiz reys": r.unpriced, "Narxsiz, taklif": r.unpricedSum,
                "Jami hisoblangan": earned(r),
              })) }]} />
              </div>
            </div>
            <Card padded={false}>
              <Table>
                <thead><tr><Th>Haydovchi</Th><Th right>Reys</Th><Th right>Qo&apos;lda</Th><Th right>Oylikka</Th><Th right>Oylik — tasdiqda</Th><Th right>Naqd berildi</Th><Th right>Naqd — kassada</Th><Th right>Naqd — tasdiqda</Th><Th right>Narxsiz</Th><Th right>Jami hisoblangan</Th></tr></thead>
                <tbody>
                  {[...payRows, payTotal].map((r, i, all) => {
                    const isTotal = r === payTotal;
                    const cell = (v: number, cls = "") => <Td right className={`tabular ${cls}`}>{v ? money(v) : <span className="text-slate-300">—</span>}</Td>;
                    return (
                      <Fragment key={r.id || "jami"}>
                        {r.outside && !isTotal && !all[i - 1]?.outside && (
                          <tr><td colSpan={10} className="bg-slate-50 px-4 py-1.5 text-xs font-medium text-slate-500">Ro&apos;yxatdan tashqari — shu oyda reysi yoki haqi bor (ko&apos;chadan chaqirilgan, faol emas)</td></tr>
                        )}
                        <Tr className={isTotal ? "bg-slate-50 font-semibold" : undefined}>
                          <Td>
                            {isTotal ? "Jami" : <>
                              <Link href={qs({ bolim: "oylik", driver: r.id })} scroll={false} className="font-medium hover:underline">{r.name}</Link>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                                {r.eco == null ? <Badge color="slate" dot={false}>{outsideInfo.get(r.id) ?? "ro'yxatda yo'q"}</Badge>
                                  : r.eco ? <Badge color="green" dot={false}>ECO</Badge> : <Badge color="amber" dot={false}>ECO&apos;siz</Badge>}
                                {r.plate && <span className="tabular">{r.plate}</span>}
                              </div>
                            </>}
                          </Td>
                          <Td right className="tabular">{r.trips || <span className="text-slate-300">0</span>}</Td>
                          <Td right className="tabular">{r.manual || <span className="text-slate-300">0</span>}</Td>
                          {cell(r.payroll, "font-semibold text-emerald-700")}
                          {cell(r.payrollWait, "text-amber-700")}
                          {cell(r.cashPaid)}
                          {cell(r.cashDesk, "text-blue-700")}
                          {cell(r.cashWait, "text-amber-700")}
                          <Td right className="tabular">{r.unpriced ? <span className="text-amber-700">{r.unpriced} ta · {money(r.unpricedSum)}</span> : <span className="text-slate-300">—</span>}</Td>
                          <Td right className="font-semibold tabular">{money(earned(r))}</Td>
                        </Tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </Table>
            </Card>
            {/* Haydovchi tanlangan: har reys — summa, to'lov turi (oylik / naqd) va holati; qo'lda yozuvlari alohida */}
            {sp.driver && pickedName && (
              <Card padded={false} className="mt-4">
                <div className="px-5 pt-5">
                  <CardHeader title={`${pickedName} — reyslar va to'lov turi`} icon={Route}
                    info="Oylik — tasdiqlangach oy yakuni vedomostiga tushadi; naqd — tasdiqlangach kassa beradi"
                    action={<Link href={qs({ driver: null })} scroll={false} className="text-sm text-blue-700 hover:underline">Hamma haydovchilar</Link>} />
                </div>
                {monthTrips.length === 0 ? <div className="px-5 pb-5 text-sm text-slate-500">Bu oyda tizimda yetkazilgan reysi yo&apos;q</div> : (
                <Table>
                  <thead><tr><Th>Sana · transport</Th><Th>Obyekt</Th><Th right>Km</Th><Th right>Reys haqi</Th><Th>To&apos;lov turi</Th><Th>Holat</Th>{waitTrips.length > 0 && <Th right>Qaror</Th>}</tr></thead>
                  <tbody>
                    {[...monthTrips].reverse().map((r) => {
                      const [color, text] = !r.pricedAt ? ["amber", "Narxsiz"] as const
                        : !r.payType ? ["green", "Oylikka (eski tartib)"] as const
                        : !r.approvedAt ? ["amber", "Tasdiq kutilmoqda"] as const
                        : r.payType === "PAYROLL" ? ["green", "Oylikka tasdiqlangan"] as const
                        : r.cashStatus === "PAID" ? ["green", "Kassa berdi"] as const : ["blue", "Kassa kutilmoqda"] as const;
                      return (
                        <Tr key={r.id}>
                          <Td className="text-sm"><Link href={`/trips/${r.id}`} className="font-medium whitespace-nowrap tabular hover:underline">{dateTime(r.deliveredAt)}</Link><div className="text-xs text-slate-500">{r.plate}</div></Td>
                          <Td className="max-w-56 truncate text-sm">{r.customer}</Td>
                          <Td right className="tabular">{fmtNum(r.km, 0)}</Td>
                          <Td right className="tabular">{r.pricedAt ? <span className="font-semibold">{money(r.amount ?? 0)}</span> : <span className="text-slate-400" title="Taklif">{money(r.suggested)}</span>}</Td>
                          <Td>{r.pricedAt ? <Badge color={r.payType === "CASH" ? "amber" : "blue"} dot={false}>{r.payType ? PAY_TYPE_LABEL[r.payType] : "Oylik"}</Badge> : <span className="text-slate-300">—</span>}</Td>
                          <Td><Badge color={color}>{text}</Badge>{r.rejectReason && !r.pricedAt && <div className="mt-0.5 text-[11px] text-red-600">Rad etildi: {r.rejectReason}</div>}</Td>
                          {waitTrips.length > 0 && <Td right>{waitTrips.includes(r.id) && <div className="flex flex-wrap items-center justify-end gap-1"><ApproveButton ids={[r.id]} label="Tasdiqlash" /><RejectPayForm tripId={r.id} /></div>}</Td>}
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
                )}
                {liveEntries.some((e) => e.pay > 0) && <>
                  <div className="border-t border-slate-100 px-5 pt-4 text-sm font-semibold text-slate-700">Qo&apos;lda yozilgan haq</div>
                  <EntryTable rows={liveEntries.filter((e) => e.pay > 0)} approve={waitEntries} />
                </>}
              </Card>
            )}
          </>
        )}
        </>}

        {kesim === "transport" && !showMoney && (
          <Callout tone="info" title="Logistika moliya">Transport bo&apos;yicha kirim, chiqim va foyda — Logistika moliyada (direktor, ish boshqaruvchi va mexanik ko&apos;radi).</Callout>
        )}
        {kesim === "transport" && avto && (() => {
          // Transport: kirim (dastavka haqi + qo'lda kirim), chiqim (yoqilg'i, haydovchi haqi, ta'mir/zapchast, boshqa), foyda —
          // Tahlil → Avtotransport bilan bitta manba (`avtoReport`). Ko'chadan mashina — faqat shu oyda harakati bo'lsa, pastda
          const ext = new Set(extVehicles.map((v) => v.id));
          const manualBy = new Map<string, { pay: number; rev: number }>();
          for (const e of liveEntries) {
            if (!e.vehicleId) continue;
            const x = manualBy.get(e.vehicleId) ?? { pay: 0, rev: 0 };
            x.pay += e.pay; x.rev += e.revenue; manualBy.set(e.vehicleId, x);
          }
          const noVehicle = liveEntries.filter((e) => !e.vehicleId && e.pay > 0).reduce((a, e) => a + e.pay, 0);
          const moved = (r: typeof avto.total) => r.trips || r.fuelSum || r.pay || r.repair || r.other || r.revenue;
          const rows = [...avto.rows.filter((r) => !ext.has(r.id)), ...avto.rows.filter((r) => ext.has(r.id) && moved(r))];
          const t = avto.total;
          const cell = (v: number, cls = "") => <Td right className={`tabular ${cls}`}>{v ? money(v) : <span className="text-slate-300">—</span>}</Td>;
          return (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4 [&>*]:min-w-0">
                <StatCard label="Kirim" value={money(t.revenue)} hint="dastavka haqi + qo'lda kirim" icon={TrendingUp} tone="success" />
                <StatCard label="Chiqim" value={money(t.total)} hint="yoqilg'i, haydovchi haqi, ta'mir, boshqa" icon={Coins} tone="warning" />
                <StatCard label="Foyda" value={money(t.profit)} icon={Calculator} tone={t.profit < 0 ? "danger" : "info"} />
                <StatCard label="Transport" value={rows.filter((r) => !ext.has(r.id)).length} hint={`${t.trips} reys · ${fmtNum(t.km, 0)} km`} icon={Truck} href="/logistika/transport" />
              </div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500"><InfoButton title="Transport">
                  <p>Hamma faol transport — reysi yo&apos;q oyda ham.</p>
                  <p>Yoqilg&apos;i — zapravka summasi; haydovchi haqi — reys haqi + qo&apos;lda haq.</p>
                </InfoButton>{noVehicle ? ` Transportsiz qo'lda haq ${money(noVehicle)} — transport foydasiga kirmaydi.` : ""}</p>
                <ExcelButton file={`Transport oylik hisobi ${month}`} sheets={[{ name: "Transport", rows: [...rows, t].map((r) => ({
                  Transport: r.plate, Turi: r.type, Reys: r.trips, Km: r.km, Kirim: r.revenue, "Shundan qo'lda kirim": manualBy.get(r.id)?.rev ?? 0,
                  "Yoqilg'i": r.fuelSum, "Haydovchi haqi": r.pay, "Shundan qo'lda haq": manualBy.get(r.id)?.pay ?? 0, "Ta'mir / zapchast": r.repair, "Vulkanizator, yo'l, kassa": r.other,
                  "Jami chiqim": r.total, Foyda: r.profit, "Ko'chadan": ext.has(r.id) ? "ha" : "",
                })) }]} />
              </div>
              <Card padded={false}>
                <Table>
                  <thead><tr><Th>Transport</Th><Th right>Reys</Th><Th right>Km</Th><Th right>Kirim</Th><Th right>Yoqilg&apos;i</Th><Th right>Haydovchi haqi</Th><Th right>Ta&apos;mir / zapchast</Th><Th right>Vulkanizator, yo&apos;l, kassa</Th><Th right>Jami chiqim</Th><Th right>Foyda</Th></tr></thead>
                  <tbody>
                    {[...rows, t].map((r, i, all) => {
                      const isTotal = r === t, m = manualBy.get(r.id), outside = ext.has(r.id);
                      return (
                        <Fragment key={r.id}>
                          {outside && !ext.has(all[i - 1]?.id ?? "") && (
                            <tr><td colSpan={10} className="bg-slate-50 px-4 py-1.5 text-xs font-medium text-slate-500">Ko&apos;chadan chaqirilgan mashinalar — shu oyda reysi bor</td></tr>
                          )}
                          <Tr className={isTotal ? "bg-slate-50 font-semibold" : undefined}>
                            <Td>{isTotal ? "Jami" : <><Link href={`/logistika/transport/${r.id}`} className="font-medium tabular hover:underline">{r.plate}</Link><div className="text-xs text-slate-500">{[r.type, r.model].filter(Boolean).join(" · ")}</div></>}</Td>
                            <Td right className="tabular">{r.trips || <span className="text-slate-300">0</span>}</Td>
                            <Td right className="tabular">{r.km ? fmtNum(r.km, 0) : <span className="text-slate-300">—</span>}</Td>
                            <Td right className="tabular">{r.revenue ? money(r.revenue) : <span className="text-slate-300">—</span>}{m?.rev ? <div className="text-[11px] font-normal text-slate-500">qo&apos;lda {money(m.rev)}</div> : null}</Td>
                            {cell(r.fuelSum)}
                            <Td right className="tabular">{r.pay ? money(r.pay) : <span className="text-slate-300">—</span>}{m?.pay ? <div className="text-[11px] font-normal text-slate-500">qo&apos;lda {money(m.pay)}</div> : null}</Td>
                            {cell(r.repair)}
                            {cell(r.other)}
                            {cell(r.total, "font-semibold")}
                            <Td right className={`font-semibold tabular ${r.profit < 0 ? "text-red-600" : r.profit > 0 ? "text-emerald-700" : "text-slate-400"}`}>{money(r.profit)}</Td>
                          </Tr>
                        </Fragment>
                      );
                    })}
                  </tbody>
                </Table>
              </Card>
            </>
          );
        })()}
      </Section>}
    </div>
  );
}

/**
 * Hisob varag'i tepasidagi yig'ma — logistika hisobi (`lib/logistics-balance.ts`): Tushum, Xarajat, Haydovchilar oyligi, Qoldiq
 * (tushum − xarajat − oylik) va 01.11.2026 dan beri qoldiq. Har karta bosiladi (`?karta=`) — tarkibi va yozuvlari.
 * Hammasi varaq ustunlaridan (2026-11-28): Qoldiq = «Foyda» ustunining jami; filtrda — shu qatorlar. Summa huquqisizlarga
 * (dispetcher, logistika) — summasiz ko'rsatkichlar; logistika boshlig'iga (`spend`) qoldiq ham.
 */
function LedgerSummary({ total: t, money: showMoney, qoldiqNow, label, href, kassaHref }: {
  total: LedgerTotals; money: boolean; qoldiqNow: number | null; label: string; href: (k: string) => string; kassaHref: string;
}) {
  const join = (xs: [string, number][]) => xs.filter(([, v]) => Math.abs(v) >= 1).map(([k, v]) => `${k} ${moneyShort(v)}`).join(" · ");
  const nowCard = qoldiqNow != null
    ? <StatCard label="Qoldiq — 1-noyabrdan beri" value={moneyShort(qoldiqNow)} hint="tushum − xarajat − oylik · hozirgi" icon={Landmark} tone={qoldiqNow < 0 ? "danger" : "brand"} href={kassaHref} />
    : null;
  if (!showMoney) {
    return (
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4 [&>*]:min-w-0">
        <StatCard label="Reys" value={fmtNum(t.trips, 0)} hint={`${t.rows} qator · ${label}`} icon={Route} tone="info" href={href("reys")} />
        <StatCard label="Probeg" value={`${fmtNum(t.km, 0)} km`} hint={t.hours ? `baraban ${fmtNum(t.hours, 1)} soat` : undefined} icon={Truck} href={href("probeg")} />
        <StatCard label="Yoqilg'i" value={[t.useGas ? `${fmtNum(t.useGas, 0)} m³` : null, t.useDt ? `${fmtNum(t.useDt, 0)} l` : null].filter(Boolean).join(" + ") || "—"} hint={`sarf (norma) · zapravka ${fmtNum(t.refuel, 0)}`} icon={Fuel} href={href("yoqilgi")} />
        <StatCard label="Haydovchi haqi" value={money(t.pay)} icon={Coins} tone="success" href={href("oylik")} />
        {nowCard}
      </div>
    );
  }
  const delivery = t.revBank + t.revCash + t.revDebt;
  // Varaq ustunlaridan — filtrsiz butun logistika, mashina/haydovchi varag'ida shu qatorlar
  const b = balanceOf(t);
  const { tushum, xarajat, oylik, qoldiq } = b;
  const xHint = join((Object.entries(b.xarajatByGroup) as [string, number][]).map(([k, v]) => [k.toLowerCase(), v]));
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-5 [&>*]:min-w-0">
      <StatCard label="Tushum" value={moneyShort(tushum)} icon={ArrowDownLeft} tone="success" href={href("tushum")}
        hint={join([["dostavka", delivery], ["zavod uchun", t.revOther]]) || label} />
      <StatCard label="Xarajat" value={moneyShort(xarajat)} icon={ArrowUpRight} tone="warning" href={href("xarajat")} hint={xHint || label} />
      <StatCard label="Haydovchilar oyligi" value={moneyShort(oylik)} hint={`reys haqi · ${fmtNum(t.trips, 0)} reys`} icon={Coins} href={href("oylik")} />
      <StatCard label="Qoldiq" value={moneyShort(qoldiq)} hint={`= Foyda ustuni jami · ${label}`} icon={Calculator} tone={qoldiq < 0 ? "danger" : "info"} href={href("jami")} />
      {nowCard ?? <StatCard label="Logistika moliya" value="Ochish" hint="kirim-chiqim jurnali" icon={Landmark} href="/logistika/moliya" />}
    </div>
  );
}

/**
 * Hisob varag'i: tab va qo'lda qator formasi uchun — faol o'z transporti (asosiy haydovchi, yoqilg'i normasi va qoldig'i,
 * oxirgi zapravka narxi), haydovchilar va oldingi qo'lda qatorlardagi joy/yuk nomlari (taklif ro'yxati).
 * `sheet` — joriy oy varag'idagi qoldiqlar: shu oyda qatori bor mashinada forma varaqdagi raqamni ko'rsatadi, qolganiga hisoblanadi.
 */
async function ledgerOptions(withForm: boolean, sheet: FuelBalance[]): Promise<LedgerOptions> {
  const [list, drivers, recent, sites, prices] = await Promise.all([
    db.vehicle.findMany({
      where: { isActive: true, external: false, hiddenAt: null }, orderBy: { plate: "asc" },
      select: { id: true, plate: true, mainDriverId: true, fuelType: true, fuelNormL100: true, idleNormPerHour: true, gasNormPer100: true, gasIdlePerHour: true, drivers: { where: { isActive: true }, select: { id: true } } },
    }),
    withForm ? driverEmployees({ activeOnly: true }) : Promise.resolve([]),
    withForm ? db.logisticsEntry.findMany({ where: { cancelledAt: null, OR: [{ pickup: { not: null } }, { dropoff: { not: null } }, { cargo: { not: null } }] }, orderBy: { createdAt: "desc" }, take: 300, select: { pickup: true, dropoff: true, cargo: true } }) : Promise.resolve([]),
    withForm ? db.site.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { name: true }, take: 500 }) : Promise.resolve([]),
    withForm ? db.fuelLog.findMany({ where: { cancelledAt: null, pricePerL: { gt: 0 } }, orderBy: { date: "desc" }, distinct: ["fuelType"], select: { fuelType: true, pricePerL: true } }) : Promise.resolve([]),
  ]);
  const price = new Map(prices.map((p) => [p.fuelType, Number(p.pricePerL)]));
  const now = new Date(), onSheet = new Map(sheet.map((b) => [b.vehicleId, b]));
  const balAt = withForm ? await fuelBalanceAt(list.map((v) => v.id).filter((id) => !onSheet.has(id)), new Date(now.getFullYear(), now.getMonth() + 1, 1)) : null;
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x?.trim()))].slice(0, 200);
  return {
    vehicles: list.map((v) => {
      const dual = v.fuelType === "DIESEL_METHANE", gas = dual || v.fuelType === "METHANE";
      // DT / gaz normasi alohida (Excel importidagi «DT norma», «Gaz norma»): metan mashinada asosiy norma — metan
      const pair = (a: unknown, b: unknown): [number, number] | null => (Number(a ?? 0) || Number(b ?? 0) ? [Number(a ?? 0), Number(b ?? 0)] : null);
      const unit = gas ? "m³" : "l", b = onSheet.get(v.id);
      return {
        id: v.id, plate: v.plate, driverId: mainDriverOf(v)?.id ?? null, unit, norm: fuelNormOf(v),
        // Kartada yoqilg'i turi yo'q mashina varaqda boshqa birlikda yurishi mumkin — unda qoldiq ko'rsatilmaydi
        bal: !balAt ? null : b ? (b.unit === unit ? b.closing : null) : Math.round(balAt(v) * 10) / 10 || 0,
        lastPrice: price.get(gas ? "METHANE" : v.fuelType ?? "DIESEL") ?? null,
        dt: v.fuelType === "METHANE" ? null : pair(v.fuelNormL100, v.idleNormPerHour),
        gas: dual ? pair(v.gasNormPer100, v.gasIdlePerHour) : v.fuelType === "METHANE" ? pair(v.fuelNormL100, v.idleNormPerHour) : null,
        dtPrice: price.get("DIESEL") ?? null, gasPrice: price.get("METHANE") ?? null,
      };
    }),
    drivers: drivers.map((d) => ({ id: d.id, name: d.fullName })),
    pickups: uniq(["Zavod", ...recent.map((r) => r.pickup)]),
    dropoffs: uniq([...recent.map((r) => r.dropoff), ...sites.map((x) => x.name)]),
    cargos: uniq(recent.map((r) => r.cargo)),
  };
}
