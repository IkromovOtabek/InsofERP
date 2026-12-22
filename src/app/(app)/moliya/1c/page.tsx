import Link from "next/link";
import { AlertTriangle, Ban, CheckCircle2, ListChecks, RefreshCw, Settings2, Wallet } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { date, dateTime, isoDate, money } from "@/lib/format";
import type { OneCStatus } from "@/generated/prisma";
import { loadCategories, toTree } from "@/lib/fin-report/categories";
import { SALES_CATEGORY } from "@/lib/cash-categories";
import { BANK_ACCOUNT, ONEC_OP_LABEL, ONEC_STATUS_LABEL, PAY_KEY, TRANSFER_KEY, accKey, catKey, onecPayload, type OneCFacts } from "@/lib/onec/labels";
import { Badge, Callout, Card, CardHeader, Empty, PageHeader, Section, StatCard, Table, Tabs, Td, Th, Tr, type BadgeColor } from "@/components/ui";
import { ConfirmButton } from "../../payments/confirm-button";
import { ConfigForm, InnForm, MapForm } from "./forms";
import { doneAction, skipAction, syncAction, undoneAction, unskipAction } from "./actions";

/**
 * 1C — bank (perechisleniye) operatsiyalari navbati. Hozircha ulanish yo'q: navbat, moslash va INN tayyorlanadi,
 * buxgalter 1C ga o'zi kiritganini belgilab boradi (`lib/onec`).
 */
const PAGE = 100;
const TABS = {
  navbat: ["READY", "ERROR"], toldirish: ["BLOCKED"], yuborilgan: ["SENT"], chetda: ["SKIPPED"],
} as const satisfies Record<string, readonly OneCStatus[]>;
type DocTab = keyof typeof TABS;
const STATUS_COLOR: Record<OneCStatus, BadgeColor> = { BLOCKED: "amber", READY: "blue", SENT: "green", ERROR: "red", SKIPPED: "slate" };
const EMPTY: Record<DocTab, string> = {
  navbat: "Navbat bo'sh", toldirish: "To'ldirilishi kerak bo'lgan yozuv yo'q", yuborilgan: "Hali 1C da bor deb belgilangan yozuv yo'q", chetda: "Chetga qo'yilgan yozuv yo'q",
};
const btn = "whitespace-nowrap text-[13px] font-medium text-brand-700 hover:underline";

