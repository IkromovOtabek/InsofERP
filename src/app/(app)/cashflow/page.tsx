import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, ArrowRightLeft, Wallet, Landmark, Undo2 } from "lucide-react";
import { accountBalances } from "@/lib/payments";
import { ConfirmButton } from "../payments/confirm-button";
import { PayReceiptForm } from "./pay-receipt-form";
import { CollapsibleRows } from "./collapsible-rows";
import { db } from "@/lib/db";
import { customerMarks } from "@/lib/finance";
import { CustomerName } from "@/components/customer-name";
import { requireRoles } from "@/lib/page-guard";
import { money, date, isoDate, opAt } from "@/lib/format";
import { Badge, Button, Card, Empty, InfoButton, PageHeader, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { DateRangeBar } from "@/components/date-range-bar";
import { SupplyApprovals } from "@/components/supply-approvals";
import { TxForm } from "./tx-form";
import { CashCloseRow, type CloseRow } from "./cash-close";
import { accountBalance, tashkentDay } from "@/lib/nazorat/checks";
import { cancelCashTx } from "./actions";
import { cancelNote, cancellerNames } from "@/lib/cancelled";
import { unpaidReceipts } from "@/lib/receipt-payables";
import { categoryOptions } from "@/lib/fin-report/categories";
import { cashVehicleOptions } from "@/lib/cash-entry";
import { TransferForm } from "./transfer-form";
import { cancelTransferAction } from "./transfer-actions";
import { listTransfers, transferKind } from "@/lib/cash-transfer";
import { JOURNAL_ONLY, TRANSFER_REF, txSign } from "@/lib/cash-tx";
import { canDo } from "@/lib/permissions";
import { CASH_METHOD_LABEL, type CashMethod } from "@/lib/cash-categories";
import { pathAllowed } from "@/lib/nav";
import { CashRow } from "../payments/cash-detail";
import { CashEditProvider } from "../payments/cash-edit";
import { Pager, pageOf } from "@/components/pager";
import { ExcelButton } from "@/components/excel-export";
import { canExportExcel } from "@/lib/perm-buttons";

// TRANSFER — hisoblararo o'tkazma: kirim ham, chiqim ham emas (Kirim/Chiqim jamiga kirmaydi), faqat qoldiqni o'zgartiradi.
// `sign` — hisob ko'chirmasida (hisob tanlanganda) shu hisobga ta'siri: +1 kirdi, −1 chiqdi; 0 — umumiy ko'rinish.
// `method` — to'lov usuli, hisob turidan (naqd kassa / bank); o'tkazmada — qatordagi hisob tomoni.
// `src` — qator tafsiloti (`payments/cash-detail.tsx`) uchun yozuv turi: mijoz to'lovi yoki kassa yozuvi (perekit oyog'i ham — hujjati ochiladi)
type Row = { id: string; src: "pay" | "tx"; date: Date; createdAt: Date; kind: "INCOME" | "EXPENSE" | "TRANSFER"; sign?: number; account: string; method: CashMethod; category: string; who: string; note: string | null; amount: number; href?: string; deletable: boolean; blacklisted?: boolean; contracted?: boolean; cancelled?: string | null };

/** Hisob qoldig'i berilgan sanagacha: mijoz to'lovlari + barcha yozuvlar (kirim, chiqim, boshlang'ich, o'tkazma) ishorasi bilan. */
async function statementBalance(cashAccountId: string, date: { lt: Date } | { lte: Date }) {
  const [p, t] = await Promise.all([
    db.payment.aggregate({ where: { cashAccountId, date }, _sum: { amount: true } }),
    db.cashTransaction.groupBy({ by: ["type"], where: { cashAccountId, date, cancelledAt: null }, _sum: { amount: true } }),
  ]);
  return Number(p._sum.amount ?? 0) + t.reduce((x, g) => x + txSign(g.type) * Number(g._sum.amount ?? 0), 0);
}

type JournalFilter = { tab: string; from: Date; to: Date; acc?: string; cat?: string; method?: CashMethod };

/** Jurnal qatorlari: mijoz to'lovlari + kassa yozuvlari, tab va filtrlar bilan, yangisi tepada (sahifa va Excel bir manbadan). */
async function cashJournal({ tab, from, to, acc, cat, method }: JournalFilter): Promise<Row[]> {
  const [payments, txs] = await Promise.all([
    db.payment.findMany({ where: { date: { gte: from, lte: to }, ...(acc ? { cashAccountId: acc } : {}) }, include: { customer: true, invoice: true, cashAccount: true, createdBy: { select: { fullName: true } } } }),
    // Boshlang'ich qoldiq (OPENING) kirim ham, chiqim ham emas — u faqat hisob qoldig'ida (Boshlang'ich qoldiqlar bo'limi).
    // O'tkazma yozuvlari (TRANSFER_IN/OUT) jurnalda o'z qatori bilan ko'rinadi, lekin kirim/chiqim jamiga kirmaydi.
    db.cashTransaction.findMany({ where: { ...JOURNAL_ONLY, date: { gte: from, lte: to }, ...(acc ? { cashAccountId: acc } : {}) }, include: { cashAccount: true, supplier: true, createdBy: true } }),
  ]);
  const [marks, supplyTx, cNames] = await Promise.all([
    customerMarks(payments.map((p) => p.customerId)),
    // Ta'minot zanjirining chiqimlari kirimga bog'langan bo'lsa ham bu yerdan o'chirilmaydi
    db.supplyRequest.findMany({ where: { cashTxId: { in: txs.filter((t) => t.refType === "GoodsReceipt").map((t) => t.id) } }, select: { cashTxId: true } }),
    // Bekor qilingan yozuv jurnalda «Bekor qilingan» belgisi bilan qoladi, lekin kirim/chiqim jamiga kirmaydi
    cancellerNames(txs),
  ]);
  const supplyTxIds = new Set(supplyTx.map((x) => x.cashTxId));
  return [
    ...payments.map((p): Row => ({ id: p.id, src: "pay", date: p.date, createdAt: p.createdAt, kind: "INCOME", account: p.cashAccount.name, method: p.cashAccount.type, category: p.invoice ? `Mijoz to'lovi · ${p.invoice.invoiceNo}` : "Mijoz avansi", who: p.customer.name, note: [p.note, p.createdBy ? `kiritdi: ${p.createdBy.fullName}` : null].filter(Boolean).join(" · ") || null, amount: Number(p.amount), href: `/customers/${p.customerId}`, deletable: false, blacklisted: marks.black.has(p.customerId), contracted: marks.contract.has(p.customerId) })),
    // Hujjatdan avtomatik yozilgan chiqim (kirim hujjati / sklad kirimi) — ustiga bosilsa batafsili ochiladi
    // O'tkazma: umumiy ko'rinishda bitta qator (chiqish tomoni "Kassa → Bank"); hisob tanlansa — shu hisob tomoni (+/−)
    ...txs.filter((t) => acc || t.type !== "TRANSFER_IN").map((t): Row => t.type === "TRANSFER_OUT" || t.type === "TRANSFER_IN" ? {
      id: t.id, src: "tx", date: t.date, createdAt: t.createdAt, kind: "TRANSFER", sign: acc ? txSign(t.type) : 0, account: `${t.cashAccount.name} ${t.counterparty ?? ""}`.trim(), method: t.cashAccount.type,
      category: acc ? (t.type === "TRANSFER_OUT" ? "Perekit · chiqdi" : "Perekit · kirdi") : "Perekit (hisoblararo)", who: "—", note: [t.note, `kiritdi: ${t.createdBy.fullName}`].filter(Boolean).join(" · "), amount: Number(t.amount), deletable: false,
    } : {
      id: t.id, src: "tx", date: t.date, createdAt: t.createdAt, kind: t.type === "EXPENSE" ? "EXPENSE" : "INCOME", account: t.cashAccount.name, method: t.cashAccount.type,
      category: t.refType && t.refType !== TRANSFER_REF ? `Kirim · ${t.category}` : t.category,
      who: t.supplier?.name ?? t.counterparty ?? "—", note: [t.note, `kiritdi: ${t.createdBy.fullName}`].filter(Boolean).join(" · "), amount: Number(t.amount), cancelled: cancelNote(t, cNames),
      href: t.refType === "GoodsReceipt" && t.refId ? `/receipts/${t.refId}`
        : t.refType === "StockIn" && t.refId ? `/stock?tab=moves&ref=${t.refId}`
        : t.refType === "MechanicRequest" && t.refId ? `/mexanik-sorovlar/${t.refId}`
        : undefined,
      // Hujjatga bog'langanini bu yerdan bekor qilib bo'lmaydi — hujjatning o'zidan tuzatiladi. Istisno: kirim hujjatiga
      // to'lov (bekor qilinsa kirim yana "to'lanmagan" bo'ladi), ta'minot zanjirinikidan tashqari. Bekor qilingani — tugmasiz
      deletable: !t.cancelledAt && (!t.refType || (t.refType === "GoodsReceipt" && !supplyTxIds.has(t.id))),
    }),
  ].filter((r) => (tab === "all" || r.kind === tab || (r.kind === "TRANSFER" && (tab === "EXPENSE" ? r.sign !== 1 : tab === "INCOME" && r.sign === 1))) && (!cat || r.category === cat || r.category.endsWith(`· ${cat}`)) && (!method || r.method === method)).sort((a, b) => b.date.getTime() - a.date.getTime());
}

/** «To'lanmagan kirimlar»da avval shuncha qator chiziladi. */
const UNPAID_LIMIT = 20;

const KIND_LABEL: Record<Row["kind"], string> = { INCOME: "Kirim", EXPENSE: "Chiqim", TRANSFER: "Perekit" };

/** Kirim-Chiqim: mijoz to'lovlari (Payment) + boshqa kirimlar va barcha chiqimlar (CashTransaction) bitta jurnalda. */
export default async function CashflowPage({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string; to?: string; account?: string; category?: string; method?: string; sahifa?: string; qarzlar?: string }> }) {
  // Yozish formasi modul ruxsati bilan: direktor faqat ko'rishni bergan xodimga chiqmaydi
  const s = await requireRoles(["CASHIER", "ACCOUNTING", "FINANCE"], { module: "cashflow" });
  const canCreate = canDo(s, "cashflow", "create");
  // Tugmalar server action'lari bilan bir qoidadan (`cancelCashTx` → cashflow.delete): direktor bergan ruxsat ham hisobga olinadi
  const canDelete = canDo(s, "cashflow", "delete");
  const sp = await searchParams;
  const tab = sp.tab ?? "all";
  const now = new Date();
  const from = new Date(sp.from ?? isoDate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const to = new Date(sp.to ?? isoDate(now)); to.setHours(23, 59, 59, 999);
  const acc = sp.account || undefined;
  const cat = sp.category || undefined; // egasi dashbordidan "kategoriya → detalizatsiya" havolasi
  const method = sp.method === "CASH" || sp.method === "BANK" ? sp.method : undefined;

  const filter: JournalFilter = { tab, from, to, acc, cat, method };

  const [accounts, suppliers, rows, balance, transfers, openingBal] = await Promise.all([
    db.cashAccount.findMany({ where: { isActive: true }, orderBy: { name: "asc" } }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    cashJournal(filter),
    // Hisob qoldiqlari (butun davr): mijoz to'lovlari + kirim − chiqim ± o'tkazmalar — Kassa/bank sahifasi bilan bir manba
    accountBalances(),
    listTransfers({ from, to, accountId: acc }),
    // Hisob ko'chirmasi: tanlangan hisobning davr boshi va oxiridagi qoldig'i (to'lovlar + barcha yozuvlar ishorasi bilan)
    acc ? Promise.all([statementBalance(acc, { lt: from }), statementBalance(acc, { lte: to })]).then(([open, close]) => ({ open, close })) : Promise.resolve(null),
  ]);
  const canTransfer = canDo(s, "cashflow", "transfer");
  // Kassani yopish (Nazorat): naqd kassalar, tizimdagi qoldiq va bugungi sanoq
  const canClose = canDo(s, "cashflow", "close");
  const closeDay = tashkentDay();
  const [cashAccs, todayCounts] = await Promise.all([
    db.cashAccount.findMany({ where: { type: "CASH", isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.cashCount.findMany({ where: { day: closeDay }, select: { cashAccountId: true, counted: true, diff: true, updatedAt: true } }),
  ]);
  const countOf = new Map(todayCounts.map((c) => [c.cashAccountId, c]));
  const closeRows: CloseRow[] = await Promise.all(cashAccs.map(async (a) => {
    const c = countOf.get(a.id);
    return { id: a.id, name: a.name, system: await accountBalance(a.id), counted: c ? Number(c.counted) : null, diff: c ? Number(c.diff) : null, at: c ? `${String(c.updatedAt.getHours()).padStart(2, "0")}:${String(c.updatedAt.getMinutes()).padStart(2, "0")}` : null };
  }));
  const canStorno = canDo(s, "cashflow", "transfer_storno");

  const canPay = canDo(s, "cashflow", "pay"); // `payReceipt` bilan bir qoida
  const [unpaid, incomeCats, expenseCats, projects, loans, systemCats] = await Promise.all([
    unpaidReceipts(),
    // Kategoriya daraxti (Manba → Sub manba), loyihalar va kreditlar — formadagi tanlovlar uchun (`lib/fin-report`)
    categoryOptions("INCOME"),
    categoryOptions("EXPENSE"),
    db.project.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.loan.findMany({ where: { cancelledAt: null, closedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } }),
    // Tizim manbalari (kod nomiga tayanadi) — formada qalam / savatcha chiqmaydi
    db.cashCategory.findMany({ where: { isSystem: true }, select: { name: true } }),
  ]);
  // Manba / sub manba yonidagi qalam va savatcha (`lib/quick-add-actions.ts`): yozuvni tahrirlash / o'chirish huquqi yoki kategoriyalarni yuritish
  const canEditCat = canDo(s, "cashflow", "edit") || canDo(s, "moliya", "categories");
  const canDeleteCat = canDo(s, "cashflow", "delete") || canDo(s, "moliya", "categories");
  // Jurnal qatori bosilsa — Kassa / bank dagi tafsilot oynasi: Tahrirlash, Bekor qilish, O'chirish (ruxsatni server har qatorga hal qiladi,
  // `payments/row-detail.ts`). Oyna `/payments` huquqi bilan o'qiladi — u yopiq xodimga oddiy qator (faqat bekor qilish tugmasi) qoladi
  const canDetail = pathAllowed("/payments", s.role, s.perms);
  // Faol mijozlar — kirim formasidagi «Mijoz qarziga» (qarz to'lovi) va tahrir oynasi uchun bir so'rov
  const activeCustomers = canCreate || (canDetail && canDo(s, "cashflow", "edit"))
    ? await db.customer.findMany({ where: { isActive: true, isInternal: false }, orderBy: { name: "asc" }, select: { id: true, name: true } })
    : [];
  // «Hodimlar bilan hisob-kitob» chiqimi: xodimlar, brigadalar va komandalar (formadagi «Kimga»)
  const staff = canCreate ? await Promise.all([
    db.employee.findMany({ where: { isActive: true, firedAt: null }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } }),
    db.brigade.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.team.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]).then(([e, b, t]) => ({ employees: e.map((x) => ({ id: x.id, name: `${x.fullName} · ${x.position}` })), brigades: b, teams: t, month: isoDate(now).slice(0, 7) })) : undefined;
  const editCustomers = canDetail && canDo(s, "cashflow", "edit") ? activeCustomers : [];
  // Transport chiqimidagi «Mashina» (yangi yozuv va tahrir) — Hisob varag'ida shu mashina qatoriga
  const fleet = canCreate || (canDetail && canDo(s, "cashflow", "edit")) ? await cashVehicleOptions() : { vehicles: [], transportCats: [] };
  const editOptions = { accounts: accounts.map((a) => ({ id: a.id, name: a.name, type: a.type })), income: incomeCats, expense: expenseCats, customers: editCustomers, canAddSub: canCreate || canDo(s, "moliya", "categories"), loans, projects, canAddLoan: canCreate || canDo(s, "moliya", "loans"), ...fleet };


  const inc = rows.filter((r) => r.kind === "INCOME" && !r.cancelled).reduce((x, r) => x + r.amount, 0);
  const exp = rows.filter((r) => r.kind === "EXPENSE" && !r.cancelled).reduce((x, r) => x + r.amount, 0);
  const byCat = new Map<string, number>();
  for (const r of rows.filter((r) => r.kind === "EXPENSE" && !r.cancelled)) byCat.set(r.category, (byCat.get(r.category) ?? 0) + r.amount);
  const qs = (t: string) => `/cashflow?tab=${t}&from=${isoDate(from)}&to=${isoDate(to)}${acc ? `&account=${acc}` : ""}${cat ? `&category=${encodeURIComponent(cat)}` : ""}${method ? `&method=${method}` : ""}`;

  const pg = pageOf(sp.sahifa, rows.length);
  // Bitta ro'yxat hamma formaga: har qatorga yangi massiv berilsa, brauzerga ham har safar qayta yuboriladi
  const accOpts = accounts.map((a) => ({ id: a.id, name: a.name, type: a.type }));
  // To'lanmagan kirimlar (har qatorda to'lov formasi) — avval birinchi qismi, qolgani havola bilan
  const allUnpaid = sp.qarzlar === "hammasi" || unpaid.length <= UNPAID_LIMIT + 5;
  const unpaidShown = allUnpaid ? unpaid : unpaid.slice(0, UNPAID_LIMIT);
  // Excel — barcha qatorlar (faqat ko'rinib turgan sahifa emas): tugma bosilganda shu filtr bilan qayta o'qiladi
  async function loadExcel() {
    "use server";
    const who = await requireRoles(["CASHIER", "ACCOUNTING", "FINANCE"], { module: "cashflow" });
    if (!canExportExcel(who, "/cashflow")) return [];
    const [list, moves, debts] = await Promise.all([cashJournal(filter), listTransfers({ from: filter.from, to: filter.to, accountId: filter.acc }), unpaidReceipts()]);
    return [
      { name: "Jurnal", rows: list.map((r) => ({
        "Sana": date(r.date), "Turi": KIND_LABEL[r.kind], "Kategoriya": r.category, "Kimdan / kimga": r.who, "Hisob": r.account, "Usul": CASH_METHOD_LABEL[r.method],
        "Summa": r.kind === "EXPENSE" || r.sign === -1 ? -r.amount : r.amount, "Izoh": r.note, "Bekor qilingan": r.cancelled ?? null,
      })) },
      { name: "Perekit", rows: moves.map((t) => ({
        "Hujjat": t.docNo, "Sana": date(t.date), "Qayerdan": t.from, "Qayerga": t.to, "Summa": t.amount, "Komissiya": t.fee || null,
        "Holat": t.cancelledAt ? "Bekor qilingan" : "O'tkazildi", "Izoh": t.note ?? null,
      })) },
      { name: "To'lanmagan kirimlar", rows: debts.map((d) => ({ "Sana": date(d.date), "Kirim": d.docNo, "Yetkazuvchi": d.supplier, "Jami": d.total, "To'langan": d.paid, "Qolgan": d.left })) },
    ].filter((x) => x.rows.length > 0);
  }

  return (
    <div>
      <PageHeader title="Kirim-Chiqim" subtitle={cat ? `Detalizatsiya: «${cat}» — sana, summa, kontragent, hisob, kim kiritgan. ` : undefined}
        info="Pul oqimi jurnali: mijoz to'lovlari (Kassa/bank'dan avtomatik), boshqa kirimlar va barcha chiqimlar." action={<>
          {cat && <Link href={`/cashflow?tab=${tab}&from=${isoDate(from)}&to=${isoDate(to)}`} className="text-sm text-slate-500 hover:text-slate-900">✕ Filtrni olib tashlash</Link>}
          <ExcelButton file={`Kirim-Chiqim ${date(from)} — ${date(to)}`} load={loadExcel} />
        </>} />
      <DateRangeBar base="/cashflow" from={from} to={to} names={{ from: "from", to: "to" }} keep={{ tab, category: cat, account: acc, method }} />
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Kirim (davr)" value={money(inc)} icon={ArrowDownLeft} tone="success" href={`${qs("INCOME")}#jurnal`} />
        <StatCard label="Chiqim (davr)" value={money(exp)} icon={ArrowUpRight} tone={exp > 0 ? "danger" : "default"} href={`${qs("EXPENSE")}#jurnal`} />
        <StatCard label="Sof oqim" value={money(inc - exp)} icon={Wallet} tone={inc - exp >= 0 ? "success" : "danger"} href={`${qs("all")}#jurnal`} />
        <StatCard label="Hisoblar qoldig'i" value={money([...balance.values()].reduce((a, b) => a + b, 0))} icon={Landmark} hint={accounts.map((a) => `${a.name}: ${money(balance.get(a.id) ?? 0)}`).join(" · ")} href="/payments" />
      </div>
      {openingBal && (
        <p className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
          Hisob ko&apos;chirmasi — <b>{accounts.find((a) => a.id === acc)?.name ?? "hisob"}</b>: davr boshida <b className="tabular-nums">{money(openingBal.open)}</b>, davr oxirida <b className="tabular-nums">{money(openingBal.close)}</b> (o&apos;tkazmalar bilan).
        </p>
      )}

      {/* Moliya tasdig'i: Sotuv bo'limi tasdiqlagan ta'minot zayavkalari — soat ikonkasi bilan */}
      <SupplyApprovals mode="finance" />

      {/* Sklad/snabjeniye yozgan kirimlar — pulini moliya to'laydi */}
      {unpaid.length > 0 && (
        <Card className="mb-6">
          <CollapsibleRows
            title={<>To&apos;lanmagan kirimlar <Badge color="amber">{unpaid.length}</Badge>
              <InfoButton title="To'lanmagan kirimlar" className="ml-1">
                <p>Xomashyo skladga kirim qilingan, yetkazuvchiga hali to&apos;liq pul to&apos;lanmagan.</p>
                <p>Summa bo&apos;sh qolsa — qolgani to&apos;liq to&apos;lanadi; qisman to&apos;lash uchun summani yozing.</p>
              </InfoButton></>}
            intro={<p className="mb-3 text-sm text-slate-500">Qolgan jami {money(unpaid.reduce((x, r) => x + r.left, 0))}</p>}
            head={<tr><Th>Sana</Th><Th>Kirim</Th><Th>Yetkazuvchi</Th><Th right>Summa</Th><Th></Th></tr>}>
              {unpaidShown.map((r) => (
                <Tr key={r.id}>
                  <Td>{date(r.date)}</Td>
                  <Td><Link href={`/receipts/${r.id}`} prefetch={false} className="font-medium text-slate-800 hover:underline">{r.docNo} →</Link> <span className="text-xs text-slate-500">{r.lines} qator</span></Td>
                  <Td>{r.supplier}</Td>
                  <Td right className="font-medium">{money(r.left)}{r.paid > 0.005 && <span className="block text-xs font-normal text-slate-500">jami {money(r.total)}, to&apos;langan {money(r.paid)}</span>}</Td>
                  <Td>
                    {canPay ? (
                      <PayReceiptForm receiptId={r.id} left={r.left} accounts={accOpts} />
                    ) : <span className="text-xs text-slate-500">Moliya to&apos;laydi</span>}
                  </Td>
                </Tr>
              ))}
          </CollapsibleRows>
          {!allUnpaid && (
            <Link href={`${qs(tab)}&qarzlar=hammasi`} prefetch={false} scroll={false} className="mt-3 block rounded-lg border border-slate-200 bg-white p-2 text-center text-sm font-medium text-slate-700 hover:bg-slate-50">
              Yana {unpaid.length - UNPAID_LIMIT} ta to&apos;lanmagan kirim
            </Link>
          )}
        </Card>
      )}

      {closeRows.length > 0 && (
        <div id="kassa-yopish" className="scroll-mt-20"><Card className="mb-6">
          <h2 className="mb-2 flex items-center gap-1 font-semibold">Kassani yopish
            <InfoButton title="Kassani yopish">Kun oxirida naqdni sanab kiriting — farq Nazoratda (direktorga 19:00 dagi hisobotda) ko&apos;rinadi.</InfoButton>
          </h2>
          {closeRows.map((r) => <CashCloseRow key={r.id} row={r} canClose={canClose} />)}
        </Card></div>
      )}

      <div className="mb-6 grid grid-cols-1 gap-5 lg:grid-cols-5">
        {canCreate && (
          <Card className="lg:col-span-3">
            <h2 className="mb-3 font-semibold">Yangi kirim / chiqim</h2>
            <TxForm accounts={accOpts} canPerekit={canTransfer} canAdd={canCreate} canEditCat={canEditCat} canDeleteCat={canDeleteCat} lockedCats={systemCats.map((c) => c.name)} clientToken={crypto.randomUUID()} suppliers={suppliers} customers={activeCustomers} receipts={unpaid.map((r) => ({ id: r.id, supplierId: r.supplierId, label: `${r.docNo} · ${r.supplier} · qolgan ${money(r.left)}` }))} incomeCats={incomeCats} expenseCats={expenseCats} projects={projects} loans={loans} staff={staff} vehicles={fleet.vehicles} transportCats={fleet.transportCats} />
          </Card>
        )}
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-semibold">Chiqimlar kategoriya bo&apos;yicha</h2>
          {byCat.size === 0 ? <p className="text-sm text-slate-500">Davrda chiqim yo&apos;q</p> : (
            <ul className="space-y-1.5 text-sm">
              {[...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-3"><span className="truncate text-slate-700">{k}</span><span className="font-medium tabular-nums">{money(v)}</span></li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Hisoblararo o'tkazma: kassa → bank (inkassatsiya), bank → kassa (naqdlashtirish), kassa → kassa */}
      <Card className="mb-6">
        <h2 className="mb-3 flex items-center gap-2 font-semibold"><ArrowRightLeft size={16} /> Perekit — o&apos;z hisoblararo o&apos;tkazma
          <InfoButton title="Perekit — o'z hisoblararo o'tkazma">Pul bir hisobdan boshqasiga o&apos;tadi — kirim ham, chiqim ham emas (P&amp;L ga kirmaydi). Bank komissiyasi «Bank xizmati» chiqimi bo&apos;lib yoziladi.</InfoButton>
        </h2>
        {canTransfer && accounts.length >= 2 && (
          <TransferForm accounts={accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, balance: balance.get(a.id) ?? 0 }))} clientToken={crypto.randomUUID()} />
        )}
        {canTransfer && accounts.length < 2 && <p className="text-sm text-slate-500">O&apos;tkazma uchun kamida ikkita faol hisob kerak (Sozlamalar → Kassa / hisoblar).</p>}
        <div className="mt-4">
          <Table>
            <thead><tr><Th>Hujjat</Th><Th>Sana</Th><Th>Yo&apos;nalish</Th><Th right>Summa</Th><Th right>Komissiya</Th><Th>Holat</Th><Th>Izoh</Th><Th></Th></tr></thead>
            <tbody>
              {transfers.length === 0 && <Empty text="Davrda o'tkazma yo'q" />}
              {transfers.map((t) => (
                <Tr key={t.id}>
                  <Td className="font-medium whitespace-nowrap">{t.docNo}</Td>
                  <Td className="whitespace-nowrap">{opAt(t.date, t.createdAt)}</Td>
                  <Td><span className="text-slate-800">{t.from} → {t.to}</span><span className="block text-xs text-slate-500">{transferKind(t.fromType, t.toType)} · {t.by}</span></Td>
                  <Td right className="font-medium tabular-nums">{money(t.amount)}</Td>
                  <Td right className="tabular-nums text-slate-500">{t.fee > 0 ? money(t.fee) : "—"}</Td>
                  <Td>{t.cancelledAt ? <Badge color="red">Bekor qilingan</Badge> : <Badge color="green">O&apos;tkazildi</Badge>}{t.cancelledAt && <span className="block text-xs text-slate-500">{t.cancelReason}{t.cancelledBy ? ` · ${t.cancelledBy}` : ""}</span>}</Td>
                  <Td className="text-slate-500">{t.note ?? ""}</Td>
                  <Td>{!t.cancelledAt && canStorno && <ConfirmButton action={cancelTransferAction.bind(null, t.id)} reason="required" label="" title="Bekor qilish" icon={<Undo2 size={14} />} question={`${t.docNo} (${money(t.amount)}) bekor qilinsinmi? Ikkala hisob yozuvi ham bekor bo'ladi.`} okText="Bekor qilindi" className="h-7 px-1.5" />}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      </Card>

      <div id="jurnal" className="mb-3 flex scroll-mt-20 flex-wrap items-center gap-3">
        <Tabs current={tab} className="mb-0" items={[{ key: "all", label: "Hammasi", href: qs("all") }, { key: "INCOME", label: "Kirim", href: qs("INCOME") }, { key: "EXPENSE", label: "Chiqim", href: qs("EXPENSE") }, { key: "TRANSFER", label: "Perekit", href: qs("TRANSFER") }]} />
        <form className="flex flex-wrap items-center gap-2 text-sm">
          <input type="hidden" name="tab" value={tab} />
          {cat && <input type="hidden" name="category" value={cat} />}
          <input type="hidden" name="from" value={isoDate(from)} />
          <input type="hidden" name="to" value={isoDate(to)} />
          <select name="account" aria-label="Kassa / hisob" defaultValue={acc ?? ""} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm"><option value="">Barcha hisoblar</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <select name="method" aria-label="To'lov usuli" defaultValue={method ?? ""} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm"><option value="">Naqd va bank</option>{(["CASH", "BANK"] as const).map((m) => <option key={m} value={m}>{CASH_METHOD_LABEL[m]}</option>)}</select>
          <Button variant="secondary" className="h-9 text-sm">Ko&apos;rsatish</Button>
        </form>
        {canDetail && <InfoButton title="Kirim-Chiqim jurnali">Qatorni bosing — kim va qachon kiritgani, amallar tarixi; tahrirlash, bekor qilish va o&apos;chirish (ruxsatga qarab).</InfoButton>}
      </div>
      <CashEditProvider options={editOptions}>
      <Table>
        <thead><tr><Th>Sana</Th><Th>Turi</Th><Th>Kategoriya</Th><Th>Kimdan / kimga</Th><Th>Hisob</Th><Th right>Summa</Th><Th>Izoh</Th><Th></Th></tr></thead>
        <tbody>
          {rows.length === 0 && <Empty text="Davrda harakat yo'q" />}
          {rows.slice(pg.from, pg.to).map((r) => {
            const cells = (<>
              <Td className="whitespace-nowrap">{opAt(r.date, r.createdAt)}</Td>
              <Td>{r.kind === "TRANSFER" ? <Badge color="blue">Perekit</Badge> : r.kind === "INCOME" ? <Badge color="green">Kirim</Badge> : <Badge color="red">Chiqim</Badge>}{r.cancelled && <span className="mt-1 block"><Badge color="slate">Bekor qilingan</Badge></span>}</Td>
              <Td>{r.href ? <Link href={r.href} prefetch={false} className="font-medium text-slate-800 hover:underline">{r.category} →</Link> : r.category}</Td>
              <Td><CustomerName name={r.who} blacklisted={!!r.blacklisted} contracted={!!r.contracted} href={r.href} /></Td>
              <Td className="text-slate-500">{r.account}{r.kind !== "TRANSFER" && <span className="mt-1 block"><Badge color={r.method === "CASH" ? "amber" : "slate"} dot={false}>{CASH_METHOD_LABEL[r.method]}</Badge></span>}</Td>
              {r.kind === "TRANSFER"
                ? <Td right className="font-medium text-sky-700">{r.sign === 1 ? "+" : r.sign === -1 ? "−" : "⇄ "}{money(r.amount)}</Td>
                : <Td right className={r.cancelled ? "font-medium text-slate-400 line-through" : r.kind === "INCOME" ? "font-medium text-emerald-700" : "font-medium text-red-600"}>{r.kind === "INCOME" ? "+" : "−"}{money(r.amount)}</Td>}
              <Td className="text-slate-500">{r.note ?? ""}{r.cancelled && <span className="block text-xs text-red-600">Bekor qilindi: {r.cancelled}</span>}</Td>
              <Td>{r.deletable && canDelete && <ConfirmButton action={cancelCashTx.bind(null, r.id)} reason="required" label="" title="Bekor qilish" icon={<Undo2 size={14} />} question={`${r.kind === "INCOME" ? "Kirim" : "Chiqim"} ${money(r.amount)} bekor qilinsinmi?`} okText="Bekor qilindi" className="h-7 px-1.5" />}</Td>
            </>);
            const cls = r.cancelled ? "bg-slate-50/60 text-slate-400" : undefined;
            return canDetail
              ? <CashRow key={r.id} kind={r.src} id={r.id} className={cls}>{cells}</CashRow>
              : <Tr key={r.id} className={cls}>{cells}</Tr>;
          })}
        </tbody>
      </Table>
      </CashEditProvider>
      <Pager p={pg} total={rows.length} href={(n) => `${qs(tab)}&sahifa=${n}#jurnal`} />
    </div>
  );
}
