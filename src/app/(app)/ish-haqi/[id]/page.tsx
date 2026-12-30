import { ExcelOnly } from "@/components/excel-export";
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requirePage } from "@/lib/page-guard";
import { db } from "@/lib/db";
import { dateTime, fmtNum, money as moneyText } from "@/lib/format";
import { glueNums } from "@/lib/num-text";
import { hoursShort, monthTitle } from "@/lib/davomat";
import { breakdownOf, canPayNoCash, canPayroll, canSeeRuns, runWithLines } from "@/lib/hr/payroll";
import { payAccounts } from "@/lib/mechanic-requests";
import { PAY_TYPE_LABEL, PAYROLL_KIND_LABEL, PAYROLL_STATUS_BADGE, PAYROLL_STATUS_LABEL } from "@/lib/hr/labels";
import { Badge, Callout, Card, CardHeader, InfoButton, LinkButton, PageHeader, StatCard, StatusSteps, Table, Td, Th, Tr } from "@/components/ui";
import { PayForm, RunActions, UnpayForm, type UnpayGroup } from "../forms";
import { CreditCard, FileSpreadsheet, Printer, Table2 } from "lucide-react";
import { Sheet, SheetHead, SheetTd, SheetTh, SheetTr, SheetFoot } from "@/components/ui/sheet";
import { SHEET_COLS, runSheet, type RunSheet } from "@/lib/hr/vedomost-sheet";
import { tripPayByEmployee } from "@/lib/driver-pay";
import { PayDesk, PayRowButton } from "./pay-desk";
import { EditSum } from "../edit-sum";
import { editNoCashPaidAction, unrefuseLineAction } from "../actions";
import { ConfirmButton } from "../../payments/confirm-button";
import { canLogiPay, canLogiWrite } from "@/lib/logistics-finance";
import { DriverGivenCell, driverGivenData } from "../driver-given";

/** Izoh ichidagi summa ikki qatorga bo'linmasin */
const money = (v: Parameters<typeof moneyText>[0]) => glueNums(moneyText(v));

const STEPS = [{ key: "DRAFT", label: "Hisoblandi" }, { key: "APPROVED", label: "Tasdiqlandi" }, { key: "PAID", label: "To'landi" }];