export default async function OneCPage({ searchParams }: { searchParams: Promise<{ tab?: string; bet?: string }> }) {
  const s = await requirePage("/moliya/1c");
  const canWrite = canDo(s, "moliya", "onec");
  const sp = await searchParams;
  const [cfg, groups] = await Promise.all([
    db.oneCConfig.findUnique({ where: { id: "main" } }),
    db.oneCDoc.groupBy({ by: ["status"], _count: { _all: true }, _sum: { amount: true } }),
  ]);
  const on = !!cfg?.enabled;
  const tab = sp.tab === "moslash" || sp.tab && sp.tab in TABS ? (sp.tab as DocTab | "moslash") : on ? "navbat" : "moslash";
  const count = (t: DocTab) => groups.filter((g) => (TABS[t] as readonly OneCStatus[]).includes(g.status)).reduce((n, g) => n + g._count._all, 0);
  const sum = (t: DocTab) => groups.filter((g) => (TABS[t] as readonly OneCStatus[]).includes(g.status)).reduce((n, g) => n + Number(g._sum.amount ?? 0), 0);

  return (
    <div>
      <PageHeader
        eyebrow="Moliya"
        title="1C"
        info={
          <div className="space-y-2">
            <p>Bank hisoblaridagi kirim, chiqim va o&apos;tkazmalar 1C uchun navbatga yig&apos;iladi. Naqd pul va boshlang&apos;ich qoldiq kirmaydi.</p>
            <p>1C ga ulanish hali yoqilmagan: hujjatlar o&apos;zi ketmaydi. 1C ga qo&apos;lda kiritilganini «1C da bor» bilan belgilang — keyin ERP&apos;da o&apos;zgarsa yoki bekor qilinsa, yozuv yana navbatga chiqadi.</p>
          </div>
        }
        action={canWrite && on ? <ConfirmButton action={syncAction} label="Yangilash" question="Bank yozuvlari bilan solishtirilsinmi?" icon={<RefreshCw size={14} />} className="text-slate-600 hover:bg-slate-100" /> : undefined}
      />

      {!on && <Callout tone="warning" title="Navbat yoqilmagan">Avval bank hisoblari va manbalarni moslang, keyin boshlanish sanasini tanlab navbatni yoqing.</Callout>}
      {on && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Navbatda" value={money(sum("navbat"))} hint={`${count("navbat")} ta yozuv`} icon={ListChecks} href="/moliya/1c?tab=navbat" />
          <StatCard label="To'ldirish kerak" value={money(sum("toldirish"))} hint={`${count("toldirish")} ta yozuv`} icon={AlertTriangle} tone={count("toldirish") ? "warning" : "default"} href="/moliya/1c?tab=toldirish" />
          <StatCard label="1C da bor" value={money(sum("yuborilgan"))} hint={`${count("yuborilgan")} ta yozuv`} icon={CheckCircle2} href="/moliya/1c?tab=yuborilgan" />
          <StatCard label="Chetga qo'yilgan" value={money(sum("chetda"))} hint={`${count("chetda")} ta yozuv`} icon={Ban} href="/moliya/1c?tab=chetda" />
        </div>
      )}
      <Tabs
        current={tab}
        items={[
          { key: "navbat", label: "Navbat", href: "/moliya/1c?tab=navbat", count: count("navbat") },
          { key: "toldirish", label: "To'ldirish kerak", href: "/moliya/1c?tab=toldirish", count: count("toldirish") },
          { key: "yuborilgan", label: "1C da bor", href: "/moliya/1c?tab=yuborilgan", count: count("yuborilgan") },
          { key: "chetda", label: "Chetda", href: "/moliya/1c?tab=chetda", count: count("chetda") },
          { key: "moslash", label: "Moslash va sozlama", href: "/moliya/1c?tab=moslash", icon: Settings2 },
        ]}
      />
      {tab === "moslash"
        ? <Mapping canWrite={canWrite} enabled={on} startDate={cfg?.startDate ? isoDate(cfg.startDate) : ""} />
        : <>
            {tab === "toldirish" && <MissingInn canCustomer={canWrite && canDo(s, "customers", "edit")} canSupplier={canWrite && canDo(s, "stock", "suppliers")} />}
            <Section title={`Yozuvlar — ${count(tab)} ta`}><Docs tab={tab} page={Math.max(1, Math.floor(Number(sp.bet)) || 1)} total={count(tab)} canWrite={canWrite} /></Section>
          </>}
      {cfg?.syncedAt && <p className="mt-3 text-xs text-slate-500">Oxirgi solishtirish: {dateTime(cfg.syncedAt)}</p>}
    </div>
  );
}

