import { db } from "@/lib/db";
import { isoDate } from "@/lib/format";
import { accountBalances } from "@/lib/payments";
import { customerBalances } from "@/lib/receivables";
import type { PayMethod } from "@/generated/prisma";
import { cashCalendar, isOutKind, startOfDay, type CalItem, type CalKind, type CalRef } from "./calendar";
import { customerKinds } from "./debts";
import { r2 } from "./rows";

/**
 * To'lov grafigi — To'lov kalendarining «Excel ko'rinish»i («Realizatsiya 2026» → «Grafik» varag'idek): kunlar ustunda,
 * kimga / kimdan qatorda, perechisleniye va naqd alohida bo'lim, har kun oxiridagi bank va naqd qoldiq, pul yetmasligi, fakt.
 *
 * Manba kalendar bilan bir xil (`cashCalendar` ro'yxati), farqi:
 *   · prognoz (o'rtacha tushum, kundalik xarajat, yangi xom-ashyo, divident) kirmaydi — faqat aniq qarz va rejalar;
 *   · sanasi kelishilmagan qarz bugunga yig'ilmaydi, «Muddati yo'q» ustunida turadi: mijozning va'dasiz qarzi,
 *     ta'minotchining muddati o'tgan yoki boshlang'ich qarzi. Katakka sana qo'yilsa (`PlannedFlow`) — o'sha kunga o'tadi;
 *   · ta'minotchi bilan kelishilgan to'lov (`DEBT_OUT`) uning hujjat bo'yicha qarzidan ayiriladi — ikki marta sanalmaydi;
 *   · naqd yetmagan kuni yetmagan qismi bankdan naqdga olinadi deb hisoblanadi, shuning uchun yetishmovchilik bankda ko'rinadi.
 */
export const GRID_PAST_DAYS = 1;
const DAY = 86_400_000;

export type GridItem = { kind: CalKind; what: string; amount: number; /** Asl muddati, YYYY-MM-DD */ due: string; overdue: boolean; href?: string; ref?: CalRef; /** Reja izohi (tahrir uchun) */ note?: string | null };
export type GridParty = { who: "customer" | "supplier"; id: string };
export type GridRow = {
  key: string; name: string; section: PayMethod; flow: "in" | "out"; party?: GridParty;
  /** Doimiy to'lov qatori: shu nomdagi yozuvlar (bo'limini almashtirish uchun) */
  recurringIds?: string[];
  undated: number; undatedDocs: GridItem[];
  /** Ustun indeksi → shu kungi yozuvlar; `later` — ko'rsatilgan oraliqdan keyingisi */
  cells: Record<number, GridItem[]>; sums: Record<number, number>; later: number; laterItems: GridItem[]; total: number;
};
export type GridCol = { iso: string; dow: number; past: boolean; today: boolean };
export type GridDay = {
  /** Bankdan naqdga: o'tgan kun va bugun yozilgani (fakt), bugundan boshlab — naqdga yetishi uchun kerak bo'lgani */
  toCash: number; bank: number; cash: number;
  /** Shu kuni qo'shilgan yetishmovchilik va shu kungacha yig'ilgani */
  short: number; shortSum: number;
  fact: { inBank: number; outBank: number; inCash: number; outCash: number } | null;
};
export type PaymentGrid = {
  cols: GridCol[]; todayCol: number; rows: GridRow[]; days: GridDay[]; hasLater: boolean; minBalance: number;
  /** Bugun: kun boshidagi qoldiq, tushdi, chiqdi, o'tkazma, hozirgi qoldiq */
  now: Record<PayMethod, { open: number; in: number; out: number; transfer: number; close: number }>;
};

const sum = (l: { amount: number }[]) => r2(l.reduce((s, x) => s + x.amount, 0));

/** Oraliq: bugundan kamida ikki hafta oldinga — o'sha kun turgan oyning oxirigacha (30.12 → 31.01). */
export function gridDays(today: Date): number {
  const p = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14);
  const end = new Date(p.getFullYear(), p.getMonth() + 1, 0);
  return Math.round((end.getTime() - today.getTime()) / DAY) + 1;
}

