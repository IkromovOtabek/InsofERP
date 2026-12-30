import { db } from "@/lib/db";
import { autoLink, loadPartyIndex } from "@/lib/counterparty-link";

/**
 * Qarzni to'lash va'dalari (`PlannedFlow` + customerId / supplierId) — akt sverka yonida kiritiladi.
 * Mijoz: qolgan qarzini shu sanada to'laydi; ta'minotchi: biz shu sanada to'laymiz.
 * Kechikish: ochiq va'da sanasi o'tgan, yoki «Bajarildi» va'da sanasidan keyingi kunda bosilgan.
 */

const DAY = 86_400_000;
const dayStart = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

export type PromiseStatus = "PLANNED" | "DONE" | "CANCELLED";

/** Va'da sanasiga nisbatan necha kun kechikdi: ochiq — bugungacha, bajarilgan — yopilgan kungacha; musbat = kechikkan. */
export function promiseLateDays(p: { date: Date; status: PromiseStatus; closedAt: Date | null }, today = dayStart(new Date())): number {
  const due = dayStart(p.date).getTime();
  if (p.status === "PLANNED") return Math.round((today.getTime() - due) / DAY);
  if (p.status === "DONE" && p.closedAt) return Math.round((dayStart(p.closedAt).getTime() - due) / DAY);
  return 0;
}

export type PromiseSummary = { total: number; open: number; done: number; onTime: number; late: number; cancelled: number; maxLate: number };

/** Va'dalar statistikasi: jami, ochiq, bajarilgan (o'z vaqtida / kechikib), bekor, eng ko'p kechikish (kun). */
export function promiseSummary(rows: { date: Date; status: PromiseStatus; closedAt: Date | null }[]): PromiseSummary {
  const today = dayStart(new Date());
  const s: PromiseSummary = { total: rows.length, open: 0, done: 0, onTime: 0, late: 0, cancelled: 0, maxLate: 0 };
  for (const r of rows) {
    const late = promiseLateDays(r, today);
    if (r.status === "PLANNED") s.open++;
    if (r.status === "CANCELLED") s.cancelled++;
    if (r.status === "DONE") { s.done++; if (late <= 0) s.onTime++; }
    if (r.status !== "CANCELLED" && late > 0) { s.late++; s.maxLate = Math.max(s.maxLate, late); }
  }
  return s;
}

/* ── To'lov rejani yopadi ─────────────────────────────────────────────────────────────────────────────────────────
 * Pul «To'landi» tugmasisiz kelsa ham (Kirim-Chiqim, Kassa / bank, Pul qabul, Excel, mobil) mijoz / ta'minotchining ochiq
 * rejasidan ayiriladi: 05.01 ga va'da qilgan mijoz 03.01 da to'lasa, 05.01 dagi reja shuncha kamayadi yoki yo'qoladi.
 * Holat bazada o'zgarmaydi — har safar to'lovlardan hisoblanadi, shuning uchun to'lov bekor qilinsa reja o'zi qaytadi. */

export type PlanLike = { id: string; date: Date; amount: number; status: PromiseStatus; createdAt: Date; closedAt: Date | null };
/** `at` — tizimga yozilgan payt, `planId` — «To'landi» bilan aynan shu rejaga yozilgan to'lov. */
export type PlanPay = { date: Date; at: Date; amount: number; planId?: string | null };
/** `paid` — rejadan to'langani; `closedAt` — to'liq yopilgan to'lov sanasi (bo'sh — hali qoldig'i bor). */
export type PlanCover = { paid: number; closedAt: Date | null };

const r2 = (n: number) => Math.round(n * 100) / 100;
/** «Bajarildi» bosilib, pul kassaga keyinroq yozilsa ham shu rejaniki deb olinadi (boshqa rejani kamaytirmaydi). */
const DONE_GRACE = 3 * DAY;

