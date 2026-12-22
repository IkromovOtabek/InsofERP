import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma";
import type { OneCSource } from "@/generated/prisma";
import { isoDate } from "@/lib/format";
import { isSalesIncome, isTransfer } from "@/lib/cash-tx";
import { makeResolver } from "@/lib/fin-report/categories";
import { factHash, nextState, resolvePayload, stateSig, type MapRow } from "./build";
import { PAY_KEY, TRANSFER_KEY, catKey, type OneCFacts } from "./labels";

/**
 * Bank operatsiyalari → 1C navbati (`OneCDoc`).
 *
 * To'lov va kassa yozuvi o'ttizdan ortiq joyda yaratiladi, tahrirlanadi va o'chiriladi (forma, Excel import, ish haqi,
 * snabjeniye, storno…). Har biriga ilgak qo'yilmagan: navbat manba bilan davriy SOLISHTIRILADI — biror yo'l
 * unutilib qolmaydi. Yuborilgandan keyin o'zgargani — UPDATE, yo'qolgani — CANCEL bo'lib yana navbatga tushadi.
 *
 * Faqat bank hisoblari (`CashAccount.type = BANK`); naqd va boshlang'ich qoldiq (OPENING) 1C ga bormaydi.
 */

type Src = { source: OneCSource; sourceId: string; at: Date; facts: OneCFacts };
export type SyncResult = { created: number; updated: number; removed: number } | null;

const fix2 = (v: unknown) => new Prisma.Decimal(v as Prisma.Decimal).toFixed(2);
const clean = (s: string | null | undefined) => s?.replace(/\s+/g, " ").trim() || null;

const partySelect = { select: { id: true, name: true, inn: true } } as const;
const paymentInclude = { cashAccount: { select: { name: true } }, customer: partySelect } as const;
const txInclude = {
  cashAccount: { select: { name: true } }, customer: partySelect, supplier: partySelect,
  employee: { select: { fullName: true } }, brigade: { select: { name: true } }, team: { select: { name: true } },
} as const;

type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;
type TxRow = Prisma.CashTransactionGetPayload<{ include: typeof txInclude }>;

/** Schyotga bog'lashda bo'lingan to'lov — bankda bitta tushum: qismlari asl qatorga qo'shib beriladi. */
export function groupPayments(rows: PaymentRow[]): Src[] {
  const byId = new Map(rows.map((p) => [p.id, p]));
  const groups = new Map<string, PaymentRow[]>();
  for (const p of rows) {
    const root = p.splitFromId ? byId.get(p.splitFromId) : undefined;
    // Asl qator o'chgan yoki qismi boshqa mijoz / hisob / kunga tahrirlangan bo'lsa — mustaqil to'lov
    const same = root && root.customerId === p.customerId && root.cashAccountId === p.cashAccountId && isoDate(root.date) === isoDate(p.date);
    const key = same ? root.id : p.id;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups].map(([id, parts]) => {
    const p = byId.get(id)!;
    const amount = parts.reduce((s, x) => s.plus(x.amount), new Prisma.Decimal(0));
    return {
      source: "PAYMENT" as const, sourceId: id, at: p.date,
      facts: {
        date: isoDate(p.date), amount: fix2(amount), income: true, accountId: p.cashAccountId, accountName: p.cashAccount.name,
        ruleKey: PAY_KEY, parentKey: null, ruleName: "Mijoz to'lovi", party: { type: "customer" as const, ...p.customer }, partyText: null, note: clean(p.note),
      },
    };
  });
}

function txSrc(t: TxRow, resolve: ReturnType<typeof makeResolver>): Src {
  let ruleKey: string | null, parentKey: string | null = null, ruleName: string;
  if (isTransfer(t.type)) { ruleKey = TRANSFER_KEY; ruleName = "Hisoblararo o'tkazma"; }
  else if (isSalesIncome(t)) { ruleKey = PAY_KEY; ruleName = "Mijoz to'lovi"; } // «Savdo» kirimi — to'lov bo'lib yozilmagan mijoz puli
  else {
    const r = resolve(t.category, t.subCategory);
    ruleKey = r ? catKey(r.sub?.id ?? r.top.id) : null;
    parentKey = r?.sub ? catKey(r.top.id) : null;
    ruleName = r ? (r.sub ? `${r.top.name} / ${r.sub.name}` : r.top.name) : t.category;
  }
  const party = t.customer ? { type: "customer" as const, ...t.customer } : t.supplier ? { type: "supplier" as const, ...t.supplier } : null;
  return {
    source: "CASH_TX", sourceId: t.id, at: t.date,
    facts: {
      date: isoDate(t.date), amount: fix2(t.amount), income: t.type === "INCOME" || t.type === "TRANSFER_IN", accountId: t.cashAccountId, accountName: t.cashAccount.name,
      ruleKey, parentKey, ruleName, party,
      partyText: party ? null : clean(t.employee?.fullName ?? t.brigade?.name ?? t.team?.name ?? t.counterparty), note: clean(t.note),
    },
  };
}

