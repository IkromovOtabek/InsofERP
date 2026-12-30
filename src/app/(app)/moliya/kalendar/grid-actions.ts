"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { parseForm, zDec, zOpt, zStr, type ActionState } from "@/lib/action";
import { loadCategories, makeResolver } from "@/lib/fin-report/categories";
import { planParty } from "@/lib/debt-promises";

/** To'lov grafigi («Excel ko'rinish») kataklari — ruxsat To'lov rejasi bilan bitta: `moliya.plan`. Yozuv `PlannedFlow` / `RecurringPayment`. */
const writer = () => requireAction("moliya", "plan");
const refresh = () => { for (const p of ["/moliya/tolov-rejasi", "/moliya/kalendar", "/bi-tahlil/moliya/tolov-rejasi", "/bi-tahlil/moliya/kalendar", "/dashboard"]) revalidatePath(p); };

const day = zStr("Sana kerak").refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(new Date(`${v}T00:00:00`).getTime()), "Sana noto'g'ri");
const kind = z.enum(["CASH", "BANK"], { message: "Pul turi tanlanmagan" });
const dayDate = (v: string) => new Date(`${v}T00:00:00`);
function dateError(d: Date): string | null {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (d < today) return "Reja sanasi bugundan oldin bo'lmasin";
  return d.getTime() > Date.now() + 366 * 86_400_000 ? "Sana bir yildan uzoq bo'lmasin" : null;
}

const addSchema = z.object({
  flow: z.enum(["in", "out"], { message: "Turi tanlanmagan" }),
  who: z.enum(["customer", "supplier", ""]).optional(),
  partyId: zOpt,
  name: zOpt,
  date: day, amount: zDec(1), payKind: kind, category: zOpt, note: zOpt,
  /** «1» — har oy shu kuni takrorlanadigan doimiy to'lov */
  monthly: z.string().optional(),
});

/** Katakka yangi reja: mijoz / ta'minotchi qatorida — kelishilgan sana (qarzidan), boshqa qatorda — bir martalik yoki doimiy oylik to'lov. */
export async function addGridPlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(addSchema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const d = r.data, date = dayDate(d.date), bad = dateError(date);
  if (bad) return { error: bad, field: "date" };
  if (d.who && (d.who === "customer") !== (d.flow === "in")) return { error: "Mijozdan — tushum, ta'minotchiga — to'lov bo'ladi" };

  if (d.monthly === "1") {
    if (d.flow !== "out" || d.who) return { error: "Har oy takrorlanadigan qilib faqat oddiy to'lov yoziladi" };
    if (!d.name) return { error: "Kimga / nima uchun ekanini yozing", field: "name" };
    const cat = d.category ? makeResolver(await loadCategories())(d.category) : null;
    if (!cat || cat.top.type !== "EXPENSE") return { error: "Har oylik to'lovga chiqim kategoriyasini tanlang", field: "category" };
    const name = d.name;
    await db.$transaction(async (tx) => {
      const x = await tx.recurringPayment.create({ data: { name, category: cat.top.name, dayOfMonth: date.getDate(), amount: d.amount, payKind: d.payKind, note: d.note, createdById: s.userId } });
      await audit(tx, s.userId, "CREATE", "RecurringPayment", x.id, undefined, x);
    });
    refresh();
    return { ok: true };
  }

  let party: { id: string; name: string } | null = null;
  if (d.who) {
    const where = { where: { id: d.partyId ?? "" }, select: { id: true, name: true } };
    party = d.who === "customer" ? await db.customer.findUnique(where) : await db.supplier.findUnique(where);
    if (!party) return { error: d.who === "customer" ? "Mijoz topilmadi" : "Ta'minotchi topilmadi" };
  }
  const counterparty = party?.name ?? d.name?.slice(0, 160);
  if (!counterparty) return { error: "Kimga / kimdan ekanini yozing", field: "name" };
  const type = d.flow === "in" ? "INCOME" as const : "EXPENSE" as const;
  const link = party ? { customerId: d.who === "customer" ? party.id : null, supplierId: d.who === "supplier" ? party.id : null } : await planParty(type, counterparty, d.category);
  await db.$transaction(async (tx) => {
    const x = await tx.plannedFlow.create({
      data: {
        date, amount: d.amount, note: d.note, counterparty, payKind: d.payKind, createdById: s.userId,
        type, ...link,
        category: d.who === "customer" ? "Qarz to'lovi (va'da)" : d.who === "supplier" ? "Ta'minotchiga to'lov (reja)" : d.category,
      },
    });
    await audit(tx, s.userId, "CREATE", "PlannedFlow", x.id, undefined, x);
  });
  refresh();
  return { ok: true };
}

const editSchema = z.object({ id: zStr("Yozuv tanlanmagan"), date: day, amount: zDec(1), payKind: kind, note: zOpt });

/** Ochiq rejani ko'chirish / tuzatish: sana, summa, pul turi, izoh. */
export async function editGridPlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(editSchema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const { id, ...d } = r.data, date = dayDate(d.date);
  const res = await db.$transaction(async (tx) => {
    const before = await tx.plannedFlow.findFirst({ where: { id, status: "PLANNED" } });
    if (!before) return "Reja topilmadi yoki allaqachon yopilgan";
    // Muddati o'tgan rejaning summasini tuzatish mumkin; o'tgan kunga ko'chirish — yo'q
    const bad = before.date.getTime() === date.getTime() ? null : dateError(date);
    if (bad) return bad;
    const data = { ...d, date };
    const u = await tx.plannedFlow.updateMany({ where: { id, status: "PLANNED" }, data });
    if (!u.count) return "Reja allaqachon yopilgan";
    await audit(tx, s.userId, "UPDATE", "PlannedFlow", id, before, { ...before, ...data });
    return null;
  });
  if (res) return { error: res };
  refresh();
  return { ok: true };
}

/** Qatorni boshqa bo'limga o'tkazish (perechisleniye ⇄ naqd): ta'minotchi (va ochiq rejalari) yoki doimiy to'lov(lar). */
export async function setGridRowKindAction(target: { supplierId?: string; recurringIds?: string[] }, to: "CASH" | "BANK"): Promise<ActionState> {
  const s = await writer();
  const p = z.object({ supplierId: z.string().max(64).optional(), recurringIds: z.array(z.string().max(64)).max(50).optional() }).safeParse(target);
  if (!p.success || (to !== "CASH" && to !== "BANK")) return { error: "So'rov noto'g'ri — sahifani yangilang" };
  const { supplierId, recurringIds } = p.data;
  await db.$transaction(async (tx) => {
    if (supplierId) {
      const before = await tx.supplier.findUniqueOrThrow({ where: { id: supplierId }, select: { payKind: true } });
      await tx.supplier.update({ where: { id: supplierId }, data: { payKind: to } });
      const plans = await tx.plannedFlow.updateMany({ where: { supplierId, status: "PLANNED" }, data: { payKind: to } });
      await audit(tx, s.userId, "UPDATE", "Supplier", supplierId, before, { payKind: to, plans: plans.count });
    }
    for (const x of await tx.recurringPayment.findMany({ where: { id: { in: recurringIds ?? [] }, cancelledAt: null }, select: { id: true, payKind: true } })) {
      await tx.recurringPayment.update({ where: { id: x.id }, data: { payKind: to } });
      await audit(tx, s.userId, "UPDATE", "RecurringPayment", x.id, { payKind: x.payKind }, { payKind: to });
    }
  });
  refresh();
  return { ok: true };
}
