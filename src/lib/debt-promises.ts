import { db } from "@/lib/db";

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
  return rows.map((r) => ({
    id: r.id, who: r.customerId ? "customer" : "supplier", partyId: (r.customerId ?? r.supplierId)!, name: r.customer?.name ?? r.supplier?.name ?? "—",
    date: r.date, amount: Number(r.amount), note: r.note, late: promiseLateDays(r, today),
  }));
}