/** Navbatni manba bilan solishtirish. O'chirilgan bo'lsa yoki boshqa jarayon solishtirayotgan bo'lsa — null. */
export async function syncOneC(): Promise<SyncResult> {
  return db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('onec:sync')) AS ok`;
    if (!lock?.ok) return null;
    const cfg = await tx.oneCConfig.findUnique({ where: { id: "main" } });
    if (!cfg?.enabled || !cfg.startDate) return null;

    const bank = { cashAccount: { type: "BANK" as const } };
    const since = { date: { gte: cfg.startDate } };
    const live = { cancelledAt: null, type: { not: "OPENING" as const } };
    const docs = await tx.oneCDoc.findMany({ select: { id: true, source: true, sourceId: true, status: true, op: true, factHash: true, sentHash: true, stateSig: true } });
    const payments = await tx.payment.findMany({ where: { ...bank, ...since }, include: paymentInclude });
    const txs = await tx.cashTransaction.findMany({ where: { ...bank, ...since, ...live }, include: txInclude });
    // 1C ga ketgan yozuvning sanasi boshlanish sanasidan oldinga surilgan bo'lishi mumkin — u «o'chgan» emas
    const seen = new Set([...payments, ...txs].map((x) => x.id));
    const lost = (s: OneCSource) => docs.filter((d) => d.sentHash && d.source === s && !seen.has(d.sourceId)).map((d) => d.sourceId);
    const lostPay = lost("PAYMENT"), lostTx = lost("CASH_TX");
    if (lostPay.length) payments.push(...await tx.payment.findMany({ where: { ...bank, OR: [{ id: { in: lostPay } }, { splitFromId: { in: lostPay } }], date: { lt: cfg.startDate } }, include: paymentInclude }));
    if (lostTx.length) txs.push(...await tx.cashTransaction.findMany({ where: { ...bank, ...live, id: { in: lostTx } }, include: txInclude }));

    const resolve = makeResolver(await tx.cashCategory.findMany());
    const maps = new Map<string, MapRow>((await tx.oneCMap.findMany()).map((m) => [m.key, m]));
    const cur = new Map(docs.map((d) => [`${d.source}:${d.sourceId}`, d]));
    const res = { created: 0, updated: 0, removed: 0 };
    const fresh: Prisma.OneCDocCreateManyInput[] = [];

    for (const s of [...groupPayments(payments), ...txs.map((t) => txSrc(t, resolve))]) {
      const key = `${s.source}:${s.sourceId}`;
      const old = cur.get(key) ?? null;
      cur.delete(key);
      const hash = factHash(s.facts);
      const { payload, problems } = resolvePayload(s.facts, maps, key);
      const next = nextState(old, { hash, blocked: problems.length > 0 })!;
      // 1C dagi hujjat yuborilgan paytdagi holatda qoladi — keyingi nom / moslash o'zgarishi uni yangilamaydi
      if (next.status === "SENT" && old?.status === "SENT") continue;
      const open = next.status !== "SENT" && next.status !== "SKIPPED";
      const sig = stateSig([next, s.facts, payload, problems]);
      if (old?.stateSig === sig) continue;
      const data = {
        ...next, income: s.facts.income, date: s.at, amount: s.facts.amount, facts: s.facts, payload: payload ?? {},
        problems: open ? problems : [], factHash: hash, stateSig: sig, ...(next.status === "ERROR" ? {} : { lastError: null }),
        ...(old && !next.sentHash && old.sentHash ? { remoteRef: null, manual: false, sentAt: null } : {}),
      };
      if (old) { await tx.oneCDoc.update({ where: { id: old.id }, data }); res.updated++; }
      else fresh.push({ source: s.source, sourceId: s.sourceId, ...data });
    }
    if (fresh.length) res.created = (await tx.oneCDoc.createMany({ data: fresh })).count;

    for (const old of cur.values()) {
      const next = nextState(old, null);
      if (!next) { await tx.oneCDoc.delete({ where: { id: old.id } }); res.removed++; continue; }
      if (next.status === old.status && next.op === old.op) continue;
      await tx.oneCDoc.update({ where: { id: old.id }, data: { ...next, problems: [], lastError: null, stateSig: stateSig([next, old.factHash]) } });
      res.updated++;
    }
    await tx.oneCConfig.update({ where: { id: "main" }, data: { syncedAt: new Date() } });
    return res;
  }, { timeout: 60_000, maxWait: 10_000 });
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Har 5 daqiqada (`instrumentation.ts`, `ONEC_WATCH=off` — o'chirish). 1C yoqilmagan korxonada bitta yengil so'rov. */
export function startOneCWatch(intervalMs = 5 * 60_000) {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    syncOneC().catch((e) => console.error("[onec]", e)).finally(() => { running = false; });
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
}