async function Docs({ tab, page, total, canWrite }: { tab: DocTab; page: number; total: number; canWrite: boolean }) {
  const rows = await db.oneCDoc.findMany({ where: { status: { in: [...TABS[tab]] } }, orderBy: [{ date: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE, take: PAGE });
  const pages = Math.ceil(total / PAGE);
  return (
    <>
      <Table>
        <thead>
          <tr><Th>Sana</Th><Th>Hisob</Th><Th>Manba</Th><Th>Kimdan / kimga</Th><Th right>Summa</Th><Th>Provodka</Th><Th>Holat</Th>{canWrite && <Th />}</tr>
        </thead>
        <tbody>
          {rows.length === 0 && <Empty text={EMPTY[tab]} icon={Wallet} />}
          {rows.map((d) => {
            const f = d.facts as unknown as OneCFacts, p = onecPayload(d.payload);
            const open = d.status === "READY" || d.status === "BLOCKED" || d.status === "ERROR";
            return (
              <Tr key={d.id}>
                <Td className="whitespace-nowrap">{date(d.date)}</Td>
                <Td className="whitespace-nowrap">{f.accountName}</Td>
                <Td>{f.ruleName}{f.note && <div className="max-w-72 truncate text-[12px] text-slate-400" title={f.note}>{f.note}</div>}</Td>
                <Td>
                  {f.party ? <Link href={`/${f.party.type === "customer" ? "customers" : "suppliers"}/${f.party.id}`} className="hover:underline">{f.party.name}</Link> : f.partyText ?? "—"}
                  {f.party?.inn && <div className="whitespace-nowrap text-[12px] text-slate-400">INN {f.party.inn}</div>}
                </Td>
                <Td right className={d.income ? "whitespace-nowrap text-emerald-700" : "whitespace-nowrap text-red-600"}>{d.income ? "+" : "−"}{money(Number(d.amount))}</Td>
                <Td className="whitespace-nowrap text-[13px] text-slate-600">{p ? <>{d.income ? `Dt ${p.bank.account} Kt ${p.corr.account}` : `Dt ${p.corr.account} Kt ${p.bank.account}`}{p.corr.article && <div className="text-[12px] text-slate-400">{p.corr.article}</div>}</> : "—"}</Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    <Badge color={STATUS_COLOR[d.status]}>{ONEC_STATUS_LABEL[d.status]}</Badge>
                    {d.op !== "CREATE" && <Badge color={d.op === "CANCEL" ? "red" : "violet"} dot={false}>{ONEC_OP_LABEL[d.op]}</Badge>}
                  </div>
                  {d.problems.map((x) => <div key={x} className="mt-1 text-[12px] text-amber-700">{x}</div>)}
                  {d.lastError && <div className="mt-1 text-[12px] text-red-600">{d.lastError}</div>}
                  {d.skipReason && d.status === "SKIPPED" && <div className="mt-1 text-[12px] text-slate-500">{d.skipReason}</div>}
                  {d.manual && d.sentAt && d.status === "SENT" && <div className="mt-1 text-[12px] text-slate-400">qo&apos;lda belgilangan · {dateTime(d.sentAt)}</div>}
                </Td>
                {canWrite && (
                  <Td right>
                    <div className="flex flex-col items-end gap-1">
                      {open && <ConfirmButton action={doneAction.bind(null, d.id, d.stateSig)} label={d.op === "CANCEL" ? "1C da bekor qilindi" : d.op === "UPDATE" ? "1C da tuzatildi" : "1C da bor"} question="1C da shu holatda turibdimi?" className={btn} />}
                      {open && !d.sentHash && <ConfirmButton action={skipAction.bind(null, d.id, d.stateSig)} label="Chetga" question="1C ga yuborilmasinmi?" reason="required" className={btn} />}
                      {d.status === "SKIPPED" && <ConfirmButton action={unskipAction.bind(null, d.id, d.stateSig)} label="Navbatga qaytarish" question="Navbatga qaytsinmi?" className={btn} />}
                      {d.status === "SENT" && d.manual && !d.remoteRef && <ConfirmButton action={undoneAction.bind(null, d.id, d.stateSig)} label="Belgini olish" question="Yana navbatga qaytsinmi?" className={btn} />}
                    </div>
                  </Td>
                )}
              </Tr>
            );
          })}
        </tbody>
      </Table>
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          {page > 1 && <Link className={btn} href={`/moliya/1c?tab=${tab}&bet=${page - 1}`}>Oldingi</Link>}
          <span className="text-slate-500">{page} / {pages}</span>
          {page < pages && <Link className={btn} href={`/moliya/1c?tab=${tab}&bet=${page + 1}`}>Keyingi</Link>}
        </div>
      )}
    </>
  );
}