/**
 * Bitta mijoz / ta'minotchi: to'lovlar rejalarga — muddati eng yaqiniga birinchi. Faqat reja kiritilgandan keyin yozilgan va
 * sanasi reja kiritilgan kundan oldin bo'lmagan to'lov: eski to'lovlar (keyin import qilingani ham) yangi va'dani yopmaydi.
 */
export function coverPlans(plans: PlanLike[], pays: PlanPay[]): Map<string, PlanCover> {
  const st = new Map(plans.filter((p) => p.status !== "CANCELLED").map((p) => [p.id, { p, left: p.amount, own: false, last: null as Date | null }]));
  const take = (x: { left: number; last: Date | null }, amount: number, date: Date) => {
    const t = Math.min(x.left, amount);
    if (t > 0) { x.left = r2(x.left - t); x.last = date; }
    return r2(amount - t);
  };
  const rest = pays.map((q) => {
    const x = q.planId ? st.get(q.planId) : undefined;
    if (!x) return { ...q };
    x.own = true;
    return { ...q, amount: take(x, q.amount, q.date) };
  }).filter((q) => q.amount > 0.004).sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const q of rest) {
    const fit = [...st.values()].filter(({ p, left, own }) => left > 0.004 && p.createdAt <= q.at && q.date >= dayStart(p.createdAt)
      && (p.status === "PLANNED" || (!!p.closedAt && q.at.getTime() <= p.closedAt.getTime() + (own ? 0 : DONE_GRACE))))
      .sort((a, b) => Number(b.p.status === "DONE") - Number(a.p.status === "DONE") || a.p.date.getTime() - b.p.date.getTime() || a.p.createdAt.getTime() - b.p.createdAt.getTime());
    for (const x of fit) { if (q.amount <= 0.004) break; q.amount = take(x, q.amount, q.date); }
  }
  return new Map([...st].map(([id, x]) => [id, { paid: r2(x.p.amount - x.left), closedAt: x.left <= 0.004 ? x.last : null }]));
}

/** Shu mijoz / ta'minotchilarning rejalari va ularga kelgan to'lovlar. Zayavka bosh to'lovi so'rovi (o'z qatori bor) va Realizatsiya jurnali to'lovlari kirmaydi. */
export async function planCovers(customerIds: string[], supplierIds: string[]): Promise<Map<string, PlanCover>> {
  const out = new Map<string, PlanCover>();
  if (!customerIds.length && !supplierIds.length) return out;
  const plans = await db.plannedFlow.findMany({
    where: { status: { not: "CANCELLED" }, OR: [{ customerId: { in: customerIds } }, { supplierId: { in: supplierIds } }] },
    select: { id: true, date: true, amount: true, status: true, createdAt: true, closedAt: true, customerId: true, supplierId: true },
  });
  if (!plans.length) return out;
  const since = new Date(Math.min(...plans.map((p) => p.createdAt.getTime())));
  const [cash, pays] = await Promise.all([
    db.cashTransaction.findMany({
      where: { cancelledAt: null, createdAt: { gte: since }, OR: [{ type: "INCOME", customerId: { in: customerIds } }, { type: "EXPENSE", supplierId: { in: supplierIds } }] },
      select: { date: true, createdAt: true, amount: true, customerId: true, supplierId: true, refType: true, refId: true },
    }),
    db.payment.findMany({
      where: { customerId: { in: customerIds }, createdAt: { gte: since }, register: { is: null }, OR: [{ orderId: null }, { order: { payRequest: { is: null } } }] },
      select: { id: true, date: true, createdAt: true, amount: true, customerId: true, splitFromId: true },
    }),
  ]);
  const byParty = new Map<string, PlanPay[]>();
  const add = (k: string, q: PlanPay) => byParty.set(k, [...(byParty.get(k) ?? []), q]);
  for (const t of cash) {
    if (t.refType === "SupplyRequest") continue; // ta'minot zayavkasi — kalendarda alohida qator
    add(t.customerId ? `c:${t.customerId}` : `s:${t.supplierId}`, { date: t.date, at: t.createdAt, amount: Number(t.amount), planId: t.refType === "PlannedFlow" ? t.refId : null });
  }
  // Schyotga bog'lashda bo'lingan qator — asl to'lov yozilgan payti bilan (yangi to'lov emas)
  const root = new Map(pays.map((x) => [x.id, x.createdAt]));
  for (const x of pays) {
    const at = x.splitFromId ? root.get(x.splitFromId) : x.createdAt;
    if (at) add(`c:${x.customerId}`, { date: x.date, at, amount: Number(x.amount) });
  }
  const groups = new Map<string, PlanLike[]>();
  for (const p of plans) { const k = p.customerId ? `c:${p.customerId}` : `s:${p.supplierId}`; groups.set(k, [...(groups.get(k) ?? []), { ...p, amount: Number(p.amount) }]); }
  for (const [k, l] of groups) for (const [id, c] of coverPlans(l, byParty.get(k) ?? [])) out.set(id, c);
  return out;
}