/** Vedomost: qatorlar (xodim bo'yicha hisob tafsiloti), tasdiq va kassadan to'lov. */
export default async function PayrollRunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string }> }) {
  const s = await requirePage("/ish-haqi");
  // Sekretar (faqat tabel / ushlanma / varaqlar) vedomostni to'g'ridan-to'g'ri havola bilan ham ochmasin
  if (!canSeeRuns(s)) redirect("/ish-haqi?denied=1");
  const { id } = await params;
  const sp = await searchParams;
  const run = await runWithLines(id);
  if (!run) notFound();
  const sheet = sp.view === "c2026" ? await runSheet(id) : null;
  const canPay = canPayroll(s, "pay") && run.status === "APPROVED";
  const accounts = canPay ? await payAccounts() : [];
  // Faqat hujjat uchun qatorlar kassadan to'lanmaydi — tasdiqda o'zi kassasiz «berildi»
  const unpaid = run.lines.filter((l) => !l.paidAt && !l.refusedAt && !l.docOnly && Number(l.net) > 0);
  const refused = run.lines.filter((l) => l.refusedAt && !l.paidAt);
  const refusedSum = refused.reduce((x, l) => x + Number(l.net ?? 0), 0);
  const canUnrefuse = canPayroll(s, "pay") && (run.status === "APPROVED" || run.status === "PAID");
  const docLines = run.lines.filter((l) => l.docOnly);
  const docNet = docLines.reduce((x, l) => x + Math.max(0, Number(l.net ?? 0)), 0);
  const n = (v: unknown) => Number(v ?? 0);
  const final = run.kind === "FINAL";
  // Haydovchining OYLIKKA yozilgan reys haqi — faqat ma'lumot: logistika hisobidan to'lanadi, «Qo'lga» ga kirmaydi.
  // Naqd reys haqi oy davomida kassadan beriladi — vedomostda hisoblanmaydi
  const tripAll = final ? await tripPayByEmployee(run.month) : new Map<string, never>();
  const tripPay = new Map(run.lines.flatMap((l) => { const t = tripAll.get(l.employee.id); return t && t.payroll > 0 ? [[l.employee.id, t] as const] : []; }));
  const tripSum = [...tripPay.values()].reduce((a, t) => a + t.payroll, 0);
  // Haydovchi oylik reys haqi — logistika hisobidan «Berildi / Berilmadi» («Qo'lga» ga kirmaydi, vedomost «Berdim» idan alohida)
  const logiPay = canLogiPay(s);
  const logiUndo = logiPay && canLogiWrite(s);
  const logiGiven = tripPay.size > 0 ? await driverGivenData(run.month, logiPay, canPayNoCash(s)) : null;
  // To'lovni bekor qilish (direktor): to'langan qatorlar to'lov (kassa chiqimi) bo'yicha guruhlanadi — chiqim bo'linmaydi
  const canUndo = canPayroll(s, "approve") && (run.status === "APPROVED" || run.status === "PAID");
  const paidLines = canUndo ? run.lines.filter((l) => l.paidAt) : [];
  const payTxs = paidLines.length
    ? new Map((await db.cashTransaction.findMany({
      where: { id: { in: [...new Set(paidLines.flatMap((l) => (l.cashTxId ? [l.cashTxId] : [])))] } },
      select: { id: true, date: true, cancelledAt: true, cashAccount: { select: { name: true } } },
    })).map((c) => [c.id, c]))
    : new Map<string, never>();
  const undoGroups: UnpayGroup[] = [];
  for (const l of paidLines) {
    const key = l.cashTxId ?? `line:${l.id}`;
    let g = undoGroups.find((x) => x.key === key);
    if (!g) {
      const ct = l.cashTxId ? payTxs.get(l.cashTxId) : undefined;
      g = { key, amount: 0, lines: [], label: ct ? `${dateTime(ct.date)} · ${ct.cashAccount.name}${ct.cancelledAt ? " · chiqim kassada bekor qilingan" : ""}` : `${dateTime(l.paidAt!)} · kassasiz berilgan` };
      undoGroups.push(g);
    }
    g.amount += n(l.paid);
    g.lines.push({ id: l.id, fullName: l.employee.fullName });
  }
  // Kassasiz berilgan summani tuzatish; avans / alohida to'lov — oy yakuni yopilgan bo'lsa u ham tuzatiladi
  const canEditPaid = canPayNoCash(s) && (run.status === "APPROVED" || run.status === "PAID");
  // Kassir: jadvalning o'zida har qatorda «Berdim» (kassa tanlovi jadval ustida)
  const DeskWrap = ({ children }: { children: ReactNode }) => canPay && unpaid.length > 0
    ? <PayDesk runId={run.id} accounts={accounts} needBank={unpaid.some((l) => n(l.cardAmount) > 0)} allowNoCash={canPayNoCash(s)}>{children}</PayDesk>
    : <>{children}</>;
  const sum = (k: "base" | "leavePay" | "sickPay" | "bonus" | "penalty" | "gross" | "incomeTax" | "inps" | "advanceDeducted" | "employerTax") => run.lines.reduce((x, l) => x + n(l[k]), 0);

  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/ish-haqi", label: "Ish haqi" }} title={`${run.docNo} · ${PAYROLL_KIND_LABEL[run.kind]}`} subtitle={`${monthTitle(run.month)} · ${run.lines.length} xodim${run.note ? ` · ${run.note}` : ""}`}
        action={<Badge color={PAYROLL_STATUS_BADGE[run.status]}>{PAYROLL_STATUS_LABEL[run.status]}</Badge>} />
      {run.status !== "CANCELLED" && <StatusSteps steps={STEPS} current={run.status} />}
      {run.rejectNote && run.status === "DRAFT" && <Callout tone="warning" title="Qoralamaga qaytarildi">{run.rejectNote}</Callout>}
      {run.status === "CANCELLED" && <Callout tone="danger" title="Bekor qilingan">{run.cancelReason}{run.cancelledAt ? ` · ${dateTime(run.cancelledAt)}` : ""}</Callout>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Hisoblangan" value={money(n(run.gross))} href="#qatorlar" />
        <StatCard label="Ushlanma (soliq, jarima, avans)" value={money(n(run.deductions))} href="#qatorlar" />
        <StatCard label="Qo'lga" value={money(n(run.net))} tone="brand" href="#qatorlar" hint={docLines.length ? `shundan hujjat uchun (pul berilmaydi): ${docLines.length} xodim · ${money(docNet)}` : undefined} />
        <StatCard label="To'langan" value={money(n(run.paid))} tone={n(run.paid) >= n(run.net) && n(run.net) > 0 ? "success" : "default"} hint={[refused.length ? `berilmadi: ${refused.length} xodim · ${money(refusedSum)}` : null, final ? `Ijtimoiy soliq (ish beruvchi): ${money(n(run.employerTax))}` : null].filter(Boolean).join(" · ") || undefined} href={canPay && unpaid.length > 0 ? "#tolash" : "#qatorlar"} />
      </div>

      <RunActions id={run.id} docNo={run.docNo} status={run.status} kind={run.kind} net={n(run.net) - n(run.paid)} paid={n(run.paid)} canCalc={canPayroll(s, "calc")} canApprove={canPayroll(s, "approve")} />
      {canUndo && <UnpayForm id={run.id} groups={undoGroups} />}

      {/* Excel C2026 ko'rinishi, eksport va imzo ustunli to'lov ro'yxatlari */}
      <div className="flex flex-wrap items-center gap-2">
        <LinkButton href={`/ish-haqi/${run.id}/chop?tur=naqd`} size="sm"><Printer size={14} /> Imzo varag&apos;i — naqd (chop etish)</LinkButton>
        <LinkButton href={sp.view === "c2026" ? `/ish-haqi/${run.id}` : `/ish-haqi/${run.id}?view=c2026`} variant={sp.view === "c2026" ? "primary" : "secondary"} size="sm"><Table2 size={14} /> {sp.view === "c2026" ? "Oddiy ko'rinish" : "C2026 ko'rinish (Excel kabi)"}</LinkButton>
        <ExcelOnly><a href={`/ish-haqi/${run.id}/excel`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50"><FileSpreadsheet size={14} /> Excel</a></ExcelOnly>

        {run.lines.some((l) => n(l.cardAmount) > 0) && <LinkButton href={`/ish-haqi/${run.id}/chop?tur=plastik`} variant="secondary" size="sm"><CreditCard size={14} /> Plastik ro&apos;yxati</LinkButton>}
      </div>
      {sheet && <C2026View sheet={sheet} />}

      {canPay && unpaid.length > 0 && (
        <Card>
          <div id="tolash" className="scroll-mt-20" />
          <CardHeader title="Kassadan to'lash — bir yo'la" info="Hammaga yoki belgilanganlarga bitta chiqim bilan. Bittadan berish — pastdagi jadvalda har xodim qatoridagi «Berdim». Har to'lov Kirim-Chiqimda «Ish haqi» chiqimi bo'lib yoziladi; kassa qoldig'i tekshiriladi" />
          <PayForm id={run.id} accounts={accounts} lines={unpaid.map((l) => ({ id: l.id, fullName: l.employee.fullName, net: n(l.net), card: n(l.cardAmount) }))} allowNoCash={canPayNoCash(s)} final={final} />
        </Card>
      )}

      <Card padded={false} className={sheet ? "hidden" : undefined}>
        <div id="qatorlar" className="scroll-mt-20" />
        <DeskWrap>
        <Table>
          <thead>
            <tr>
              <Th>Xodim</Th><Th>Turi / stavka</Th><Th right>Kun / soat</Th><Th right>Asosiy</Th>
              {final && <><Th right>Ta&apos;til / kasallik</Th><Th right>Bonus</Th><Th right>Jarima</Th><Th right>JShDS</Th><Th right>Avans</Th></>}
              <Th right>Qo&apos;lga</Th>
              {tripPay.size > 0 && <Th right><span title="Hisob varag'idagi haydovchi haqi — faqat oylikka yozilgani (naqd berilgani kirmaydi). Logistika hisobidan to'lanadi — «Qo'lga» ga kirmaydi">Reys haqi (logistika)</span></Th>}
              <Th>To&apos;lov</Th>
            </tr>
          </thead>
          <tbody>
            {run.lines.map((l) => {
              const b = breakdownOf(l.breakdown);
              return (
                <Tr key={l.id}>
                  <Td className="font-medium">
                    <Link href={`/employees/${l.employee.id}`} className="hover:underline">{l.employee.fullName}</Link>
                    <div className="text-xs font-normal text-slate-500">{l.employee.position}{l.employee.tabelNo ? ` · tabel ${l.employee.tabelNo}` : ""}</div>
                    {l.docOnly && <Badge color="slate">hujjat uchun</Badge>}
                    {b && (b.warnings.length > 0 || b.rules.length > 0 || b.manual.length > 0 || b.advances.length > 0 || b.piece || b.sheets?.some((x) => x.cut) || b.trips || b.advanceFormula || final) && (
                      <details className="mt-1 text-xs font-normal text-slate-600">
                        <summary className="cursor-pointer text-slate-500">Tafsilot</summary>
                        <div className="mt-1 space-y-0.5">
                          {b.advanceFormula && <div>{glueNums(b.advanceFormula)}</div>}
                          {b.trips && <div>Reyslar: {b.trips.count} ta, {b.trips.km} km — {money(b.trips.sum)} (dispetcher narxi){b.trips.unpriced ? ` · narxsiz ${b.trips.unpriced} ta kirmadi` : ""}</div>}
                          {b.piece && <div>Sdelka · {b.piece.brigade}: fond {money(b.piece.pool)}, ulushi {b.piece.share}% ({b.piece.units.map((u) => `${u.product} ${u.qty} × ${money(u.rate)}`).join("; ")})</div>}
                          {final && <div>Norma {b.normDays} kun · keldi {b.presentDays} · ta&apos;til {b.paidLeaveDays}{b.unpaidLeaveDays ? ` (+${b.unpaidLeaveDays} o'z hisobidan)` : ""} · kasal {b.sickDays} ({b.sickPct}%) · sababsiz {b.absentDays} · kunlik o&apos;rtacha {money(b.dailyAvg)}</div>}
                          {b.sheets?.filter((x) => x.cut).map((x) => <div key={x.brigadeId}>{x.brigade}: ishlagani {money(x.raw ?? 0)} − oylikchilar {money(x.cut ?? 0)} = {money(x.amount)}</div>)}
                          {b.holidayDays ? <div className="text-emerald-700">Bayram kuni ishladi: {b.holidayDays} kun — 2 kunlik hisoblandi (+{b.holidayExtra} kun)</div> : null}
                          {b.offWorkDays ? <div className="text-emerald-700">Dam olish kuni ishladi: {b.offWorkDays} kun — 2 kunlik hisoblandi (+{b.offWorkExtra} kun)</div> : null}
                          {b.rules.map((h, i) => <div key={`${h.rule}-${i}`} className={h.kind === "BONUS" || h.amount < 0 ? "text-emerald-700" : "text-red-700"}>{h.rule}: {glueNums(h.detail)} = {h.amount < 0 ? `+${money(-h.amount)}` : money(h.amount)}</div>)}
                          {b.manual.map((m) => <div key={m.id} className={m.kind === "BONUS" ? "text-emerald-700" : "text-red-700"}>Qo&apos;lda: {glueNums(m.reason)} = {money(m.amount)}</div>)}
                          {b.advances.map((a, i) => <div key={`${a.docNo}-${i}`}>Avans {a.docNo}: {money(a.amount)}</div>)}
                          {b.warnings.map((w, i) => <div key={`${w}-${i}`} className="text-amber-700">{w}</div>)}
                        </div>
                      </details>
                    )}
                  </Td>
                  <Td className="text-sm">{PAY_TYPE_LABEL[l.payType]}<div className="text-xs text-slate-500">{l.payType === "PIECE" ? `${Number(l.units)} birlik` : l.payType === "TRIP" ? "logistikadan" : money(n(l.rate))}</div></Td>
                  <Td right>{b?.dayUnits != null ? fmtNum(b.dayUnits, 2) : l.workedDays}{l.normDays ? `/${l.normDays}` : ""}<div className="text-xs text-slate-500">{l.workedMinutes ? `${hoursShort(l.workedMinutes)} soat` : ""}</div></Td>
                  <Td right>{money(n(l.base))}</Td>
                  {final && (
                    <>
                      <Td right>{n(l.leavePay) + n(l.sickPay) ? money(n(l.leavePay) + n(l.sickPay)) : "—"}</Td>
                      <Td right className="text-emerald-700">{n(l.bonus) ? money(n(l.bonus)) : "—"}</Td>
                      <Td right className="text-red-700">{n(l.penalty) ? money(n(l.penalty)) : "—"}</Td>
                      <Td right>{money(n(l.incomeTax))}</Td>
                      <Td right>{n(l.advanceDeducted) ? money(n(l.advanceDeducted)) : "—"}</Td>
                    </>
                  )}
                  <Td right className={`font-semibold ${n(l.net) < 0 ? "text-red-700" : ""}`}>{money(n(l.net))}</Td>
                  {tripPay.size > 0 && <TripPayTd t={tripPay.get(l.employee.id)} />}
                  <Td>{l.paidAt ? <Badge color={l.docOnly ? "slate" : "green"}>{l.docOnly ? "hujjat uchun — berilmaydi" : `berildi${l.cashTxId ? "" : " (kassasiz)"}`} · {dateTime(l.paidAt)}</Badge> : l.refusedAt ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-slate-600"><b className="text-red-700">Berilmadi</b>{l.refuseReason ? ` — ${l.refuseReason}` : ""} · {dateTime(l.refusedAt)}</span>
                      {canUnrefuse && <ConfirmButton action={unrefuseLineAction.bind(null, run.id, l.id)} label="Qaytarish" question="«Berilmadi» olib tashlanadi — qator yana to'lov kutadi. Davom etilsinmi?" className="text-xs" />}
                    </div>
                  ) : l.docOnly && n(l.net) > 0 ? <Badge color="slate">hujjat uchun — tasdiqda belgilanadi</Badge> : n(l.net) > 0 ? (canPay ? <PayRowButton lineId={l.id} fullName={l.employee.fullName} net={n(l.net)} final={final} /> : <Badge color="amber">kutmoqda</Badge>) : tripPay.has(l.employee.id) ? null : <span className="text-xs text-slate-400">—</span>}
                    {l.paidAt && !l.docOnly && !l.cashTxId && (
                      <div className="mt-1 text-sm">
                        {canEditPaid ? <EditSum value={n(l.paid)} label={l.employee.fullName} action={editNoCashPaidAction.bind(null, run.id, l.id)} /> : money(n(l.paid))}
                        {n(l.paid) !== n(l.net) && <div className="text-xs text-amber-700">hisobdan {money(Math.abs(n(l.paid) - n(l.net)))} {n(l.paid) > n(l.net) ? "ko'p" : "kam"}{final ? (n(l.paid) > n(l.net) ? " — keyingi oyda ushlanadi" : " — keyingi oyda qo'shiladi") : ""}</div>}
                      </div>
                    )}
                    {tripPay.has(l.employee.id) && <div className="mt-1"><DriverGivenCell driverId={l.employee.id} month={run.month} given={logiGiven?.given ?? null} payOpts={logiGiven?.payOpts ?? null} canUndo={logiUndo} compact /></div>}</Td>
                </Tr>
              );
            })}
            <Tr className="bg-slate-50 font-semibold">
              <Td>Jami</Td><Td /><Td />
              <Td right>{money(sum("base"))}</Td>
              {final && <><Td right>{money(sum("leavePay") + sum("sickPay"))}</Td><Td right>{money(sum("bonus"))}</Td><Td right>{money(sum("penalty"))}</Td><Td right>{money(sum("incomeTax"))}</Td><Td right>{money(sum("advanceDeducted"))}</Td></>}
              <Td right>{money(n(run.net))}</Td>
              {tripPay.size > 0 && <Td right className="text-blue-700">{money(tripSum)}</Td>}
              <Td />
            </Tr>
          </tbody>
        </Table>
        </DeskWrap>
      </Card>
      {final && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
          INPS {money(sum("inps"))} · Ijtimoiy soliq {money(sum("employerTax"))}
          <InfoButton title="INPS va ijtimoiy soliq">
            <p>INPS (shaxsiy jamg&apos;arib boriladigan pensiya) — JShDS ichidan o&apos;tkaziladi.</p>
            <p>Ijtimoiy soliq — ish beruvchi hisobidan.</p>
          </InfoButton>
        </div>
      )}
    </div>
  );
}

