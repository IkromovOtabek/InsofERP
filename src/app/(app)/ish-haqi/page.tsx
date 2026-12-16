import { canImportExcel } from "@/lib/perm-buttons";
import { ExcelOnly } from "@/components/excel-export";
import Link from "next/link";
import { Banknote, CalendarDays, ChevronLeft, ChevronRight, FileSpreadsheet, HandCoins, MinusCircle, Printer, Settings2, Sheet as SheetIcon, Wallet } from "lucide-react";
import { db } from "@/lib/db";
import { DEDUCTION_KEYS, lineDeductions } from "@/lib/hr/vedomost-sheet";
import { requirePage } from "@/lib/page-guard";
import { date, dateTime, money } from "@/lib/format";
import { dayUtc, monthDays, monthOf, monthTitle, shiftMonth, today } from "@/lib/davomat";
import { canPayroll, canSeeRuns, listRuns, payrollSettings } from "@/lib/hr/payroll";
import { PAYROLL_KIND_LABEL, PAYROLL_STATUS_BADGE, PAYROLL_STATUS_LABEL } from "@/lib/hr/labels";
import { Badge, Callout, Card, CardHeader, Empty, EmptyState, LinkButton, PageHeader, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { Fold } from "@/components/fold";
import { CalculateForm, PieceRatesForm, SettingsForm } from "./forms";
import { listDebts } from "@/lib/hr/employee-debt";
import { listWorkbooks, loadWorkbook } from "@/lib/payroll-sheets";
import type { SheetData } from "@/lib/sheet-calc";
import { ConfirmButton } from "../payments/confirm-button";
import { cancelEmployeeDebt } from "./actions";
import { cancelWorkbookAction } from "./varaq-actions";
import { SheetGrid } from "./sheet-grid";
import { WorkbookPicker, WorkbookUploadForm } from "./varaq-forms";
import { NO_GROUP, groupTargets, tabelMonth } from "@/lib/hr/tabel";
import { employeesInWindow } from "@/lib/attendance-report";
import { TabelGrid } from "./tabel-grid";
import { BrigadeSheetGrid } from "./brigade-sheet-grid";
import { brigadeSheet } from "@/lib/hr/brigade-sheet";
import { deductionsMonth, listWithholdings, payoutAmounts } from "@/lib/hr/deductions";
import { PayoutGrid } from "./payout-grid";
import { DeductionsGrid } from "./deductions-grid";
import { DeductImport } from "./deduct-import";
import { OpeningDebtForm, WithholdingForm } from "./ushlanma-forms";
import { cancelWithholdingAction } from "./ushlanma-actions";
import { TabelImport } from "./tabel-import";
import { erpWorkbook } from "@/lib/hr/erp-workbook";
import { advanceGroups, canAdvance, canDeleteAdvance, canGiveAdvance, listAdvanceSheets } from "@/lib/hr/advance-sheet";
import { payAccounts } from "@/lib/mechanic-requests";
import { ManualAdvanceForm, NewAdvanceForm } from "../avans/avans-forms";
import { AdvanceSheetList } from "../avans/sheet-list";
import { DRIVERS_TEAM, driverPayMonth, payEarned, syncDriversTeam } from "@/lib/driver-pay";
import { tabelExtras } from "@/lib/hr/tabel-earnings";
import { pathAllowed } from "@/lib/nav";
import { canLogiPay, canLogiWrite, driverMonthPays, paySources } from "@/lib/logistics-finance";
import { CancelTx, MonthPayForm, type SourceOpt } from "../logistika/moliya/forms";

/**
 * Ish haqi: otdel kadr / buxgalteriya hisoblaydi, direktor tasdiqlaydi, kassir to'laydi (`lib/hr/payroll.ts`).
 * Har vedomost — oy uchun avans, oy yakuni yoki alohida to'lov (xodimning avans arizasi).
 */
export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ tab?: string; kitob?: string; varaq?: string; oy?: string; guruh?: string }> }) {
  const s = await requirePage("/ish-haqi");
  const xlsIn = canImportExcel(s, "payroll", "ishhaqi"); // Excel orqali qo'shish (tabel, ushlanma, oylik kitobi)
  const sp = await searchParams;
  // Logistikadagi barcha haydovchi — «Haydovchilar» komandasida (Tabel, Ushlanmalar, Avans, vedomost bo'limlari)
  await syncDriversTeam(s.userId).catch((e) => console.error("syncDriversTeam", e));
  const month = monthOf(today());
  const canCalc = canPayroll(s, "calc");
  const canSettings = canPayroll(s, "settings");
  const canDebts = canPayroll(s, "debts");
  const canSheets = canPayroll(s, "sheets");
  const canTabel = canPayroll(s, "tabel");
  const canDeduct = canPayroll(s, "deductions");
  const canAdv = canAdvance(s);
  // Sekretar: vedomost va sozlamalar ko'rinmaydi — faqat Tabel, Ushlanmalar, Avans, «Oylik varaqlari» (Excel kitobi) va «Xodim qarzlari»
  const limited = !canSeeRuns(s);
  const keys = limited
    ? [...(canTabel ? ["tabel"] : []), ...(canDeduct ? ["ushlanmalar"] : []), ...(canAdv ? ["avans"] : []), ...(canSheets ? ["varaqlar"] : []), ...(canDebts || canDeduct ? ["qarzlar"] : [])]
    : ["vedomostlar", ...(canTabel ? ["tabel"] : []), ...(canDeduct ? ["ushlanmalar"] : []), ...(canAdv || canCalc ? ["avans"] : []), ...(canSheets ? ["varaqlar"] : []), ...(canDebts || canDeduct ? ["qarzlar"] : []), "sozlamalar"];
  const tab = keys.includes(sp.tab ?? "") ? sp.tab! : keys[0];
  const debts = tab === "qarzlar" ? await listDebts() : [];
  const tabItems = [
    { key: "vedomostlar", label: "Vedomostlar", href: "/ish-haqi", icon: Wallet },
    { key: "tabel", label: "Tabel", href: "/ish-haqi?tab=tabel", icon: CalendarDays },
    { key: "ushlanmalar", label: "Ushlanmalar", href: "/ish-haqi?tab=ushlanmalar", icon: MinusCircle },
    { key: "avans", label: "Avans", href: "/ish-haqi?tab=avans", icon: Banknote },
    { key: "varaqlar", label: "Oylik varaqlari", href: "/ish-haqi?tab=varaqlar", icon: SheetIcon },
    { key: "qarzlar", label: "Xodim qarzlari", href: "/ish-haqi?tab=qarzlar", icon: HandCoins },
    { key: "sozlamalar", label: "Sozlamalar", href: "/ish-haqi?tab=sozlamalar", icon: Settings2 },
  ].filter((t) => keys.includes(t.key));
  if (limited) {
    return (
      <div className="space-y-4" {...(tab === "varaqlar" || tab === "tabel" || tab === "ushlanmalar" ? { "data-wide": "" } : {})}>
        {tab === "qarzlar"
          ? <PageHeader title="Xodim qarzlari" info="Kirim-Chiqimda «Hodimlar bilan hisob-kitob» chiqimi «Oylikdan nasiya» bilan yozilsa — qarz shu yerda; har oy yakuni vedomostida ulushi ushlanadi" />
          : <PageHeader title="Ish haqi" info={tab === "tabel" ? TABEL_INFO : tab === "ushlanmalar" ? DEDUCT_INFO : tab === "avans" ? AVANS_INFO : SHEETS_INFO} />}
        {tabItems.length > 1 && <Tabs current={tab} items={tabItems} />}
        {tab === "tabel" ? <TabelTab oy={sp.oy} guruh={sp.guruh} canEdit={canTabel} logistika={pathAllowed("/logistika/tabel", s.role, s.perms)} xlsIn={xlsIn} logiPay={canLogiPay(s)} logiUndo={canLogiPay(s) && canLogiWrite(s)} />
          : tab === "ushlanmalar" ? <DeductionsTab oy={sp.oy} canEdit={canDeduct} xlsIn={xlsIn} />
          : tab === "avans" ? <AvansTab canEdit={canAdv} canDelete={canDeleteAdvance(s)} canCash={canGiveAdvance(s)} />
          : tab === "varaqlar" ? <SheetsTab kitob={sp.kitob} varaq={sp.varaq} oy={sp.oy} canEdit={canSheets} canRate={canPayroll(s, "rate")} xlsIn={xlsIn} />
          : <><DebtTable debts={debts} canCancel={canDebts} />{canDeduct && <LedgersPanel />}</>}
      </div>
    );
  }

  const [runs, st, products] = await Promise.all([
    listRuns({ take: 80 }),
    payrollSettings(),
    tab === "sozlamalar" ? db.product.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, pieceRate: true } }) : Promise.resolve([]),
  ]);
  const waiting = runs.filter((r) => r.status === "SUBMITTED");
  const toPay = runs.filter((r) => r.status === "APPROVED");
  const thisMonth = runs.filter((r) => r.month === month && r.status !== "CANCELLED");

  if (tab === "varaqlar" || tab === "tabel" || tab === "ushlanmalar" || tab === "avans") {
    return (
      <div className="space-y-4" data-wide="">
        <PageHeader title="Ish haqi" info={tab === "tabel" ? TABEL_INFO : tab === "ushlanmalar" ? DEDUCT_INFO : tab === "avans" ? AVANS_INFO : SHEETS_INFO} />
        <Tabs current={tab} items={tabItems} />
        {tab === "tabel" ? <TabelTab oy={sp.oy} guruh={sp.guruh} canEdit={canTabel} logistika={pathAllowed("/logistika/tabel", s.role, s.perms)} xlsIn={xlsIn} logiPay={canLogiPay(s)} logiUndo={canLogiPay(s) && canLogiWrite(s)} /> : tab === "ushlanmalar" ? <DeductionsTab oy={sp.oy} canEdit={canDeduct} xlsIn={xlsIn} /> : tab === "avans" ? <AvansTab canEdit={canAdv} canDelete={canDeleteAdvance(s)} canCash={canGiveAdvance(s)} /> : <SheetsTab kitob={sp.kitob} varaq={sp.varaq} oy={sp.oy} canEdit={canSheets} canRate={canPayroll(s, "rate")} xlsIn={xlsIn} />}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Ish haqi" info="Avans va oy yakuni vedomostlari: hisoblash → tasdiqlash (direktorsiz) → kassadan to'lov" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={`${monthTitle(month)} — hisoblangan`} value={money(thisMonth.filter((r) => r.kind === "FINAL").reduce((x, r) => x + Number(r.gross), 0))} icon={Wallet} href="/ish-haqi#vedomostlar" />
        <StatCard label="Tasdiqlanmagan (eski)" value={String(waiting.length)} tone={waiting.length ? "warning" : "default"} hint={waiting.length ? money(waiting.reduce((x, r) => x + Number(r.net), 0)) : undefined} href={waiting.length === 1 ? `/ish-haqi/${waiting[0].id}` : "/ish-haqi#vedomostlar"} />
        <StatCard label="To'lov kutmoqda" value={String(toPay.length)} tone={toPay.length ? "brand" : "default"} hint={toPay.length ? money(toPay.reduce((x, r) => x + Number(r.net) - Number(r.paid), 0)) : undefined} href={toPay.length === 1 ? `/ish-haqi/${toPay[0].id}` : "/ish-haqi#vedomostlar"} />
        <StatCard label={`${monthTitle(month)} — to'langan`} value={money(thisMonth.reduce((x, r) => x + Number(r.paid), 0))} href="/ish-haqi#vedomostlar" />
      </div>
      <Tabs current={tab} items={tabItems} />

      {tab === "qarzlar" && <DebtTable debts={debts} canCancel={canDebts} />}
      {tab === "qarzlar" && canDeduct && <LedgersPanel />}

      {tab === "vedomostlar" && (
        <>
          {canCalc && (
            <Card>
              <CardHeader title="Hisoblash" info={`Avans — 1–${st.advanceDay} kunlar bo'yicha, oylikning ${st.advancePct}%; oy yakuni — tabel, smena grafigi, ta'til/kasallik, jarima/bonus, soliq va berilgan avanslar bilan`} />
              <CalculateForm month={month} />
            </Card>
          )}
          <Card padded={false}>
            <div id="vedomostlar" className="scroll-mt-20" />
            <Table>
              <thead><tr><Th>Vedomost</Th><Th>Oy</Th><Th>Turi</Th><Th right>Xodim</Th><Th right>Hisoblangan</Th><Th right>Qo&apos;lga</Th><Th right>To&apos;langan</Th><Th>Holat</Th><Th>Imzo varag&apos;i</Th></tr></thead>
              <tbody>
                {runs.length === 0 && <Empty text="Vedomost hali yo'q — yuqorida oy va turini tanlab hisoblang" />}
                {runs.map((r) => (
                  <Tr key={r.id} className={r.status === "CANCELLED" ? "opacity-50" : ""}>
                    <Td className="font-medium"><Link href={`/ish-haqi/${r.id}`} className="text-brand-700 hover:underline">{r.docNo}</Link><div className="text-xs font-normal text-slate-500">{dateTime(r.createdAt)}{r.note ? ` · ${r.note}` : ""}</div></Td>
                    <Td>{monthTitle(r.month)}</Td>
                    <Td>{PAYROLL_KIND_LABEL[r.kind]}</Td>
                    <Td right>{r._count.lines}</Td>
                    <Td right>{money(Number(r.gross))}</Td>
                    <Td right className="font-medium">{money(Number(r.net))}</Td>
                    <Td right>{money(Number(r.paid))}</Td>
                    <Td><Badge color={PAYROLL_STATUS_BADGE[r.status]}>{PAYROLL_STATUS_LABEL[r.status]}</Badge></Td>
                    <Td>{r.status !== "CANCELLED" && <Link href={`/ish-haqi/${r.id}/chop?tur=naqd`} title="To'lov vedomosti — xodimlar imzosi bilan (chop etish)" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Printer size={13} /> Chop etish</Link>}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      )}

      {tab === "sozlamalar" && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Soliq, avans, kasallik"
              info={<>
                <p>Barcha xodimlarga bir xil. O&apos;zgarish keyingi hisobdan qo&apos;llanadi — tasdiqlangan vedomostlar o&apos;zgarmaydi.</p>
                <p><b>Xodimning ish haqi turi.</b> Oklad, kunbay, soatbay yoki sdelka — xodim kartasida («Ish haqi turi» va «Tarif stavka»). Jarima va bonus qoidalari — Otdel kadr → Jarima va bonuslar.</p>
              </>} />
            <SettingsForm editable={canSettings} v={{
              incomeTaxPct: Number(st.incomeTaxPct), inpsPct: Number(st.inpsPct), socialTaxPct: Number(st.socialTaxPct), advancePct: st.advancePct, advanceDay: st.advanceDay,
              sickPctShort: st.sickPctShort, sickPctLong: st.sickPctLong, hoursPerDay: Number(st.hoursPerDay), vacationPaid: st.vacationPaid,
            }} />
          </Card>
          <Card>
            <CardHeader title="Sdelka narxlari" info="Brigada bajargan 1 birlik uchun ish haqi fondiga qo'shiladigan summa. Fond sdelkadagi a'zolarga ishlagan soati bo'yicha bo'linadi" />
            {products.length ? <PieceRatesForm editable={canSettings} products={products.map((p) => ({ id: p.id, name: p.name, unit: p.unit, pieceRate: p.pieceRate == null ? null : Number(p.pieceRate) }))} /> : <Empty text="Mahsulot yo'q" />}
          </Card>
        </div>
      )}
    </div>
  );
}

type Debt = Awaited<ReturnType<typeof listDebts>>[number];

const SHEETS_INFO = (
  <>
    <p><b>Oylik varaqlari</b> — oylik Excel kitobi ko&apos;rinishi. Excel yuklanmasa ham «ERP ma&apos;lumotidan» kitob o&apos;zi tuziladi: har komanda tabeli, brigada varaqlari, Ushlanmalar, C2026, Avans, Qarzlar, Ijro (faqat ko&apos;rish, .xlsx yuklab olish mumkin). O&apos;tish davrida korxonaning o&apos;z Excel fayli ham yuklanadi — u barcha varaqlari bilan tahrirlanadi.</p>
    <p>Katakni tanlab yozing (yoki F2 / ikki marta bosing): Enter — pastga, Tab — o&apos;ngga, Esc — bekor, Delete — tozalash, Ctrl+Z — orqaga. Formula «=» bilan boshlanadi (SUM, SUMPRODUCT, IFERROR, ROUND, IF…); formula yozilayotganda katak bosilsa — manzili qo&apos;shiladi. Excel&apos;dan blokni nusxa olib Ctrl+V bilan joylash mumkin.</p>
    <p>O&apos;zgarish darhol saqlanadi va formulalar shu zahoti qayta hisoblanadi. «Excel yuklab olish» — joriy holat (tahrirlar bilan) .xlsx bo&apos;lib.</p>
  </>
);

const DEDUCT_INFO = (
  <>
    <p><b>Ushlanmalar</b> — Excel C2026&apos;ning G–K ustunlari: har xodimga oy bo&apos;yicha aliment/ijro, qarz to&apos;lovi, oylikdan qarz, to&apos;y puli, jarima. Oy yakuni vedomosti shularni ushlaydi.</p>
    <p>Kul rang raqam — taklif: aliment — ijro/aliment daftaridan, qarz — nasiya jadvalidan, oylikdan qarz — shu oy kassadan xodimga berilgan (nasiyasiz) pul, to&apos;y puli — sozlamadan. Ustun sarlavhasidagi ✓ bo&apos;sh kataklarga takliflarni qo&apos;yadi.</p>
    <p>Qarz to&apos;lovi va aliment yozilsa — jadval ulushi / avtomatik summa o&apos;rniga shu ushlanadi va «Xodim qarzlari» dagi qoldiqdan kamayadi. Oy yakuni vedomosti direktorga yuborilgach jadval yopiladi.</p>
    <p><b>Qarzni oylarga bo&apos;lish.</b> «Qarz to&apos;lovi» katagiga summa yozilsa, katakda taqvim tugmasi chiqadi: bosib, summani necha oyga bo&apos;lish va qaysi oy oyligidan boshlab ushlashni tanlang. Summa xodim qarziga aylanadi, har oy ulushi avtomatik (ko&apos;k) ushlanadi.</p>
  </>
);

const AVANS_INFO = (
  <>
    <p><b>Avans varaqasi</b> — hamma xodim yoki bitta komanda / brigada uchun ochiladi: shu oy Tabeldagi xodimlar ro&apos;yxati, avans summasi har xodimga qo&apos;lda yoziladi (hisob-kitobsiz). <b>Qo&apos;lda avans</b> — varaqasiz, bitta xodimga (kassadan yoki kassasiz).</p>
    <p>«Saqlash» — varaqa bizda qoladi (qoralama). «Jo&apos;natish» — kassa huquqi bor xodimni tanlaysiz, unga bildirishnoma boradi; u kassani tanlab har xodimga «Berildi» belgilaydi (kassadan alohida chiqim). Excel&apos;ni jo&apos;natgan ham, qabul qilgan ham yuklab oladi.</p>
    <p>Berilgan avans oy yakuni vedomostida o&apos;zi ushlanadi. Oy yakuni direktorga yuborilgach o&apos;sha oyda avans berilmaydi.</p>
  </>
);

/** «Avans»: yangi varaqa va varaqalar ro'yxati (varaqaning o'zi — `/avans/<id>`). */
async function AvansTab({ canEdit, canDelete, canCash }: { canEdit: boolean; canDelete: boolean; canCash: boolean }) {
  const [groups, rows, emps, accounts] = await Promise.all([
    canEdit ? advanceGroups() : Promise.resolve([]),
    listAdvanceSheets({}, 80),
    // «Qo'lda avans»: shu oy Tabeldagi xodimlar (ishga kirgan / bo'shagan kuni bilan)
    canEdit ? tabelMonth(monthOf(today()), "all").then((t) => t.rows.map((r) => ({ id: r.id, label: `${r.fullName} · ${r.position}` })).sort((a, b) => a.label.localeCompare(b.label))) : Promise.resolve([]),
    canEdit && canCash ? payAccounts() : Promise.resolve([]),
  ]);
  return (
    <div className="space-y-3">
      {canEdit && <Card><NewAdvanceForm groups={groups} /></Card>}
      {canEdit && (
        <Card>
          <CardHeader title="Qo'lda avans (varaqasiz)" info="Bitta xodimga avans: «Kassadan» — kassadan darhol «Ish haqi» chiqimi bilan beriladi; «Kassasiz» — oldin yoki tizimdan tashqari berilgan avans yoziladi. Ikkalasi ham ro'yxatda «Berildi» holatidagi varaqa bo'lib turadi va oy yakuni vedomostida ushlanadi." />
          <ManualAdvanceForm employees={emps} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} today={today()} />
        </Card>
      )}
      <AdvanceSheetList rows={rows} canDelete={canDelete} empty="Avans varaqasi hali yo'q — yuqorida «Yangi avans varaqasi» ni bosing" />
    </div>
  );
}

/** «Ushlanmalar»: oy tanlash va C2026 G–K kabi jadval. */
async function DeductionsTab({ oy, canEdit, xlsIn }: { oy?: string; canEdit: boolean; xlsIn: boolean }) {
  const cur = monthOf(today());
  const month = oy && /^\d{4}-(0[1-9]|1[0-2])$/.test(oy) && oy <= shiftMonth(cur, 1) ? oy : cur;
  const data = await deductionsMonth(month);
  // Shu oy yakuni vedomosti tasdiqlangan bo'lsa — har xodimdan haqiqatda ushlangan summa (vedomost qatoridan)
  const fin = await db.payrollRun.findFirst({ where: { month, kind: "FINAL", status: { in: ["APPROVED", "PAID"] } }, select: { docNo: true, id: true, lines: { select: { employeeId: true, breakdown: true } } } });
  const held = fin ? Object.fromEntries(fin.lines.map((l) => { const d = lineDeductions(l.breakdown); return [l.employeeId, DEDUCTION_KEYS.reduce((t, k) => t + d[k], 0)]; })) : null;
  const href = (m: string) => `/ish-haqi?tab=ushlanmalar&oy=${m}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <LinkButton href={href(shiftMonth(month, -1))} variant="secondary" size="sm"><ChevronLeft size={14} /> {monthTitle(shiftMonth(month, -1))}</LinkButton>
        <span className="px-2 text-base font-semibold text-slate-900">{data.title}</span>
        {month < shiftMonth(cur, 1) && <LinkButton href={href(shiftMonth(month, 1))} variant="secondary" size="sm">{monthTitle(shiftMonth(month, 1))} <ChevronRight size={14} /></LinkButton>}
        <LinkButton href="/ish-haqi?tab=qarzlar" variant="ghost" size="sm"><HandCoins size={14} /> Qarzlar va ijro daftari</LinkButton>
      </div>
      {fin
        ? <Callout tone="success" title={`Ushlandi — ${fin.docNo}`}>Oy yakuni vedomosti tasdiqlangan: «Ushlandi» ustunida har xodimdan vedomostda ushlangan summa (aliment, qarz, oylikdan qarz, to&apos;y puli, jarima, brak). <Link href={`/ish-haqi/${fin.id}`} className="font-medium underline">Vedomostni ochish</Link></Callout>
        : <Callout tone="info" title="Hali ushlanmagan">Ko&apos;k summalar oy yakuni vedomosti tasdiqlanganda ushlanadi (Vedomostlar → hisoblash → «Tasdiqlash — to&apos;lovga»; direktor tasdig&apos;i kerak emas).</Callout>}
      {data.locked && !fin && <Callout tone="warning" title="Ushlanmalar yopiq">{data.locked}</Callout>}
      <DeductionsGrid key={month} data={data} canEdit={canEdit} held={held} />
      <Fold title="Avans, plastik va «hujjat uchun» (xodim bo'yicha, har oy)">
        <PayoutGrid rows={await payoutAmounts()} canEdit={canEdit} />
      </Fold>
      {canEdit && xlsIn && !data.locked && (
        <Fold title="Excel'dan import (C2026 ushlanmalari, «Карз», «Миб», «Аванс наличка»)">
          <DeductImport month={month} monthLabel={data.title} employees={await activeEmployees(month)} />
        </Fold>
      )}
    </div>
  );
}

/** Oyda ishlagan xodimlar (import oynasidagi tanlov uchun). */
async function activeEmployees(month: string) {
  const days = monthDays(month);
  return db.employee.findMany({ where: employeesInWindow(dayUtc(days[0]!.iso), dayUtc(days[days.length - 1]!.iso)), orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } });
}

/** «Xodim qarzlari» ostida: ijro/aliment daftari va qarzning boshlang'ich qoldig'i (Excel «Миб», «Карз»). */
async function LedgersPanel() {
  const cur = monthOf(today());
  const months = Array.from({ length: 15 }, (_, i) => shiftMonth(cur, 1 - i)).map((m) => ({ key: m, label: monthTitle(m) }));
  const [ws, employees] = await Promise.all([
    listWithholdings(),
    db.employee.findMany({ where: { firedAt: null }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } }),
  ]);
  const active = ws.filter((w) => !w.cancelledAt);
  return (
    <div className="space-y-4">
      <Card padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4"><h3 className="text-sm font-semibold text-slate-900">Ijro varaqalari va aliment</h3><span className="text-xs text-slate-500">Qoldiq: {money(active.reduce((x, w) => x + (w.left ?? 0), 0))}</span></div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Turi / raqami</Th><Th right>Umumiy qarz</Th><Th right>Oyiga</Th><Th>Boshlanish</Th><Th right>Ushlangan</Th><Th right>Qolgan</Th><Th>Izoh</Th><Th></Th></tr></thead>
          <tbody>
            {ws.length === 0 && <tr><td colSpan={9}><Empty text="Ijro varaqasi yoki aliment yozilmagan — pastdagi forma orqali qo'shing" /></td></tr>}
            {ws.map((w) => (
              <Tr key={w.id} className={w.cancelledAt ? "opacity-50" : ""}>
                <Td className="font-medium">{w.employee.fullName}<div className="text-xs font-normal text-slate-500">{w.employee.position}</div></Td>
                <Td>{w.kind === "MIB" ? "Ijro (MIB)" : "Aliment"}{w.caseNo ? <div className="text-xs text-slate-500">№{w.caseNo}</div> : null}{w.creditor ? <div className="text-xs text-slate-500">{w.creditor}</div> : null}</Td>
                <Td right>{w.amount != null ? money(w.amount) : "muddatsiz"}</Td>
                <Td right>{w.monthly != null ? money(w.monthly) : w.percent != null ? `${w.percent}%` : "—"}</Td>
                <Td>{monthTitle(w.startMonth)}</Td>
                <Td right>{money(w.held)}</Td>
                <Td right className="font-medium">{w.cancelledAt ? <Badge color="slate">Bekor</Badge> : w.left == null ? "—" : w.left > 0 ? money(w.left) : <Badge color="green">Yopildi</Badge>}</Td>
                <Td className="text-slate-600">{w.cancelledAt ? w.cancelReason : w.note ?? "—"}</Td>
                <Td right>{!w.cancelledAt && <ConfirmButton action={cancelWithholdingAction.bind(null, w.id)} label="Bekor qilish" reason="required" question="Ijro/aliment yozuvi bekor qilinadi (keyingi vedomostlarda ushlanmaydi). Sababi?" className="text-xs" />}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>
      <Fold title="Ijro varaqasi yoki aliment qo'shish"><WithholdingForm employees={employees} months={months} defMonth={cur} /></Fold>
      <Fold title="Qarzning boshlang'ich qoldig'i (Excel «Карз» dan)"><OpeningDebtForm employees={employees} months={months} defMonth={cur} /></Fold>
    </div>
  );
}

const TABEL_INFO = (
  <>
    <p><b>Tabel</b> — Excel tabeli kabi: guruh — Otdel kadr → «Komanda va brigadalar» da yaratilgan komanda yoki brigada (hech qayerga biriktirilmaganlar — «Biriktirilmagan»). Katakka kunlik soatni yozing (8, 4, 7,5) yoki H — kelmadi, K — kasal, T — ta&apos;til, D — dam olish. O&apos;zgarish o&apos;zi saqlanadi; ↑↓←→ va Enter bilan yuriladi, Excel&apos;dan blokni nusxa olib Ctrl+V bilan joylash mumkin.</p>
    <p>Oklad: <b>oklad × kun ÷ norma</b>, kunbay: <b>stavka × kun</b>, soatbay: <b>stavka × soat</b>; kun = soat ÷ 8. Kul rang raqam — davomatdan (Face ID yoki kelish-ketish vaqti, 1 kun), yashil — bugun ishda, davom etmoqda (kelgan vaqtdan hozirgacha). Ustiga yozilsa qo&apos;lda soat bo&apos;ladi. Brigada guruhida — brigada varag&apos;i (sdelka): qo&apos;lda soat yozilmagan kunga a&apos;zolarning davomat soati o&apos;zi tushadi.</p>
    <p>«Excel&apos;dan import» — oylik Excel faylidagi barcha tabel varaqlari (Ауп, brigadalar, Поврименшики, Сваршики, БРУ) bir marta yuklanadi; ismlar xodimlarga moslanadi. Oy yakuni vedomosti direktorga yuborilgach tabel yopiladi.</p>
  </>
);

/** «Tabel»: oy va guruh tanlash, Excel kabi soat jadvali, Excel'dan import. */
async function TabelTab({ oy, guruh, canEdit, logistika, xlsIn, logiPay, logiUndo }: { oy?: string; guruh?: string; canEdit: boolean; logistika: boolean; xlsIn: boolean; logiPay: boolean; logiUndo: boolean }) {
  const cur = monthOf(today());
  const month = oy && /^\d{4}-(0[1-9]|1[0-2])$/.test(oy) && oy <= cur ? oy : cur;
  const data = await tabelMonth(month, guruh);
  // Brigada guruhi — Excel'dagi brigada varag'i (soat + mahsulot soni + narx, sdelka hisobi)
  const sheet = data.group.startsWith("b:") ? await brigadeSheet(month, data.group.slice(2)) : null;
  // «Haydovchilar» komandasi — Logistikada yozilgan reys haqi va qo'lda haq (oylikka / naqd) tabel ostida
  const driverTeam = data.groups.find((g) => g.key === data.group)?.label.toLowerCase() === DRIVERS_TEAM.toLowerCase();
  const driverPay = driverTeam ? await driverPayMonth(month) : null;
  // Oylik reys haqi «Berildi / Berilmadi» — logistika hisobidan (Logistika moliya → To'lovlar bilan bir mexanizm)
  const [monthPays, logiSources] = driverTeam
    ? await Promise.all([driverMonthPays(month), logiPay ? paySources(true) : Promise.resolve([])])
    : [null, []];
  const payOpts: SourceOpt[] = logiSources.filter((a) => a.group === "Logistika hisobi").map((a) => ({ id: a.id, group: a.group, type: a.type, label: `${a.name} (${a.type === "CASH" ? "naqd" : "bank"})` }));
  // «Hisob» ga: brigada varag'i ulushi va haydovchi haqi (Hisob varag'i) — Oylik varaqlari bilan bir manba
  const extras = await tabelExtras(month);
  // Brigadadagi oklad / kunbay a'zolar (BRU, PB…) — tabeli brigada varag'i ostida (Oylik varaqlaridagi «<brigada> — tabel»)
  const sheetTabel = sheet ? data.rows.filter((r) => r.payType !== "PIECE") : [];
  const href = (m: string, g: string) => `/ish-haqi?tab=tabel&oy=${m}&guruh=${encodeURIComponent(g)}`;
  const days = monthDays(month);
  // «Biriktirilmagan» qatorlarida guruh tanlovi (Barchasi ko'rinishida ham)
  const targets = canEdit && !data.locked && data.rows.some((r) => r.group === NO_GROUP.key) ? await groupTargets() : [];
  const employees = canEdit && xlsIn && !data.locked
    ? await db.employee.findMany({ where: employeesInWindow(dayUtc(days[0]!.iso), dayUtc(days[days.length - 1]!.iso)), orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } })
    : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <LinkButton href={href(shiftMonth(month, -1), data.group)} variant="secondary" size="sm"><ChevronLeft size={14} /> {monthTitle(shiftMonth(month, -1))}</LinkButton>
        <span className="px-2 text-base font-semibold text-slate-900">{data.title}</span>
        {month < cur && <LinkButton href={href(shiftMonth(month, 1), data.group)} variant="secondary" size="sm">{monthTitle(shiftMonth(month, 1))} <ChevronRight size={14} /></LinkButton>}
      </div>
      <Tabs current={data.group} scroll={false} className="mb-0" items={data.groups.map((g) => ({ key: g.key, label: g.label, count: g.count, href: href(month, g.key) }))} />
      {data.locked && <Callout tone="warning" title="Tabel yopiq">{data.locked}</Callout>}
      {data.group === NO_GROUP.key && data.rows.length > 0 && (
        <Callout tone="info" title="Komanda yoki brigadaga biriktirilmagan xodimlar">
          Ular uchun ham tabel shu yerda yuritiladi. Guruhga o&apos;tkazish — ism ostidagi «Guruhga biriktirish…» tanlovidan yoki <Link href="/otdel-kadr?tab=komandalar" className="font-medium text-brand-700 hover:underline">Otdel kadr → Komanda va brigadalar</Link>. Guruhdan chiqarish — guruh qatoridagi ism yonidagi «×».
        </Callout>
      )}
      {sheet ? <BrigadeSheetGrid key={`${month}|${data.group}`} data={sheet} canEdit={canEdit} /> : <TabelGrid key={`${month}|${data.group}`} data={data} canEdit={canEdit} extras={extras} targets={targets} />}
      {sheetTabel.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">Tabel — oklad / kunbay a&apos;zolar <span className="font-normal text-slate-500">(Hisob = oklad + varaq ulushi)</span></h3>
          <TabelGrid key={`${month}|${data.group}|t`} data={{ ...data, rows: sheetTabel }} canEdit={canEdit} extras={extras} />
        </div>
      )}
      {driverPay && <DriverPayCard pay={driverPay} title={data.title} href={logistika ? `/logistika/tabel?bolim=oylik&oy=${month}` : null}
        given={monthPays} month={month} payOpts={logiPay ? payOpts : null} canUndo={logiUndo} />}
      {employees.length > 0 && (
        <Fold title="Excel'dan import (oylik fayldagi tabel varaqlari)">
          <TabelImport month={month} monthLabel={data.title} employees={employees} />
        </Fold>
      )}
    </div>
  );
}

/** Haydovchilar oyligi (Logistika → Haydovchilar tabeli → «Oylik hisoblash» bilan bir hisob, `lib/driver-pay.ts`). */
function DriverPayCard({ pay, title, href, given, month, payOpts, canUndo }: {
  pay: Awaited<ReturnType<typeof driverPayMonth>>; title: string; href: string | null;
  given: Awaited<ReturnType<typeof driverMonthPays>> | null; month: string; payOpts: SourceOpt[] | null; canUndo: boolean;
}) {
  const t = pay.total;
  const byDriver = new Map((given?.rows ?? []).map((g) => [g.driverId, g]));
  // «Oylik — berildimi»: tasdiqlangan oylik reys haqi logistika hisobidan berilganmi (berilmagani — «Berildi» tugmasi)
  const givenCell = (id: string) => {
    const g = byDriver.get(id);
    if (!g || (g.due <= 0 && g.paid <= 0)) return <span className="text-slate-300">—</span>;
    return (
      <div className="flex flex-col items-end gap-1">
        {g.paidTxs.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge color="green">Berildi</Badge><span className="text-xs text-slate-500 tabular">{money(p.amount)} · {p.docNo}</span>
            {canUndo && !given?.lock && <CancelTx id={p.id} docNo={p.docNo} label="Berilmadi" />}
          </div>
        ))}
        {g.due > 0 && (given?.lock
          ? <span className="text-xs text-slate-500">vedomost orqali</span>
          : <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge color="amber">Berilmadi</Badge><span className="text-xs text-slate-500 tabular">{money(g.due)}</span>
            {payOpts && payOpts.length > 0 && <MonthPayForm month={month} driverId={id} amount={money(g.due)} sources={payOpts} label="Berildi" />}
          </div>)}
      </div>
    );
  };
  const cell = (v: number, cls = "") => <Td right className={`tabular ${cls}`}>{v ? money(v) : <span className="text-slate-300">—</span>}</Td>;
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader title={`Haydovchilar oyligi — ${title}`} icon={Wallet}
          info="Logistikada yozilgan reys haqi va qo'lda haq. Oylikka — ish boshqaruvchi tasdiqlagach oy yakuni vedomostiga «Reyslar» bo'lib tushadi; naqd — kassadan beriladi. Narx va to'lov turini dispetcher qo'yadi."
          action={href ? <Link href={href} className="text-sm text-brand-700 hover:underline">Logistikada ochish</Link> : undefined} />
      </div>
      {pay.rows.length === 0 ? <div className="px-5 pb-5 text-sm text-slate-500">Bu oyda haydovchi haqi yozilmagan</div> : (
        <Table>
          <thead><tr><Th>Haydovchi</Th><Th right>Reys</Th><Th right>Qo&apos;lda</Th><Th right>Oylikka</Th><Th right>Oylik — tasdiqda</Th><Th right>Naqd berildi</Th><Th right>Naqd — kassada</Th><Th right>Naqd — tasdiqda</Th><Th right>Narxsiz</Th><Th right>Jami hisoblangan</Th><Th right>Oylik — berildimi</Th></tr></thead>
          <tbody>
            {[...pay.rows, t].map((r) => {
              const isTotal = r === t;
              return (
                <Tr key={r.id || "jami"} className={isTotal ? "bg-slate-50 font-semibold" : undefined}>
                  <Td>{isTotal ? "Jami" : <>
                    <span className="font-medium">{r.name}</span>
                    {(r.plate || r.outside) && <div className="text-xs text-slate-500">{r.outside ? "ro'yxatda yo'q · " : ""}{r.plate ?? ""}</div>}
                  </>}</Td>
                  <Td right className="tabular">{r.trips || <span className="text-slate-300">0</span>}</Td>
                  <Td right className="tabular">{r.manual || <span className="text-slate-300">0</span>}</Td>
                  {cell(r.payroll, "font-semibold text-emerald-700")}
                  {cell(r.payrollWait, "text-amber-700")}
                  {cell(r.cashPaid)}
                  {cell(r.cashDesk, "text-blue-700")}
                  {cell(r.cashWait, "text-amber-700")}
                  <Td right className="tabular">{r.unpriced ? <span className="text-amber-700">{r.unpriced} ta · {money(r.unpricedSum)}</span> : <span className="text-slate-300">—</span>}</Td>
                  <Td right className="font-semibold tabular">{money(payEarned(r))}</Td>
                  <Td right>{isTotal ? null : givenCell(r.id)}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

/**
 * «Oylik varaqlari»: kitob tanlash — «ERP ma'lumotidan» (Excel yuklanmasa ham, oy bo'yicha avtomatik: tabel, brigada
 * varaqlari, ushlanmalar, C2026, avans, qarzlar — faqat ko'rish) yoki yuklangan Excel kitobi (tahrirlanadi).
 */
async function SheetsTab({ kitob, varaq, oy, canEdit, canRate, xlsIn }: { kitob?: string; varaq?: string; oy?: string; canEdit: boolean; canRate: boolean; xlsIn: boolean }) {
  const list = await listWorkbooks();
  const thisMonth = monthOf(today());
  const months = Array.from({ length: 15 }, (_, i) => shiftMonth(thisMonth, 1 - i)).map((m) => ({ key: m, label: monthTitle(m) }));
  const upload = canEdit && xlsIn && <WorkbookUploadForm months={months} defMonth={shiftMonth(thisMonth, -1)} />;
  // Kitob tanlanmagan: yuklangan kitob bo'lsa — eng so'nggisi, bo'lmasa — ERP ma'lumotidan joriy oy
  const uploaded = kitob && kitob !== "erp" ? list.find((w) => w.id === kitob) : !kitob ? list.find((w) => !w.cancelledAt) : undefined;
  const erpMonth = oy && /^\d{4}-(0[1-9]|1[0-2])$/.test(oy) && oy <= thisMonth ? oy : thisMonth;
  const erpHref = (m: string) => `/ish-haqi?tab=varaqlar&kitob=erp&oy=${m}`;
  const pickItems = [
    { id: "erp", label: "ERP ma'lumotidan (avtomatik)", href: erpHref(erpMonth) },
    ...list.map((w) => ({ id: w.id, label: `${monthTitle(w.month)} — ${w.title}${w.cancelledAt ? " (bekor)" : ""}`, href: `/ish-haqi?tab=varaqlar&kitob=${w.id}` })),
  ];
  if (!uploaded) {
    const sheets = await erpWorkbook(erpMonth);
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <WorkbookPicker current="erp" items={pickItems} />
          <LinkButton href={erpHref(shiftMonth(erpMonth, -1))} variant="secondary" size="sm"><ChevronLeft size={14} /> {monthTitle(shiftMonth(erpMonth, -1))}</LinkButton>
          <span className="px-1 text-base font-semibold text-slate-900">{monthTitle(erpMonth)}</span>
          {erpMonth < thisMonth && <LinkButton href={erpHref(shiftMonth(erpMonth, 1))} variant="secondary" size="sm">{monthTitle(shiftMonth(erpMonth, 1))} <ChevronRight size={14} /></LinkButton>}
          <span className="ml-auto"><ExcelOnly><LinkButton href={`/ish-haqi/varaq-excel?erp=${erpMonth}`} variant="secondary" size="sm"><FileSpreadsheet size={14} /> Excel yuklab olish</LinkButton></ExcelOnly></span>
        </div>
        <Callout tone="info" title="Excel yuklanmagan — kitob ERP ma'lumotidan">
          Varaqlar Tabel, brigada varaqlari, Ushlanmalar, Avans, Vedomostlar va qarzlar daftaridan o&apos;zi tuziladi (faqat ko&apos;rish). O&apos;zgartirish — shu bo&apos;limlarning o&apos;zida; bu yerda darhol ko&apos;rinadi.
          {canRate && <> Xodim stavkasi — «Stavka», oy hisobiga qo&apos;lda tuzatish — «Hisob» katagidagi qalam bilan shu yerda.</>}
        </Callout>
        <SheetGrid key={`erp:${erpMonth}`} canEdit={false} canRate={canRate} initial={varaq} sheets={sheets} />
        {upload && <Fold title="Oylik Excel faylini yuklash (o'tish davrida solishtirish uchun)">{upload}</Fold>}
      </div>
    );
  }
  const wb = await loadWorkbook(uploaded.id);
  if (!wb) {
    return (
      <Card>
        <EmptyState icon={FileSpreadsheet} title="Kitob topilmadi" text="Ro'yxatdan boshqa kitobni yoki «ERP ma'lumotidan» ni tanlang" />
      </Card>
    );
  }
  const editable = canEdit && !wb.cancelledAt;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <WorkbookPicker current={wb.id} items={pickItems} />
        <span className="text-xs text-slate-500">{wb.sheets.length} varaq · yuklangan {dateTime(wb.createdAt)}{+wb.updatedAt - +wb.createdAt > 60_000 ? ` · oxirgi tahrir ${dateTime(wb.updatedAt)}` : ""}</span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <LinkButton href={erpHref(wb.month <= thisMonth ? wb.month : thisMonth)} variant="ghost" size="sm">ERP ma&apos;lumotidan — {monthTitle(wb.month)}</LinkButton>
          <ExcelOnly><LinkButton href={`/ish-haqi/varaq-excel?id=${wb.id}`} variant="secondary" size="sm"><FileSpreadsheet size={14} /> Excel yuklab olish</LinkButton></ExcelOnly>
          {editable && <ConfirmButton action={cancelWorkbookAction.bind(null, wb.id)} label="Bekor qilish" reason="required" question="Kitob bekor qilinadi (o'chirilmaydi, ro'yxatda «bekor» bo'lib qoladi, tahrir yopiladi). Sababi?" className="text-xs" />}
        </span>
      </div>
      {wb.cancelledAt && <Callout tone="warning" title="Kitob bekor qilingan">{wb.cancelReason ?? "Sabab ko'rsatilmagan"} — faqat ko&apos;rish mumkin.</Callout>}
      <SheetGrid key={wb.id} canEdit={editable} initial={varaq}
        sheets={wb.sheets.map((x) => ({ id: x.id, name: x.name, hidden: x.hidden, data: x.data as unknown as SheetData }))} />
      {upload && <Fold title="Yangi Excel yuklash (boshqa oy yoki yangilangan fayl)">{upload}</Fold>}
    </div>
  );
}

/** Nasiya qarzlari: jami, oylik ulush, muddat, ushlangan / qolgan. Ushlangan — oy yakuni vedomosti tasdiqlangan oylar. */
function DebtTable({ debts, canCancel }: { debts: Debt[]; canCancel: boolean }) {
  const active = debts.filter((d) => !d.cancelledAt);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Faol qarzlar" value={String(active.filter((d) => d.left > 0).length)} icon={HandCoins} />
        <StatCard label="Jami berilgan" value={money(active.reduce((x, d) => x + d.amount, 0))} />
        <StatCard label="Ushlangan" value={money(active.reduce((x, d) => x + d.held, 0))} />
        <StatCard label="Qolgan" value={money(active.reduce((x, d) => x + d.left, 0))} tone="warning" />
      </div>
      <Card padded={false}>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Sana</Th><Th right>Summa</Th><Th right>Oyiga</Th><Th>Muddat</Th><Th right>Ushlangan</Th><Th right>Qolgan</Th><Th>Izoh</Th><Th></Th></tr></thead>
          <tbody>
            {debts.length === 0 && <tr><td colSpan={9}><Empty text="Qarz yo'q — Kirim-Chiqimda «Hodimlar bilan hisob-kitob» chiqimida «Oylikdan nasiya» belgilansa shu yerga tushadi" /></td></tr>}
            {debts.map((d) => (
              <Tr key={d.id} className={d.cancelledAt ? "opacity-50" : ""}>
                <Td className="font-medium"><Link href={`/employees/${d.employee.id}`} className="hover:underline">{d.employee.fullName}</Link><div className="text-xs font-normal text-slate-500">{d.employee.position}</div></Td>
                <Td>{date(d.date)}{d.account ? <div className="text-xs text-slate-500">{d.account}</div> : null}</Td>
                <Td right>{money(d.amount)}</Td>
                <Td right>{money(d.monthly)}</Td>
                <Td>{monthTitle(d.startMonth)} — {monthTitle(d.endMonth)}<div className="text-xs text-slate-500">{d.months} oy · {d.heldN} ushlangan</div></Td>
                <Td right>{money(d.held)}</Td>
                <Td right className="font-medium">{d.cancelledAt ? <Badge color="slate">Bekor</Badge> : d.left > 0 ? money(d.left) : <Badge color="green">Yopildi</Badge>}</Td>
                <Td className="text-slate-600">{d.cancelledAt ? d.cancelReason : d.note ?? "—"}</Td>
                <Td right>{canCancel && !d.cancelledAt && d.left > 0 && (
                  <ConfirmButton action={cancelEmployeeDebt.bind(null, d.id)} label="Bekor qilish" reason="required" question="Qarz oylikdan ushlanmay qo'yiladi (kassa chiqimi o'zgarmaydi). Sababi?" className="text-xs" />
                )}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
