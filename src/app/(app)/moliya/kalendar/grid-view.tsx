import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, LayoutList, TriangleAlert, Wallet } from "lucide-react";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { canDo } from "@/lib/permissions";
import { PEREKIT_CATEGORY } from "@/lib/cash-categories";
import { categoryOptions } from "@/lib/fin-report/categories";
import { paymentGrid, type GridItem, type GridRow, type PaymentGrid } from "@/lib/fin-report/payment-grid";
import { fmtNum, isoDate, money, moneyShort } from "@/lib/format";
import { Callout, Card, CardHeader, Empty, LinkButton, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { ExcelButton } from "@/app/(app)/logistika/excel-button";
import type { PayCat } from "./pay-form";
import { PaymentGridTable } from "./grid";

const dmy = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const SEC = { BANK: "Perechisleniye", CASH: "Naqd" } as const;

/** To'lov kalendari → «Excel ko'rinish»: to'lov grafigi matritsasi, bugungi va ertangi reja, bugungi kirim-chiqim. */
export async function PaymentGridView({ base }: { base: string }) {
  const [g, session, inOpts, outOpts, accounts] = await Promise.all([
    paymentGrid(), getSession(), categoryOptions("INCOME"), categoryOptions("EXPENSE"),
    db.cashAccount.findMany({ where: { isActive: true }, orderBy: [{ type: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
  ]);
  const canPlan = !!session && canDo(session, "moliya", "plan"), canPay = !!session && canDo(session, "cashflow", "create");
  const cats = (l: typeof inOpts): PayCat[] => l.filter((x) => x.name !== PEREKIT_CATEGORY).map((x) => ({ name: x.name, subs: x.subs }));
  const undated = (flow: "in" | "out") => g.rows.reduce((s, r) => s + (r.flow === flow ? r.undated : 0), 0);
  const T = g.todayCol, firstShort = g.days.findIndex((d, i) => i >= T && d.short >= 1), end = g.days[g.days.length - 1]!;
  const range = `${dmy(g.cols[0]!.iso)} – ${dmy(g.cols[g.cols.length - 1]!.iso)}`;

  return (
    <div data-wide>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold tracking-tight">To&apos;lov grafigi <span className="font-normal text-slate-500">{range}</span></h2>
        <LinkButton href={base} variant="secondary"><LayoutList size={16} /> Oddiy ko&apos;rinish</LinkButton>
        <ExcelButton file={`Tolov grafigi ${dmy(g.cols[T]!.iso)}`} sheets={[{ name: "Grafik", rows: sheetRows(g) }]} />
      </div>

      {firstShort >= 0 && (
        <Callout tone="danger" title={`${dmy(g.cols[firstShort]!.iso)} dan pul yetmaydi`}>
          O&apos;sha kuni {money(g.days[firstShort]!.short)}, {dmy(g.cols[g.cols.length - 1]!.iso)} gacha jami {money(end.shortSum)} kerak. Muddati kelishilmagan tushum — {money(undated("in"))}: qarzdorlardan sana oling yoki to&apos;lovlarni suring.
        </Callout>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Hozirgi pul" value={moneyShort(g.now.BANK.close + g.now.CASH.close)} hint={`bank ${moneyShort(g.now.BANK.close)} · naqd ${moneyShort(g.now.CASH.close)}`} icon={Wallet} />
        <StatCard label="Muddati yo'q tushum" value={moneyShort(undated("in"))} hint={`${g.rows.filter((r) => r.flow === "in" && r.undated >= 1).length} ta mijozdan sana olinmagan`} icon={ArrowDownLeft} tone="success" />
        <StatCard label="Muddati yo'q to'lov" value={moneyShort(undated("out"))} hint={`${g.rows.filter((r) => r.flow === "out" && r.undated >= 1).length} ta ta'minotchi bilan kelishilmagan`} icon={ArrowUpRight} tone="danger" />
        <StatCard label="Davr oxirida qoladi" value={moneyShort(end.bank + end.cash)} hint={dmy(g.cols[g.cols.length - 1]!.iso)} icon={TriangleAlert} tone={end.bank + end.cash < 0 ? "danger" : "default"} />
      </div>

      <PaymentGridTable grid={g} canPlan={canPlan} accounts={canPay ? accounts : []} inCats={cats(inOpts)} outCats={cats(outOpts)} today={isoDate()}
        planHref={base.replace(/kalendar$/, "tolov-rejasi")} />

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <DayPlan g={g} col={T} title="Bugungi reja" />
        <DayPlan g={g} col={T + 1} title="Ertangi reja" />
        <Card>
          <CardHeader title="Bugungi kirim-chiqim" action={<Link href="/payments" className="text-sm font-medium text-slate-600 hover:text-slate-900 hover:underline">Kassa / bank</Link>} />
          <Table>
            <thead><tr><Th /><Th right>Naqd</Th><Th right>Bank</Th><Th right>Jami</Th></tr></thead>
            <tbody>
              {([["open", "Kun boshida"], ["in", "+ Tushdi"], ["out", "− Chiqdi"], ["transfer", "± O'tkazma"], ["close", "Hozirgi qoldiq"]] as const).map(([k, l]) => (
                <Tr key={k} className={k === "close" ? "bg-slate-50 font-semibold" : undefined}><Td>{l}</Td><Td right>{fmtNum(g.now.CASH[k])}</Td><Td right>{fmtNum(g.now.BANK[k])}</Td><Td right>{fmtNum(g.now.CASH[k] + g.now.BANK[k])}</Td></Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>
    </div>
  );
}

function DayPlan({ g, col, title }: { g: PaymentGrid; col: number; title: string }) {
  const c = g.cols[col], d = g.days[col];
  if (!c || !d) return null;
  const list = g.rows.flatMap((r) => (r.sums[col] ? [{ r, amount: r.sums[col]!, items: r.cells[col]! }] : [])) as { r: GridRow; amount: number; items: GridItem[] }[];
  const tot = (section: "BANK" | "CASH", flow: "in" | "out") => list.reduce((s, x) => s + (x.r.section === section && x.r.flow === flow ? x.amount : 0), 0);
  return (
    <Card>
      <CardHeader title={title} action={<span className="text-sm text-slate-500">{dmy(c.iso)}</span>} />
      <Table maxHeight="50vh">
        <thead><tr><Th>Kimdan / kimga</Th><Th>Pul turi</Th><Th right>Tushadi</Th><Th right>Chiqadi</Th></tr></thead>
        <tbody>
          {list.length === 0 && <Empty text="Reja yo'q" />}
          {list.map(({ r, amount, items }) => (
            <Tr key={r.key}>
              <Td>{r.name}{items.some((i) => i.overdue) && <span className="text-xs font-normal text-red-600"> · muddati o&apos;tgan</span>}</Td>
              <Td className="text-slate-500">{SEC[r.section]}</Td>
              <Td right className="text-emerald-700">{r.flow === "in" ? fmtNum(amount) : ""}</Td>
              <Td right className="text-red-600">{r.flow === "out" ? fmtNum(amount) : ""}</Td>
            </Tr>
          ))}
          {list.length > 0 && (["CASH", "BANK"] as const).map((s) => (
            <Tr key={s} className="bg-slate-50 font-semibold"><Td>Jami</Td><Td>{SEC[s]}</Td><Td right>{fmtNum(tot(s, "in"))}</Td><Td right>{fmtNum(tot(s, "out"))}</Td></Tr>
          ))}
        </tbody>
      </Table>
      <p className="mt-2 text-[13px] text-slate-600">Kun oxirida qoladi: naqd <b className="tabular">{fmtNum(d.cash)}</b>, bank <b className={d.bank < 0 ? "tabular text-red-600" : "tabular"}>{fmtNum(d.bank)}</b>{d.toCash >= 1 && <> · bankdan naqdga olish kerak: <b className="tabular">{fmtNum(d.toCash)}</b></>}</p>
    </Card>
  );
}

/** Excel fayli: ekrandagi jadvalning o'zi, to'liq so'mda; tushum mijozlari ham ochiq. */
function sheetRows(g: PaymentGrid) {
  type R = Record<string, string | number | null>;
  const out: R[] = [];
  let no = 0;
  const days = (f: (i: number) => number | null | undefined): R => Object.fromEntries(g.cols.map((c, i) => [dmy(c.iso), f(i) || null]));
  const add = (name: string, f: (i: number) => number | null | undefined, x: { no?: number; total?: number; undated?: number; later?: number } = {}) =>
    out.push({ "№": x.no ?? null, Nomi: name, "Jami, so'm": x.total ?? null, "Muddati yo'q": x.undated || null, ...days(f), ...(g.hasLater ? { Keyin: x.later || null } : {}) });
  const total = (name: string, l: GridRow[]) => { const s = (f: (r: GridRow) => number) => l.reduce((a, r) => a + f(r), 0); add(name, (i) => s((r) => r.sums[i] ?? 0), { total: s((r) => r.total), undated: s((r) => r.undated), later: s((r) => r.later) }); };
  for (const sec of ["BANK", "CASH"] as const) {
    const of = (flow: "in" | "out") => g.rows.filter((r) => r.section === sec && r.flow === flow);
    add(SEC[sec].toUpperCase(), () => null);
    total("Tushum", of("in"));
    for (const r of of("in")) add(`   ${r.name}`, (i) => r.sums[i], { total: r.total, undated: r.undated, later: r.later });
    for (const r of of("out")) add(r.name, (i) => r.sums[i], { no: ++no, total: r.total, undated: r.undated, later: r.later });
    total("Jami chiqim", of("out"));
    if (sec === "BANK") add("Bankdan naqdga", (i) => g.days[i]!.toCash);
    add(sec === "BANK" ? "Bankdagi qoldiq" : "Naqd qoldiq", (i) => (sec === "BANK" ? g.days[i]!.bank : g.days[i]!.cash));
  }
  total("JAMI TUSHUM", g.rows.filter((r) => r.flow === "in"));
  total("JAMI CHIQIM", g.rows.filter((r) => r.flow === "out"));
  add("JAMI QOLDIQ", (i) => g.days[i]!.bank + g.days[i]!.cash);
  add("Shu kuni yetmaydi", (i) => g.days[i]!.short);
  add("Shu kungacha yig'ilgani", (i) => g.days[i]!.shortSum);
  add("Fakt: tushdi, bank", (i) => g.days[i]!.fact?.inBank); add("Fakt: chiqdi, bank", (i) => g.days[i]!.fact?.outBank);
  add("Fakt: tushdi, naqd", (i) => g.days[i]!.fact?.inCash); add("Fakt: chiqdi, naqd", (i) => g.days[i]!.fact?.outCash);
  return out;
}