/** Ta'minotchiga kelishilgan to'lovlar hujjat bo'yicha qarzini yopadi: avval muddatsiz / muddati o'tgani, keyin eng yaqini. */
export function coverByPromises<T extends { amount: number; day: number }>(docs: T[], promised: number): T[] {
  let left = promised;
  return [...docs].sort((a, b) => a.day - b.day).map((d) => {
    const take = Math.min(left, d.amount);
    left = r2(left - take);
    return { ...d, amount: r2(d.amount - take) };
  }).filter((d) => d.amount > 0.004);
}

/**
 * Kunma-kun qoldiq: naqd minusga tushmaydi — yetmagan qismi bankdan olinadi; bank minusi — yetmayotgan pul.
 * Kirish — bugundan boshlab har kunning rejasi.
 */
export function rollBalances(start: { bank: number; cash: number }, plan: { inBank: number; outBank: number; inCash: number; outCash: number }[]) {
  let { bank, cash } = start, prevShort = Math.max(0, -bank);
  return plan.map((p) => {
    bank = r2(bank + p.inBank - p.outBank);
    cash = r2(cash + p.inCash - p.outCash);
    const toCash = cash < 0 ? r2(-cash) : 0;
    bank = r2(bank - toCash); cash = r2(cash + toCash);
    const shortSum = r2(Math.max(0, -bank)), short = r2(Math.max(0, shortSum - prevShort));
    prevShort = shortSum;
    return { toCash, bank, cash, short, shortSum };
  });
}

