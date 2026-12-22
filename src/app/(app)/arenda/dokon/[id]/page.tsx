import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { Bell, CalendarClock, CalendarDays, ChevronLeft, ChevronRight, FileSignature, FileText, History, Link2Off, MessageCircle, Paperclip, Pencil, Phone, Printer, QrCode, Send, Trash2, TrendingUp, Undo2, Wallet, Zap } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { date, dateTime, fmtNum, money, opAt } from "@/lib/format";
import { formatPhone } from "@/lib/phone";
import { RENT_ELEC_CATEGORY, RENT_EXPENSE_CATEGORIES, RENT_METHOD_LABEL, RENT_PAY_STATUS_LABEL, RENT_PERIOD_LABEL, leaseDebts, rentPerM2, rentShopStates, currentMonth, monthKey, monthLabel, parseMonth, rentDays, rentTxEditData, shiftMonth, today, type RentDay } from "@/lib/rent";
import { elecLedger } from "@/lib/rent-elec";
import { LEASE_SOON_DAYS, RENT_FILE_ACCEPT, RENT_FILE_KINDS, RENT_FILE_MAX_MB, leaseDaysLeft } from "@/lib/rent-contract";
import { ConfirmButton } from "../../../payments/confirm-button";
import { ShopTxForm } from "../../arenda-forms";
import { RentTxEditButton } from "../../tx-edit";
import { EndLeaseForm, FileUploadForm, LeaseForm, PriceChangeForm } from "../../contract-forms";
import { reminderText, shopLedger } from "@/lib/rent-tenant";
import { botEnabled, botUsername } from "@/lib/telegram/api";
import { Badge, Callout, Card, CardHeader, DL, EmptyState, LinkButton, PageHeader, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import { cancelRentPriceChange, createRentTgLink, removeRentFileAction, sendRentReminderNow, stornoRentTx, unlinkRentTg } from "../../actions";
import { CopyButton } from "../../tenant-forms";

const cell = (v: number) => (Math.abs(v) < 0.005 ? "–" : fmtNum(v));

/**
 * Ijarachi (do'kon) kartasi: rekvizitlar, jami qarz, oyma-oy hisob, to'lovlar tarixi, Telegram ulash (QR)
 * va qarz eslatmasi (bot orqali yoki matnni nusxalab). Hisob qoidalari — `lib/rent-tenant.ts`.
 */
export default async function RentShopPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ oy?: string }> }) {
  const s = await requirePage("/arenda");
  const { id } = await params;
  const calMonth = parseMonth((await searchParams).oy) ?? currentMonth();
  const shop = await db.rentShop.findUnique({ where: { id } });
  if (!shop) notFound();
  const canShops = canDo(s, "arenda", "shops");
  const canCreate = canDo(s, "arenda", "create");
  // To'lovlar tarixidagi «Bekor qilish» va qalam (tuzatish) — Arenda → Jurnal tabidagi bilan bir amal (`stornoRentTx`, `editRentTx`)
  const canStorno = canDo(s, "arenda", "storno");
  const daily = shop.period === "DAILY";
  // Shartnomalar: joriy (amaldagi, bo'lmasa oxirgi) — karta shu bo'yicha; qolganlari «Oldingi ijarachilar»
  const leases = await db.rentLease.findMany({ where: { shopId: id }, orderBy: [{ startDate: "desc" }, { createdAt: "desc" }] });
  const active = leases.find((l) => l.status === "ACTIVE") ?? null;
  const curLease = active ?? leases[0] ?? null;
  const former = leases.filter((l) => l.id !== curLease?.id);
  const [ledger, txs, reminders, bot, days, debts, changes, files] = await Promise.all([
    shopLedger(id, curLease?.id ?? null),
    db.rentTx.findMany({ where: { shopId: id }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 100, include: { createdBy: { select: { fullName: true } }, lease: { select: { tenantName: true } } } }),
    db.rentReminder.findMany({ where: { shopId: id }, orderBy: { createdAt: "desc" }, take: 20 }),
    botEnabled() ? botUsername() : Promise.resolve(null),
    daily && curLease ? rentDays(shop, curLease.id, calMonth) : Promise.resolve([] as RentDay[]),
    leaseDebts(former.map((l) => l.id)),
    db.rentPriceChange.findMany({ where: { shopId: id }, orderBy: [{ fromMonth: "desc" }, { createdAt: "desc" }], take: 20 }),
    db.rentFile.findMany({ where: { shopId: id, removedAt: null }, orderBy: { createdAt: "desc" }, include: { lease: { select: { tenantName: true } } } }),
  ]);
  const now = currentMonth();
  const months = Array.from({ length: 15 }, (_, i) => shiftMonth(now, 2 - i)).map((m) => ({ key: monthKey(m), label: monthLabel(m) }));
  const priceMonths = Array.from({ length: 12 }, (_, i) => shiftMonth(now, i + 1)).map((m) => ({ key: monthKey(m), label: monthLabel(m) }));
  const shopOpt = { id, name: shop.name, location: shop.location, daily };
  const left = active ? leaseDaysLeft(active.endDate) : null;
  const elec = curLease ? await elecLedger(curLease.id) : { months: [], debt: 0 };
  const showElec = shop.electricityBilled || elec.months.length > 0;
  const debt = ledger.debt;
  // Kunlikda jami qarz oy oxirigacha bo'lgan kunlarni ham o'z ichiga oladi — kartada muddati o'tgani ko'rsatiladi
  const state = (await rentShopStates([shop])).get(id)!;
  const cur = ledger.months.find((m) => m.key === monthKey(currentMonth()));
  const lastPay = txs.find((t) => t.type === "INCOME" && !t.cancelledAt);
  const linkUrl = bot && shop.tgLinkToken ? `https://t.me/${bot}?start=ijara_${shop.tgLinkToken}` : null;
  const qr = linkUrl && !shop.tgChatId ? await QRCode.toString(linkUrl, { type: "svg", margin: 1, width: 168, errorCorrectionLevel: "M" }) : null;
  const text = debt > 1 || ledger.elecDebt > 1 ? await reminderText(shop, ledger) : null;
  const phone = shop.phone ? formatPhone(shop.phone) : null;

  return (
    <div>
      <PageHeader
        back={{ href: "/arenda?tab=qarzdorlar", label: "Arenda" }}
        title={shop.name}
        subtitle={<>{shop.location}{shop.tenantName ? ` · ${shop.tenantName}` : ""}{!shop.isActive && <> · <Badge color="amber">bo&apos;sh joy</Badge></>}</>}
        action={<>
          {curLease && <LinkButton href={`/arenda/dokon/${id}/shartnoma?lease=${curLease.id}`} variant="secondary"><FileSignature size={16} /> Shartnoma</LinkButton>}
          <LinkButton href={`/arenda/dokon/${id}/akt${curLease ? `?lease=${curLease.id}` : ""}`} variant="secondary"><FileText size={16} /> Akt-sverka</LinkButton>
          {canShops && <LinkButton href={`/arenda?tab=dokonlar&edit=${id}`} variant="secondary"><Pencil size={16} /> Tahrirlash</LinkButton>}
        </>}
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {daily
          ? <StatCard label="Muddati o'tgan qarz" value={money(state.overdue)} icon={Wallet} tone={state.overdue > 1 ? "danger" : "success"} hint={`${RENT_PAY_STATUS_LABEL[state.status]} · oy oxirigacha hisob ${money(Math.max(0, debt))}`} href="#hisob" />
          : <StatCard label="Jami qarz" value={debt < -1 ? `avans ${money(-debt)}` : money(Math.max(0, debt))} icon={Wallet} tone={debt > 1 ? "danger" : "success"} hint={`${RENT_PAY_STATUS_LABEL[state.status]} · ${ledger.unpaid.length} ta oy to'liq to'lanmagan${shop.payDay ? ` · to'lov kuni ${shop.payDay}-sana` : ""}`} href="#hisob" />}
        <StatCard label={`Shu oy (${monthLabel(currentMonth())}) qoldig'i`} value={cur ? money(Math.max(0, cur.left)) : "hisob ochilmagan"} icon={CalendarClock} hint={cur ? `hisob ${money(cur.due)}, tushgan ${money(cur.paid)}` : undefined} href="#hisob" />
        <StatCard label="Oxirgi to'lov" value={lastPay ? money(lastPay.amount) : "—"} hint={lastPay ? `${date(lastPay.date)} · ${RENT_METHOD_LABEL[lastPay.method]}` : "to'lov yozilmagan"} href="#tolovlar" />
        <StatCard label={daily ? "Kunlik summa (andoza)" : "Oylik summa (andoza)"} value={money(Number(shop.bankAmount) + Number(shop.cashAmount))} hint={`perechisleniye ${fmtNum(shop.bankAmount)}, naqd ${fmtNum(shop.cashAmount)}`} href="#shartnoma" />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {canCreate && active && (
            <Card>
              <CardHeader title="To'lov qabul qilish" icon={Wallet} info={daily ? "Kunlik ijara — qaysi kun uchun to'lov ekanini tanlang." : "Oldindan bir necha oyga to'lasa — «Necha oyga» ni tanlang: summa oylarga bo'linadi, kvitansiya bitta."} />
              <ShopTxForm shop={shopOpt} month={monthKey(now)} months={months} />
            </Card>
          )}
          {daily && days.length > 0 && <DaysCalendar id={id} month={calMonth} days={days} />}
          <div id="hisob" className="scroll-mt-20"><Card padded={false}>
            <div className="p-5 pb-0"><CardHeader title={`Oyma-oy hisob${curLease?.tenantName ? ` — ${curLease.tenantName}` : ""}`} info={`Har oy: to'lashi kerak (perechisleniye + naqd), shu oy uchun tushgan va qoldiq. Ortiqcha to'lov — avans.${former.length ? " Oldingi ijarachilar hisobi — pastda alohida." : ""}`} /></div>
            {ledger.months.length === 0 ? <div className="p-5 pt-0"><EmptyState title="Hisob yo'q" text="Oy varag'i ochilganda yoki Excel'dan import qilinganda shu yerda chiqadi." /></div> : (
              <Table>
                <thead><tr><Th>Oy</Th><Th right>Perechisleniye</Th><Th right>Naqd</Th><Th right>Jami</Th><Th right>Tushgan</Th><Th right>Qoldiq</Th></tr></thead>
                <tbody>
                  {ledger.months.map((m) => (
                    <Tr key={m.key}>
                      <Td><Link href={`/arenda?oy=${m.key}`} className="hover:underline">{m.label}</Link>{m.note && <span className="block text-xs text-slate-500">{m.note}</span>}</Td>
                      <Td right>{cell(m.bankDue)}</Td>
                      <Td right>{cell(m.cashDue)}</Td>
                      <Td right className="font-medium">{cell(m.due)}</Td>
                      <Td right className="text-emerald-700">{cell(m.paid)}</Td>
                      <Td right className={`font-semibold ${m.left > 1 ? "text-red-600" : m.left < -1 ? "text-emerald-700" : "text-slate-400"}`}>{m.left < -1 ? `avans ${fmtNum(-m.left)}` : cell(m.left)}</Td>
                    </Tr>
                  ))}
                  <Tr className="bg-slate-50/70">
                    <Td className="font-semibold">Jami</Td><Td /><Td />
                    <Td right className="font-semibold">{cell(ledger.due)}</Td>
                    <Td right className="font-semibold text-emerald-700">{cell(ledger.paid)}</Td>
                    <Td right className={`font-bold ${debt > 1 ? "text-red-600" : "text-emerald-700"}`}>{debt < -1 ? `avans ${fmtNum(-debt)}` : cell(debt)}</Td>
                  </Tr>
                </tbody>
              </Table>
            )}
          </Card></div>

          {showElec && (
            <Card padded={false}>
              <div className="p-5 pb-0"><CardHeader title="Svet hisobi" icon={Zap}
                description={Number(shop.elecFixed) > 0 ? `Shartnoma bo'yicha oylik: ${money(shop.elecFixed)}` : undefined}
                info="Ijaradan alohida: summasi (hisoblagich × tarif + ustama yoki shartnoma bo'yicha) − berilgan (kassaga svet to'lovi + litsevoyga)."
                action={<span className={`text-sm font-semibold tabular-nums ${elec.debt > 1 ? "text-red-600" : "text-emerald-700"}`}>{elec.debt > 1 ? `qarz ${money(elec.debt)}` : elec.debt < -1 ? `avans ${money(-elec.debt)}` : "qarz yo'q"}</span>} /></div>
              {elec.months.length === 0 ? <div className="p-5 pt-0 text-sm text-slate-500">Hali svet hisobi yo&apos;q — «Arenda → Svet» varag&apos;ida ko&apos;rsatkich kiritiladi.</div> : (
                <Table>
                  <thead><tr><Th>Oy</Th><Th right>kVt</Th><Th right>Summasi</Th><Th right>Berilgan</Th><Th right>Qoldiq</Th></tr></thead>
                  <tbody>
                    {elec.months.slice(0, 12).map((m) => (
                      <Tr key={m.key}>
                        <Td><Link href={`/arenda?tab=svet&oy=${m.key}`} className="hover:underline">{monthLabel(m.month)}</Link></Td>
                        <Td right>{m.kwh ? fmtNum(m.kwh, 1) : "–"}</Td>
                        <Td right>{cell(m.sum)}</Td>
                        <Td right className="text-emerald-700">{cell(m.paid)}</Td>
                        <Td right className={`font-semibold ${m.left > 1 ? "text-red-600" : m.left < -1 ? "text-emerald-700" : "text-slate-400"}`}>{cell(m.left)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          )}

          <div id="tolovlar" className="scroll-mt-20"><Card padded={false}>
            <div className="p-5 pb-0"><CardHeader title="To'lovlar tarixi" info="Ijarachidan arenda kassasiga tushgan pul. Xato yozuv qalam bilan tuzatiladi; bekor qilingan yozuv chizilgan holda qoladi." /></div>
            {txs.length === 0 ? <div className="p-5 pt-0"><EmptyState title="To'lov yo'q" text="Arenda sahifasidagi «Kirim» tugmasi bilan yoziladi." /></div> : (
              <Table>
                <thead><tr><Th>Sana</Th><Th>Qaysi oy / kun uchun</Th><Th>Usul</Th><Th right>Summa</Th><Th>Kim yozdi</Th><Th></Th></tr></thead>
                <tbody>
                  {txs.map((t) => (
                    <Tr key={t.id} className={t.cancelledAt ? "opacity-50 line-through" : undefined}>
                      <Td className="whitespace-nowrap">{opAt(t.date, t.createdAt)}</Td>
                      <Td>{t.day ? `${date(t.day)} kun` : t.month ? monthLabel(t.month) : "—"}{t.type === "EXPENSE" ? <span className="ml-1 text-xs text-slate-500">(chiqim: {t.category})</span> : t.category === RENT_ELEC_CATEGORY && <span className="ml-1"><Badge color="amber">svet</Badge></span>}</Td>
                      <Td>{RENT_METHOD_LABEL[t.method]}</Td>
                      <Td right className={t.type === "INCOME" ? "font-semibold text-emerald-700" : "font-semibold text-red-600"}>{t.type === "INCOME" ? "+" : "−"}{fmtNum(t.amount)}</Td>
                      <Td className="text-xs text-slate-500">{t.createdBy.fullName}{t.lease && t.leaseId !== curLease?.id && t.lease.tenantName ? ` · ${t.lease.tenantName} (sobiq)` : ""}{t.batchId ? " · bir necha oyga" : ""}{t.note ? ` · ${t.note}` : ""}{t.cancelReason ? ` · bekor: ${t.cancelReason}` : ""}</Td>
                      <Td>
                        <div className="flex items-center gap-3">
                          {t.type === "INCOME" && <Link href={`/arenda/kvitansiya/${t.id}`} title="Kvitansiyani chop etish" className="inline-flex items-center gap-1 text-xs text-slate-500 no-underline hover:text-slate-900"><Printer size={13} /> Kvitansiya</Link>}
                          {canStorno && !t.cancelledAt && <RentTxEditButton tx={rentTxEditData({ ...t, shop: { name: shop.name, period: shop.period } })} months={months} expenseCats={RENT_EXPENSE_CATEGORIES} />}
                          {canStorno && !t.cancelledAt && <ConfirmButton action={stornoRentTx.bind(null, t.id)} label={<><Undo2 size={13} className="mr-1 inline" />Bekor qilish</>} question={t.batchId ? "Bir necha oyga bo'lingan to'lov — hamma qismi bekor qilinsinmi?" : "Bekor qilinsinmi?"} reason="required" okText="Bekor qilindi" className="text-xs text-slate-500 no-underline hover:text-red-600" />}
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card></div>
        </div>

        <div className="space-y-4">
          <div id="shartnoma" className="scroll-mt-20"><Card>
            <CardHeader title={active ? "Ijarachi va shartnoma" : "Bo'sh joy"} icon={FileSignature}
              description={active ? undefined : "Joy hozir ijarada emas — yangi ijarachi bilan shartnoma oching."} />
            {active && left !== null && left <= LEASE_SOON_DAYS && (
              <div className="mb-3"><Callout tone={left < 0 ? "danger" : "warning"} title={left < 0 ? `Shartnoma muddati ${-left} kun oldin tugagan` : left === 0 ? "Shartnoma bugun tugaydi" : `Shartnoma tugashiga ${left} kun qoldi`}>
                Uzaytirish — «Tahrirlash» da tugash sanasini o&apos;zgartiring; ijarachi ketsa — «Joyni bo&apos;shatish».
              </Callout></div>
            )}
            <DL items={[
              ...(active ? [
                { k: "Shartnoma", v: <>{active.no ? `№ ${active.no} · ` : ""}{date(active.startDate)} — {active.endDate ? date(active.endDate) : "muddatsiz"}</> },
                ...(Number(active.deposit) > 0 ? [{ k: "Zaklad", v: money(active.deposit) }] : []),
                ...(active.note ? [{ k: "Kelishuv", v: active.note }] : []),
              ] : []),
              { k: "F.I.O. / mas'ul", v: shop.tenantName ?? <span className="text-slate-400">kiritilmagan</span> },
              { k: "Telefon", v: phone ? <a href={`tel:${shop.phone}`} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><Phone size={13} /> {phone}</a> : <span className="text-slate-400">kiritilmagan</span> },
              { k: "INN", v: shop.inn ?? <span className="text-slate-400">—</span> },
              { k: "Joy", v: shop.location },
              { k: "Maydoni", v: shop.area ? <>{fmtNum(shop.area, 2)} m²{rentPerM2(shop) ? <span className="text-slate-500"> · 1 m² — {money(rentPerM2(shop)!)} ({RENT_PERIOD_LABEL[shop.period].toLowerCase()})</span> : null}</> : <span className="text-slate-400">kiritilmagan</span> },
              { k: "Svet", v: shop.electricityBilled ? <>alohida hisob{Number(shop.elecFixed) > 0 ? ` · shartnoma bo'yicha ${money(shop.elecFixed)}/oy` : ""}</> : "ijaraga kiritilgan" },
              ...(shop.note ? [{ k: "Izoh", v: shop.note }] : []),
            ]} />
            {canShops && active && (!shop.tenantName || !shop.phone) && <p className="mt-3 text-xs text-slate-500">Ijarachi va telefonni «Tahrirlash» orqali kiriting — eslatma matni shu bilan chiqadi.</p>}
            {canShops && (active ? (
              <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
                <details className="group">
                  <summary className="cursor-pointer text-sm font-medium text-brand-700 hover:underline">Ijarachini almashtirish</summary>
                  <div className="pt-3"><LeaseForm shopId={id} replace daily={daily} defaults={{ bankAmount: Number(shop.bankAmount), cashAmount: Number(shop.cashAmount), payDay: shop.payDay }} /></div>
                </details>
                <details className="group">
                  <summary className="cursor-pointer text-sm font-medium text-red-600 hover:underline">Joyni bo&apos;shatish</summary>
                  <div className="pt-3"><EndLeaseForm shopId={id} /></div>
                </details>
              </div>
            ) : (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <LeaseForm shopId={id} replace={false} daily={daily} defaults={{ bankAmount: Number(shop.bankAmount), cashAmount: Number(shop.cashAmount), payDay: shop.payDay }} />
              </div>
            ))}
          </Card></div>

          {former.length > 0 && (
            <div id="oldingi" className="scroll-mt-20"><Card>
              <CardHeader title="Oldingi ijarachilar" icon={History} info="Har ijarachining hisobi o'z shartnomasida: qarzi bo'lsa shu yerda to'lov qabul qilinadi." />
              <ul className="divide-y divide-slate-100 text-sm">
                {former.map((l) => {
                  const d = debts.get(l.id) ?? 0;
                  return (
                    <li key={l.id} className="py-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-medium text-slate-800">{l.tenantName ?? "Ijarachi ko'rsatilmagan"}</div>
                          <div className="text-xs text-slate-500">{date(l.startDate)} — {l.endedAt ? date(l.endedAt) : "…"}{l.endReason ? ` · ${l.endReason}` : ""}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`font-semibold tabular-nums ${d > 1 ? "text-red-600" : "text-slate-400"}`}>{d > 1 ? `qarz ${fmtNum(d)}` : d < -1 ? `avans ${fmtNum(-d)}` : "qarz yo'q"}</div>
                          <Link href={`/arenda/dokon/${id}/akt?lease=${l.id}`} prefetch={false} className="text-xs text-slate-500 hover:text-slate-900">Akt-sverka</Link>
                        </div>
                      </div>
                      {canCreate && d > 1 && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-medium text-brand-700 hover:underline">Qarzni qabul qilish</summary>
                          <div className="pt-2"><ShopTxForm shop={shopOpt} leaseId={l.id} month={monthKey(now)} months={months} /></div>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card></div>
          )}

          <Card>
            <CardHeader title="Narx o'zgarishi" icon={TrendingUp} info="Yangi narx tanlangan oy hisobi ochilganda o'zi qo'llanadi (do'kon andozasi ham yangilanadi)." />
            {changes.length > 0 && (
              <ul className="mb-3 divide-y divide-slate-100 text-sm">
                {changes.map((c) => (
                  <li key={c.id} className={`flex items-start justify-between gap-3 py-2 ${c.cancelledAt ? "opacity-50" : ""}`}>
                    <div>
                      <div className="font-medium text-slate-800">{monthLabel(c.fromMonth)} dan — {money(Number(c.bankAmount) + Number(c.cashAmount))}</div>
                      <div className="text-xs text-slate-500">perechisleniye {fmtNum(c.bankAmount)}, naqd {fmtNum(c.cashAmount)}{c.note ? ` · ${c.note}` : ""}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <Badge color={c.cancelledAt ? "slate" : c.appliedAt ? "green" : "blue"}>{c.cancelledAt ? "bekor qilingan" : c.appliedAt ? "qo'llangan" : "kutilmoqda"}</Badge>
                      {canShops && !c.appliedAt && !c.cancelledAt && <div className="mt-1"><ConfirmButton action={cancelRentPriceChange.bind(null, c.id)} label="Bekor qilish" question="Narx o'zgarishi bekor qilinsinmi?" okText="Bekor qilindi" className="text-xs text-slate-500 hover:text-red-600" /></div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {canShops && active ? <PriceChangeForm shopId={id} months={priceMonths} daily={daily} current={{ bankAmount: Number(shop.bankAmount), cashAmount: Number(shop.cashAmount) }} />
              : changes.length === 0 && <p className="text-sm text-slate-500">Rejalashtirilgan o&apos;zgarish yo&apos;q.</p>}
          </Card>

          <Card>
            <CardHeader title="Hujjatlar va suratlar" icon={Paperclip} info="Shartnoma skani, pasport nusxasi, do'kon rasmi — faqat Arenda bo'limi xodimlari ko'radi." />
            {files.length > 0 && (
              <ul className="mb-3 grid grid-cols-2 gap-2">
                {files.map((f) => {
                  const url = `/arenda/dokon/${id}/fayl/${f.id}`;
                  return (
                    <li key={f.id} className="overflow-hidden rounded-lg border border-slate-200">
                      <a href={url} target="_blank" rel="noopener" className="block">
                        {f.fileType.startsWith("image/")
                          // eslint-disable-next-line @next/next/no-img-element
                          ? <img src={url} alt={f.kind} className="h-24 w-full object-cover" />
                          : <div className="flex h-24 items-center justify-center bg-slate-50 text-slate-400"><FileText size={28} /></div>}
                      </a>
                      <div className="flex items-start justify-between gap-1 p-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-slate-800">{f.kind}</div>
                          <div className="truncate text-[11px] text-slate-500" title={f.fileName}>{dateTime(f.createdAt)}{f.lease?.tenantName ? ` · ${f.lease.tenantName}` : ""}</div>
                        </div>
                        {canShops && <ConfirmButton action={removeRentFileAction.bind(null, f.id)} label={<Trash2 size={13} />} title="Olib tashlash" question={`«${f.fileName}» ro'yxatdan olib tashlansinmi?`} okText="Olib tashlandi" className="shrink-0 text-slate-400 hover:text-red-600" />}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {canShops ? <FileUploadForm shopId={id} kinds={RENT_FILE_KINDS} accept={RENT_FILE_ACCEPT} maxMb={RENT_FILE_MAX_MB} /> : files.length === 0 && <p className="text-sm text-slate-500">Hujjat yuklanmagan.</p>}
          </Card>

          <Card>
            <CardHeader title="Telegram" icon={MessageCircle} info="Ijarachi botga ulansa, qarz eslatmasi o'zi boradi va u istalgan payt «qarz» deb yozib, holatini bila oladi." />
            {!botEnabled() ? (
              <Callout tone="warning" title="Bot sozlanmagan">Serverda TELEGRAM_BOT_TOKEN bo&apos;lmasa eslatma faqat qo&apos;lda (matnni nusxalab) yuboriladi.</Callout>
            ) : shop.tgChatId ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm"><Badge color="green">ulangan</Badge><span className="text-slate-500">{shop.tgLinkedAt ? dateTime(shop.tgLinkedAt) : ""}</span></div>
                <div className="flex flex-wrap gap-2">
                  {canCreate && debt > 1 && <ActionButton action={sendRentReminderNow.bind(null, id)}><Send size={15} /> Eslatma yuborish</ActionButton>}
                  {canShops && <ActionButton action={unlinkRentTg.bind(null, id)} variant="ghost" className="text-slate-500"><Link2Off size={15} /> Uzish</ActionButton>}
                </div>
              </div>
            ) : linkUrl ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-600">Ijarachi QR ni telefoni bilan skanerlaydi (yoki havolani ochadi) va botda <b>«Start»</b> ni bosadi — chat shu do&apos;konga ulanadi.</p>
                {qr && <div className="mx-auto w-fit rounded-lg border border-slate-200 bg-white p-2" dangerouslySetInnerHTML={{ __html: qr }} />}
                <div className="flex flex-wrap gap-2"><CopyButton text={linkUrl} label="Havolani nusxalash" /></div>
              </div>
            ) : canShops ? (
              <ActionButton action={createRentTgLink.bind(null, id)} variant="secondary"><QrCode size={15} /> Ulash uchun QR yaratish</ActionButton>
            ) : <p className="text-sm text-slate-500">Hali ulanmagan.</p>}
          </Card>

          {text && (
            <Card>
              <CardHeader title="Eslatma matni" icon={Bell} description={shop.tgChatId ? "Bot shu matnni yuboradi." : "Ijarachi botga ulanmagan — matnni nusxalab Telegram yoki SMS orqali o'zingiz yuboring."} />
              <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-700">{text}</pre>
              <div className="mt-3 flex flex-wrap gap-2">
                <CopyButton text={text} label="Matnni nusxalash" />
                {shop.phone && <a href={`tel:${shop.phone}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"><Phone size={13} /> Qo&apos;ng&apos;iroq</a>}
              </div>
            </Card>
          )}

          <Card>
            <CardHeader title="Eslatmalar jurnali" />
            {reminders.length === 0 ? <p className="text-sm text-slate-500">Hali eslatma yuborilmagan.</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {reminders.map((r) => (
                  <li key={r.id} className="flex items-start justify-between gap-3 py-2">
                    <div>
                      <div className="font-medium text-slate-800">{dateTime(r.createdAt)} · {r.auto ? "avtomatik" : "qo'lda"}</div>
                      {r.error && <div className="text-xs text-red-600">{r.error}</div>}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tabular-nums">{fmtNum(r.debt)}</div>
                      <Badge color={r.ok ? "green" : "red"}>{r.ok ? "yetkazildi" : "yetmadi"}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Kunlik ijara kalendari: qaysi kun to'langan (yashil), qisman (sariq), to'lanmagan (qizil); kelgusi kunlar — kulrang. */
function DaysCalendar({ id, month, days }: { id: string; month: Date; days: RentDay[] }) {
  const now = today().getTime();
  const past = days.filter((d) => d.day.getTime() < now && !d.before);
  const full = past.filter((d) => d.paid >= d.due - 0.005).length;
  const unpaid = past.filter((d) => d.paid < 0.005).length;
  const lead = (days[0].day.getUTCDay() + 6) % 7; // dushanbadan boshlanadi
  const nav = (n: number) => `/arenda/dokon/${id}?oy=${monthKey(shiftMonth(month, n))}`;
  return (
    <Card>
      <CardHeader title="Kunlar bo'yicha to'lov" icon={CalendarDays}
        description={`${monthLabel(month)}: o'tgan ${past.length} kundan ${full} tasi to'liq to'langan, ${unpaid} tasi umuman to'lanmagan`}
        info="Kirimda «Qaysi kun uchun» tanlangan to'lovlar."
        action={<div className="flex items-center gap-1">
          <Link href={nav(-1)} aria-label="O'tgan oy" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><ChevronLeft size={16} /></Link>
          <Link href={nav(1)} aria-label="Keyingi oy" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><ChevronRight size={16} /></Link>
        </div>} />
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500">
        {["Du", "Se", "Ch", "Pa", "Ju", "Sh", "Ya"].map((w) => <div key={w} className="py-1 font-medium">{w}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`e${i}`} />)}
        {days.map((d) => {
          const t = d.day.getTime();
          const tone = d.paid >= d.due - 0.005 && d.paid > 0 ? "border-emerald-200 bg-emerald-50 text-emerald-800"
            : d.paid > 0 ? "border-amber-200 bg-amber-50 text-amber-800"
            : t < now && !d.before ? "border-red-200 bg-red-50 text-red-700"
            : "border-slate-200 bg-white text-slate-400";
          return (
            <div key={t} className={`rounded-lg border px-1 py-1.5 ${tone} ${t === now ? "ring-2 ring-slate-900/20" : ""}`} title={d.paid ? `${fmtNum(d.paid)} so'm` : "to'lanmagan"}>
              <div className="text-sm font-semibold">{d.day.getUTCDate()}</div>
              <div className="truncate tabular-nums">{d.paid ? fmtNum(d.paid) : t < now && !d.before ? "—" : ""}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