/** Ochiq rejalar ro'yxati: `amount` — qolgani, `full` — asl summasi, `paid` — to'langani. To'liq to'langani ro'yxatdan tushadi. */
export async function withPlanLeft<T extends { id: string; amount: unknown; customerId: string | null; supplierId: string | null }>(rows: T[]): Promise<(Omit<T, "amount"> & { amount: number; full: number; paid: number })[]> {
  const ids = (k: "customerId" | "supplierId") => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
  const cover = await planCovers(ids("customerId"), ids("supplierId"));
  return rows.map((r) => { const full = Number(r.amount), paid = cover.get(r.id)?.paid ?? 0; return { ...r, amount: r2(full - paid), full, paid }; }).filter((r) => r.amount > 0.004);
}

/** Qo'lda yozilgan reja nomi mijoz / ta'minotchinikiga aniq mos kelsa — bog'lanadi (kassadagi qoida): keyin kelgan to'lov uni o'zi yopadi. */
export async function planParty(type: "INCOME" | "EXPENSE", counterparty: string, category: string | null | undefined): Promise<{ customerId: string | null; supplierId: string | null }> {
  const none = { customerId: null, supplierId: null };
  const cat = category ? await db.cashCategory.findFirst({ where: { name: category }, select: { pnlLine: true, needs: true } }) : null;
  if (cat && (cat.pnlLine === "DIVIDEND" || cat.needs)) return none;
  const a = autoLink(await loadPartyIndex(), { type, counterparty, category: category ?? "", refund: false });
  // Reja faqat mijozdan tushum yoki ta'minotchiga to'lov bo'ladi
  return type === "INCOME" ? { ...none, customerId: a?.customerId ?? null } : { ...none, supplierId: a?.supplierId ?? null };
}

export type DuePromise = { id: string; who: "customer" | "supplier"; partyId: string; name: string; date: Date; amount: number; note: string | null; late: number };

/** Sanasi kelgan (bugun yoki o'tib ketgan) ochiq va'dalar — eng eskisi birinchi. */
export async function duePromises(who?: "customer" | "supplier"): Promise<DuePromise[]> {
  const today = dayStart(new Date());
  const tomorrow = new Date(today.getTime() + DAY);
  const rows = await db.plannedFlow.findMany({
    where: {
      status: "PLANNED", date: { lt: tomorrow },
      ...(who === "customer" ? { customerId: { not: null } } : who === "supplier" ? { supplierId: { not: null } } : { OR: [{ customerId: { not: null } }, { supplierId: { not: null } }] }),
    },
    orderBy: { date: "asc" },
    select: { id: true, date: true, amount: true, note: true, status: true, closedAt: true, customerId: true, supplierId: true, customer: { select: { name: true } }, supplier: { select: { name: true } } },
  });
  return (await withPlanLeft(rows)).map((r) => ({
    id: r.id, who: r.customerId ? "customer" : "supplier", partyId: (r.customerId ?? r.supplierId)!, name: r.customer?.name ?? r.supplier?.name ?? "—",
    date: r.date, amount: r.amount, note: r.note, late: promiseLateDays(r, today),
  }));
}