/** Reys haqi katagi: oylikka yozilgani, ostida tasdiq kutayotgan qismi. */
function TripPayTd({ t }: { t?: { payroll: number; wait: number } }) {
  if (!t) return <Td right className="text-slate-300">—</Td>;
  return (
    <Td right className="text-blue-700">
      {money(t.payroll)}
      {t.wait > 0 && <div className="text-xs text-amber-700">tasdiq kutmoqda {money(t.wait)}</div>}
    </Td>
  );
}

/** Excel C2026 kabi: bo'limlar, ushlanmalar turi bo'yicha ustunlar, bo'lim va umumiy jami. */
function C2026View({ sheet }: { sheet: RunSheet }) {
  const cell = (v: number) => (v ? fmtNum(Math.round(v)) : "");
  let no = 0;
  return (
    <Sheet maxHeight="75vh">
      <SheetHead>
        <tr>
          <SheetTh>№</SheetTh><SheetTh>F.I.O.</SheetTh>
          {SHEET_COLS.map((c) => <SheetTh key={c.key} right title={c.excel} tone={c.key === "net" || c.key === "cash" ? "green" : ["brak", "aliment", "loan", "salaryDebt", "fund", "fine", "other", "advance"].includes(c.key) ? "red" : "head"}>{c.label}</SheetTh>)}
        </tr>
      </SheetHead>
      <tbody>
        {sheet.groups.map((g) => (
          <Fragment key={g.label}>
            <SheetTr key={`h-${g.label}`}><SheetTd colSpan={SHEET_COLS.length + 2} tone="yellow" strong center>{g.label}</SheetTd></SheetTr>
            {g.rows.map((r) => (
              <SheetTr key={r.lineId}>
                <SheetTd center muted>{++no}</SheetTd>
                <SheetTd>{r.fullName}<div className="text-[11px] text-slate-500">{r.position}{r.paid ? " · to'langan" : r.refused ? " · berilmadi" : ""}</div></SheetTd>
                {SHEET_COLS.map((c) => <SheetTd key={c.key} right strong={c.key === "net"}>{cell(r.v[c.key])}</SheetTd>)}
              </SheetTr>
            ))}
            <SheetTr key={`t-${g.label}`}><SheetTd /><SheetTd strong>Jami: {g.label}</SheetTd>{SHEET_COLS.map((c) => <SheetTd key={c.key} right strong tone="gray">{cell(g.total[c.key])}</SheetTd>)}</SheetTr>
          </Fragment>
        ))}
      </tbody>
      <SheetFoot sticky>
        <tr><SheetTd /><SheetTd strong>JAMI</SheetTd>{SHEET_COLS.map((c) => <SheetTd key={c.key} right strong>{cell(sheet.total[c.key])}</SheetTd>)}</tr>
      </SheetFoot>
    </Sheet>
  );
}