/** Faqat INN yetishmagani uchun to'xtab turgan kontragentlar — ko'p yozuvlisi tepada. */
async function MissingInn({ canCustomer, canSupplier }: { canCustomer: boolean; canSupplier: boolean }) {
  const rows = await db.oneCDoc.findMany({ where: { status: "BLOCKED" }, select: { facts: true, amount: true, problems: true } });
  const map = new Map<string, { party: NonNullable<OneCFacts["party"]>; n: number; sum: number }>();
  for (const r of rows) {
    const { party } = r.facts as unknown as OneCFacts;
    if (!party || party.inn || !r.problems.some((x) => x.endsWith("INN yo'q"))) continue;
    const k = `${party.type}:${party.id}`, v = map.get(k) ?? { party, n: 0, sum: 0 };
    v.n++; v.sum += Number(r.amount);
    map.set(k, v);
  }
  if (!map.size) return null;
  const list = [...map.values()].sort((a, b) => b.n - a.n || b.sum - a.sum);
  return (
    <Section title={`INN yetishmaydi — ${list.length} ta`} info="INN mijoz yoki yetkazuvchi kartasiga yoziladi va uning hamma yozuvi navbatga o'tadi">
      <Table>
        <thead><tr><Th>Nomi</Th><Th>Turi</Th><Th right>Yozuvlar</Th><Th right>Summa</Th><Th>INN</Th></tr></thead>
        <tbody>
          {list.map(({ party, n, sum }) => (
            <Tr key={`${party.type}:${party.id}`}>
              <Td><Link href={`/${party.type === "customer" ? "customers" : "suppliers"}/${party.id}`} className="hover:underline">{party.name}</Link></Td>
              <Td className="text-slate-500">{party.type === "customer" ? "Mijoz" : "Yetkazuvchi"}</Td>
              <Td right>{n}</Td>
              <Td right className="whitespace-nowrap">{money(sum)}</Td>
              <Td>{(party.type === "customer" ? canCustomer : canSupplier) ? <InnForm type={party.type} id={party.id} /> : "—"}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Section>
  );
}

async function Mapping({ canWrite, enabled, startDate }: { canWrite: boolean; enabled: boolean; startDate: string }) {
  const [accounts, nodes, maps] = await Promise.all([
    db.cashAccount.findMany({ where: { type: "BANK" }, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
    loadCategories(),
    db.oneCMap.findMany(),
  ]);
  const by = new Map(maps.map((m) => [m.key, m]));
  const cell = (key: string, o: { bank?: boolean; party?: boolean; needDefault?: boolean; inherit?: string } = {}) => {
    const m = by.get(key);
    if (!canWrite) return <span className="text-slate-600">{m ? [m.account, m.name, m.needParty && "INN shart"].filter(Boolean).join(" · ") : o.inherit ? "manbadagidek" : "—"}</span>;
    return <MapForm key={`${key}:${m?.updatedAt.getTime() ?? 0}`} mapKey={key} account={m?.account ?? (o.bank ? BANK_ACCOUNT : "")} name={m?.name ?? ""} needParty={m?.needParty ?? !!o.needDefault} bank={o.bank} party={o.party} inherit={o.inherit} />;
  };
  // «Savdo» kirimi mijoz to'lovi qoidasi bilan ketadi — alohida moslanmaydi
  const tree = (type: "INCOME" | "EXPENSE") => toTree(nodes, { type, activeOnly: true }).filter((t) => t.name !== SALES_CATEGORY);
  const block = (title: string, type: "INCOME" | "EXPENSE") => (
    <Section title={title}>
      <Table>
        <thead><tr><Th>Manba / Sub manba</Th><Th>1C hisobi va moddasi</Th></tr></thead>
        <tbody>
          {tree(type).flatMap((t) => [
            <Tr key={t.id}><Td className="font-medium">{t.name}</Td><Td>{cell(catKey(t.id), { party: true })}</Td></Tr>,
            ...t.children.map((c) => <Tr key={c.id}><Td className="pl-10 text-slate-600">{c.name}</Td><Td>{cell(catKey(c.id), { party: true, inherit: by.get(catKey(t.id))?.account ?? "—" })}</Td></Tr>),
          ])}
        </tbody>
      </Table>
    </Section>
  );
  return (
    <div>
      <Card>
        <CardHeader icon={Settings2} title="Sozlama" />
        <ConfigForm enabled={enabled} startDate={startDate} disabled={!canWrite} />
      </Card>
      <Section title="Bank hisoblari" info="Hisob raqami 1C dagi bilan bir xil bo'lsin — hujjat qaysi bank hisobiga tushishi shundan aniqlanadi">
        <Table>
          <thead><tr><Th>ERP dagi hisob</Th><Th>1C hisobi va hisob raqami</Th></tr></thead>
          <tbody>
            {accounts.length === 0 && <Empty text="Bank hisobi yo'q" icon={Wallet} />}
            {accounts.map((a) => <Tr key={a.id}><Td className="font-medium">{a.name}{!a.isActive && <> <Badge color="slate">nofaol</Badge></>}</Td><Td>{cell(accKey(a.id), { bank: true })}</Td></Tr>)}
          </tbody>
        </Table>
      </Section>
      <Section title="Mijoz to'lovi va o'tkazma" info="«Mijoz to'lovi» — to'lovlar va «Savdo» kirimi. «O'tkazma» — o'z hisoblarimiz orasida, 1C da odatda «yo'ldagi pul» hisobi orqali">
        <Table>
          <thead><tr><Th>Turi</Th><Th>1C hisobi va moddasi</Th></tr></thead>
          <tbody>
            <Tr><Td className="font-medium">Mijoz to&apos;lovi</Td><Td>{cell(PAY_KEY, { party: true, needDefault: true })}</Td></Tr>
            <Tr><Td className="font-medium">Hisoblararo o&apos;tkazma</Td><Td>{cell(TRANSFER_KEY)}</Td></Tr>
          </tbody>
        </Table>
      </Section>
      {block("Chiqim manbalari", "EXPENSE")}
      {block("Kirim manbalari", "INCOME")}
    </div>
  );
}