export async function paymentGrid(now: Date = new Date()): Promise<PaymentGrid> {
  const today = startOfDay(now), nDays = gridDays(today), first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - GRID_PAST_DAYS);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const [cal, balances] = await Promise.all([cashCalendar(now, { days: nDays, beyond: true }), customerBalances()]);

  const customerIds = [...new Set([...[...balances.values()].filter((b) => b.debt >= 1).map((b) => b.customerId), ...cal.items.filter((i) => !isOutKind(i.kind) && i.partyId).map((i) => i.partyId!)])];
  const supplierIds = [...new Set(cal.items.filter((i) => isOutKind(i.kind) && i.partyId).map((i) => i.partyId!))];
  const plannedIds = cal.items.filter((i) => i.ref?.refType === "PlannedFlow").map((i) => i.ref!.refId);
  const recIds = [...new Set(cal.items.filter((i) => i.ref?.refType === "RecurringPayment").map((i) => i.ref!.refId.split(":")[0]!))];
  const [customers, kinds, suppliers, lastSup, planned, recurring, lastRec, accounts, facts, factPay, openBal, nowBal, pastBal] = await Promise.all([
    db.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, name: true } }),
    customerKinds(customerIds),
    db.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true, payKind: true } }),
    db.cashTransaction.findMany({ where: { supplierId: { in: supplierIds }, type: "EXPENSE", cancelledAt: null }, orderBy: { date: "desc" }, distinct: ["supplierId"], select: { supplierId: true, cashAccount: { select: { type: true } } } }),
    db.plannedFlow.findMany({ where: { id: { in: plannedIds } }, select: { id: true, payKind: true, note: true } }),
    db.recurringPayment.findMany({ where: { id: { in: recIds } }, select: { id: true, payKind: true } }),
    db.cashTransaction.findMany({ where: { refType: "RecurringPayment", cancelledAt: null }, orderBy: { date: "desc" }, select: { refId: true, cashAccount: { select: { type: true } } } }),
    db.cashAccount.findMany({ select: { id: true, type: true } }),
    db.cashTransaction.findMany({ where: { cancelledAt: null, date: { gte: first, lt: tomorrow }, type: { not: "OPENING" } }, select: { type: true, amount: true, date: true, cashAccountId: true } }),
    db.payment.findMany({ where: { date: { gte: first, lt: tomorrow } }, select: { amount: true, date: true, cashAccountId: true } }),
    accountBalances(db, undefined, new Date(today.getTime() - 1)),
    accountBalances(db),
    Promise.all(Array.from({ length: GRID_PAST_DAYS }, (_, i) => accountBalances(db, undefined, new Date(today.getFullYear(), today.getMonth(), today.getDate() - GRID_PAST_DAYS + i + 1, 0, 0, 0, -1)))),
  ]);

  const accType = new Map(accounts.map((a) => [a.id, a.type as PayMethod]));
  const byType = (m: Map<string, number>, t: PayMethod) => r2([...m].reduce((s, [id, v]) => s + (accType.get(id) === t ? v : 0), 0));
  const custName = new Map(customers.map((c) => [c.id, c.name])), supName = new Map(suppliers.map((s) => [s.id, s.name]));
  const supLast = new Map(lastSup.map((t) => [t.supplierId!, t.cashAccount.type as PayMethod]));
  const supKind = new Map(suppliers.map((s) => [s.id, s.payKind ?? supLast.get(s.id) ?? "BANK"]));
  const planKind = new Map(planned.map((p) => [p.id, p.payKind]));
  const planNote = new Map(planned.map((p) => [p.id, p.note]));
  const recLast = new Map<string, PayMethod>();
  for (const t of lastRec) { const id = t.refId?.split(":")[0]; if (id && !recLast.has(id)) recLast.set(id, t.cashAccount.type as PayMethod); }
  const recKind = new Map(recurring.map((r) => [r.id, r.payKind ?? recLast.get(r.id) ?? "BANK"]));

  // ── Ustunlar: o'tgan kun(lar), bugun va oldinga ──
  const T = GRID_PAST_DAYS;
  const cols: GridCol[] = Array.from({ length: T + nDays }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - T + i);
    return { iso: isoDate(d), dow: d.getDay(), past: i < T, today: i === T };
  });

  // ── Qatorlar ──
  const rows = new Map<string, GridRow>();
  const row = (section: PayMethod, flow: "in" | "out", id: string, name: string, party?: GridParty) => {
    const key = `${flow}:${section}:${id}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { key, name, section, flow, party, undated: 0, undatedDocs: [], cells: {}, sums: {}, later: 0, laterItems: [], total: 0 }));
    return r;
  };
  const toItem = (i: CalItem): GridItem => ({ kind: i.kind, what: i.what, amount: i.amount, due: isoDate(i.due), overdue: i.overdue, href: i.href, ref: i.ref, note: i.ref?.refType === "PlannedFlow" ? planNote.get(i.ref.refId) : undefined });
  const place = (r: GridRow, i: CalItem) => {
    if (i.day >= nDays) { r.laterItems.push(toItem(i)); return; }
    (r.cells[T + i.day] ??= []).push(toItem(i));
  };

  const supDocs = new Map<string, CalItem[]>(), promised = new Map<string, number>();
  for (const i of cal.items) {
    const own = i.ref?.refType === "PlannedFlow" ? planKind.get(i.ref.refId) : null;
    if (i.kind === "SUPPLIER" && i.partyId) { supDocs.set(i.partyId, [...(supDocs.get(i.partyId) ?? []), i]); continue; }
    if (i.kind === "RECURRING") {
      const id = i.ref!.refId.split(":")[0]!;
      // Bir nomdagi doimiy to'lovlar (oyda 2–3 marta to'lanadigan svet) — bitta qator
      const r = row(recKind.get(id) ?? "BANK", "out", `n:${i.who.trim().toLowerCase()}`, i.who);
      r.recurringIds = [...new Set([...(r.recurringIds ?? []), id])];
      place(r, i);
      continue;
    }
    if (isOutKind(i.kind)) {
      if (i.kind === "DEBT_OUT") promised.set(i.partyId!, r2((promised.get(i.partyId!) ?? 0) + i.amount));
      const r = i.partyId
        ? row(own ?? supKind.get(i.partyId) ?? "BANK", "out", i.partyId, supName.get(i.partyId) ?? i.who, { who: "supplier", id: i.partyId })
        : row(own ?? "BANK", "out", `n:${i.who.trim().toLowerCase()}`, i.who);
      place(r, i);
      continue;
    }
    if (i.kind === "DEBT_IN") promised.set(i.partyId!, r2((promised.get(i.partyId!) ?? 0) + i.amount));
    const r = i.partyId
      ? row(own ?? kinds.get(i.partyId) ?? "BANK", "in", i.partyId, custName.get(i.partyId) ?? i.who, { who: "customer", id: i.partyId })
      : row(own ?? "BANK", "in", `n:${i.who.trim().toLowerCase()}`, i.who);
    place(r, i);
  }
  for (const [id, docs] of supDocs) {
    const list = coverByPromises(docs, promised.get(id) ?? 0);
    if (!list.length) continue;
    const r = row(supKind.get(id) ?? "BANK", "out", id, supName.get(id) ?? docs[0]!.who, { who: "supplier", id });
    for (const i of list) if (i.overdue || i.opening) r.undatedDocs.push(toItem(i)); else place(r, i);
    r.undated = sum(r.undatedDocs);
  }
  for (const b of balances.values()) {
    const left = r2(b.debt - (promised.get(b.customerId) ?? 0));
    if (b.debt < 1 || left < 1 || !custName.has(b.customerId)) continue;
    row(kinds.get(b.customerId) ?? "BANK", "in", b.customerId, custName.get(b.customerId)!, { who: "customer", id: b.customerId }).undated = left;
  }
  for (const r of rows.values()) {
    for (const [k, l] of Object.entries(r.cells)) r.sums[Number(k)] = sum(l);
    r.later = sum(r.laterItems);
    r.total = r2(r.undated + r.later + Object.values(r.sums).reduce((s, v) => s + v, 0));
  }
  const list = [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  // ── Fakt: Kirim-Chiqim va mijoz to'lovlari; o'tkazma (perekit) alohida ──
  const colOf = new Map(cols.map((c, i) => [c.iso, i]));
  const fact = Array.from({ length: T + 1 }, () => ({ inBank: 0, outBank: 0, inCash: 0, outCash: 0, toCash: 0, toBank: 0 }));
  for (const t of [...facts, ...factPay.map((p) => ({ ...p, type: "INCOME" as const }))]) {
    const f = fact[colOf.get(isoDate(t.date)) ?? -1], cash = accType.get(t.cashAccountId) === "CASH", a = Number(t.amount);
    if (!f) continue;
    if (t.type === "INCOME") f[cash ? "inCash" : "inBank"] += a;
    else if (t.type === "EXPENSE") f[cash ? "outCash" : "outBank"] += a;
    else if (cash) f.toCash += t.type === "TRANSFER_IN" ? a : -a;
    else f.toBank += t.type === "TRANSFER_IN" ? a : -a;
  }

  // ── Kunlar: o'tgani — jurnal bo'yicha, bugundan — hozirgi qoldiq + reja ──
  const planOf = (c: number) => {
    const s = (section: PayMethod, flow: "in" | "out") => list.reduce((x, r) => x + (r.section === section && r.flow === flow ? r.sums[c] ?? 0 : 0), 0);
    return { inBank: s("BANK", "in"), outBank: s("BANK", "out"), inCash: s("CASH", "in"), outCash: s("CASH", "out") };
  };
  const pick = (f: (typeof fact)[number]) => ({ inBank: r2(f.inBank), outBank: r2(f.outBank), inCash: r2(f.inCash), outCash: r2(f.outCash) });
  const past: GridDay[] = pastBal.map((m, i) => ({ toCash: r2(fact[i]!.toCash), bank: byType(m, "BANK"), cash: byType(m, "CASH"), short: 0, shortSum: 0, fact: pick(fact[i]!) }));
  const future: GridDay[] = rollBalances({ bank: byType(nowBal, "BANK"), cash: byType(nowBal, "CASH") }, Array.from({ length: nDays }, (_, i) => planOf(T + i)))
    .map((d, i) => ({ ...d, fact: i === 0 ? pick(fact[T]!) : null }));
  const f = fact[T]!;

  return {
    cols, todayCol: T, rows: list, days: [...past, ...future], hasLater: list.some((r) => r.later > 0), minBalance: cal.minBalance,
    now: {
      BANK: { open: byType(openBal, "BANK"), in: r2(f.inBank), out: r2(f.outBank), transfer: r2(f.toBank), close: byType(nowBal, "BANK") },
      CASH: { open: byType(openBal, "CASH"), in: r2(f.inCash), out: r2(f.outCash), transfer: r2(f.toCash), close: byType(nowBal, "CASH") },
    },
  };
}
