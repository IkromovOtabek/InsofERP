"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { parseForm, zDec, zOpt, zStr, type ActionState } from "@/lib/action";
import { loadCategories, makeResolver } from "@/lib/fin-report/categories";
import { createCashEntry } from "@/lib/cash-entry";
import { planParty } from "@/lib/debt-promises";

/** To'lov rejasi — moliya (`moliya.plan`), direktor doim. Yozuvlar o'chirilmaydi: nofaol / bekor / bajarildi. */
const writer = () => requireAction("moliya", "plan");
const refresh = () => { for (const p of ["/moliya/tolov-rejasi", "/moliya/kalendar", "/bi-tahlil/moliya/tolov-rejasi", "/bi-tahlil/moliya/kalendar", "/dashboard"]) revalidatePath(p); };

const settingsSchema = z.object({
  supplierPaymentDays: z.coerce.number({ message: "Muddat raqam bo'lsin" }).int("Butun son bo'lsin").min(0, "Manfiy bo'lmasin").max(365, "Juda katta"),
  cashPlanFactor: z.string().trim().transform((v) => Number(v.replace(",", "."))).refine((v) => Number.isFinite(v) && v > 0 && v <= 5, "Koeffitsiyent 0 dan katta, 5 dan kichik bo'lsin"),
  dividendPct: z.coerce.number({ message: "Foiz raqam bo'lsin" }).min(0, "Manfiy bo'lmasin").max(100, "100% dan oshmasin"),
  // Eng kam qoldiq chegarasi: bo'sh yoki 0 — chegara yo'q
  cashMinBalance: z.string().optional().transform((v) => Number((v ?? "").replace(/[\s\u00a0]/g, "").replace(",", ".") || 0))
    .refine((v) => Number.isFinite(v) && v >= 0 && v < 1e15, "Chegara summasi noto'g'ri"),
});

export async function saveCashPlanSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(settingsSchema, fd);
  if ("error" in r) return { error: r.error };
  await db.$transaction(async (tx) => {
    const before = await tx.companySettings.findUnique({ where: { id: "main" }, select: { supplierPaymentDays: true, cashPlanFactor: true, dividendPct: true, cashMinBalance: true } });
    const after = await tx.companySettings.upsert({ where: { id: "main" }, update: r.data, create: { id: "main", ...r.data }, select: { supplierPaymentDays: true, cashPlanFactor: true, dividendPct: true, cashMinBalance: true } });
    await audit(tx, s.userId, "UPDATE", "CompanySettings", "main", before, after);
  });
  refresh();
  return { ok: true };
}

const recurringSchema = z.object({
  name: zStr("Nomi kerak").pipe(z.string().max(120, "Nomi juda uzun")),
  category: zStr("Kategoriya tanlanmagan"),
  dayOfMonth: z.coerce.number({ message: "Kun raqam bo'lsin" }).int().min(1, "Kun 1–31").max(31, "Kun 1–31"),
  amount: zDec(1),
  loanId: zOpt,
  note: zOpt,
});

export async function createRecurringAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(recurringSchema, fd);
  if ("error" in r) return { error: r.error };
  const res = makeResolver(await loadCategories())(r.data.category);
  if (!res || res.top.type !== "EXPENSE") return { error: "Chiqim kategoriyasini tanlang" };
  await db.$transaction(async (tx) => {
    const x = await tx.recurringPayment.create({ data: { ...r.data, category: res.top.name, loanId: res.top.needs === "LOAN" ? r.data.loanId : null, createdById: s.userId } });
    await audit(tx, s.userId, "CREATE", "RecurringPayment", x.id, undefined, x);
  });
  refresh();
  return { ok: true };
}

const recurringEditSchema = recurringSchema.extend({ id: zStr("Yozuv tanlanmagan") });

/** Doimiy to'lovni tahrirlash (nomi, kategoriya, kuni, summa, kredit, izoh) — bekor qilinmaganini. Oldingi qiymatlar AuditLog'da. */
export async function updateRecurringAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(recurringEditSchema, fd);
  if ("error" in r) return { error: r.error };
  const { id, ...d } = r.data;
  const res = makeResolver(await loadCategories())(d.category);
  if (!res || res.top.type !== "EXPENSE") return { error: "Chiqim kategoriyasini tanlang" };
  const data = { ...d, category: res.top.name, loanId: res.top.needs === "LOAN" ? d.loanId : null };
  const n = await db.$transaction(async (tx) => {
    const before = await tx.recurringPayment.findFirst({ where: { id, cancelledAt: null } });
    if (!before) return 0;
    // Shartli yangilash: shu orada bekor qilingan bo'lsa — o'zgarmaydi
    const u = await tx.recurringPayment.updateMany({ where: { id, cancelledAt: null }, data });
    if (u.count) await audit(tx, s.userId, "UPDATE", "RecurringPayment", id, before, { ...before, ...data });
    return u.count;
  });
  if (!n) return { error: "To'lov topilmadi yoki bekor qilingan" };
  refresh();
  return { ok: true };
}

const idSchema = z.object({ id: zStr(), reason: zOpt });

/** Faol / nofaol (vaqtincha to'xtatish) — qayta yoqsa bo'ladi. */
export async function toggleRecurringAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(idSchema, fd);
  if ("error" in r) return { error: r.error };
  const x = await db.recurringPayment.findFirst({ where: { id: r.data.id, cancelledAt: null } });
  if (!x) return { error: "To'lov topilmadi" };
  await db.$transaction(async (tx) => {
    await tx.recurringPayment.update({ where: { id: x.id }, data: { isActive: !x.isActive } });
    await audit(tx, s.userId, "STATUS_CHANGE", "RecurringPayment", x.id, { isActive: x.isActive }, { isActive: !x.isActive });
  });
  refresh();
  return { ok: true };
}

export async function cancelRecurringAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(idSchema, fd);
  if ("error" in r) return { error: r.error };
  if (!r.data.reason) return { error: "Bekor qilish sababini yozing" };
  const n = await db.$transaction(async (tx) => {
    const u = await tx.recurringPayment.updateMany({ where: { id: r.data.id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelledById: s.userId, cancelReason: r.data.reason, isActive: false } });
    if (u.count) await audit(tx, s.userId, "STATUS_CHANGE", "RecurringPayment", r.data.id, { cancelledAt: null }, { cancelledAt: new Date(), reason: r.data.reason });
    return u.count;
  });
  if (!n) return { error: "To'lov topilmadi yoki allaqachon bekor qilingan" };
  refresh();
  return { ok: true };
}

const plannedSchema = z.object({
  type: z.enum(["INCOME", "EXPENSE"], { message: "Turi tanlanmagan" }),
  date: zStr("Sana kerak").refine((v) => Number.isFinite(new Date(v).getTime()), "Sana noto'g'ri"),
  amount: zDec(1),
  counterparty: zStr("Kimga / kimdan kerak").pipe(z.string().max(160)),
  category: zOpt,
  note: zOpt,
});

export async function createPlannedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(plannedSchema, fd);
  if ("error" in r) return { error: r.error };
  const date = new Date(r.data.date);
  if (date.getTime() > Date.now() + 366 * 86_400_000) return { error: "Sana bir yildan uzoq bo'lmasin" };
  const link = await planParty(r.data.type, r.data.counterparty, r.data.category);
  await db.$transaction(async (tx) => {
    const x = await tx.plannedFlow.create({ data: { ...r.data, ...link, date, createdById: s.userId } });
    await audit(tx, s.userId, "CREATE", "PlannedFlow", x.id, undefined, x);
  });
  refresh();
  return { ok: true };
}

const plannedEditSchema = plannedSchema.extend({ id: zStr("Yozuv tanlanmagan") });

/** Bir martalik to'lov / tushumni tahrirlash — faqat ochiq (rejadagi) yozuv; bajarilgan yoki bekor qilingani o'zgarmaydi. */
export async function updatePlannedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(plannedEditSchema, fd);
  if ("error" in r) return { error: r.error };
  const { id, ...d } = r.data;
  const date = new Date(d.date);
  if (date.getTime() > Date.now() + 366 * 86_400_000) return { error: "Sana bir yildan uzoq bo'lmasin" };
  const link = await planParty(d.type, d.counterparty, d.category);
  const n = await db.$transaction(async (tx) => {
    const before = await tx.plannedFlow.findFirst({ where: { id, status: "PLANNED" } });
    if (!before) return 0;
    // Kim ekani o'zgarmagan bo'lsa bog'langan mijoz / ta'minotchi qoladi
    const same = before.type === d.type && before.counterparty === d.counterparty && (before.customerId || before.supplierId);
    const data = { ...d, date, ...(same ? {} : link) };
    const u = await tx.plannedFlow.updateMany({ where: { id, status: "PLANNED" }, data });
    if (u.count) await audit(tx, s.userId, "UPDATE", "PlannedFlow", id, before, { ...before, ...data });
    return u.count;
  });
  if (!n) return { error: "Yozuv topilmadi yoki allaqachon yopilgan (bajarildi / bekor)" };
  refresh();
  return { ok: true };
}

const closeSchema = z.object({ id: zStr(), status: z.enum(["DONE", "CANCELLED"]), reason: zOpt });

/** Bajarildi (pul keldi / to'landi — kassaga alohida yoziladi) yoki bekor — kalendardan chiqadi. */
export async function closePlannedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(closeSchema, fd);
  if ("error" in r) return { error: r.error };
  const n = await db.$transaction(async (tx) => {
    const u = await tx.plannedFlow.updateMany({ where: { id: r.data.id, status: "PLANNED" }, data: { status: r.data.status, closedAt: new Date(), closedById: s.userId } });
    if (u.count) await audit(tx, s.userId, "STATUS_CHANGE", "PlannedFlow", r.data.id, { status: "PLANNED" }, { status: r.data.status, ...(r.data.reason ? { reason: r.data.reason } : {}) });
    return u.count;
  });
  if (!n) return { error: "Yozuv topilmadi yoki allaqachon yopilgan" };
  refresh();
  return { ok: true };
}

const termSchema = z.object({ supplierId: zStr(), days: z.string().trim().optional() });

/** Ta'minotchining to'lov muddati (kun); bo'sh — umumiy muddat. */
export async function saveSupplierTermAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(termSchema, fd);
  if ("error" in r) return { error: r.error };
  const days = r.data.days ? Number(r.data.days) : null;
  if (days !== null && (!Number.isInteger(days) || days < 0 || days > 365)) return { error: "Muddat 0–365 kun" };
  const sup = await db.supplier.findUnique({ where: { id: r.data.supplierId }, select: { id: true, paymentTermDays: true } });
  if (!sup) return { error: "Ta'minotchi topilmadi" };
  await db.$transaction(async (tx) => {
    await tx.supplier.update({ where: { id: sup.id }, data: { paymentTermDays: days } });
    await audit(tx, s.userId, "UPDATE", "Supplier", sup.id, { paymentTermDays: sup.paymentTermDays }, { paymentTermDays: days });
  });
  refresh();
  return { ok: true };
}

/** «Oylik reja»: mahsulot guruhi (yuqori papka) → oyiga reja miqdori. Bo'sh — reja yo'q. Forma maydoni `plan:<guruh>`. */
export async function saveSalesPlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const plan: Record<string, number> = {};
  for (const [k, v] of fd.entries()) {
    if (!k.startsWith("plan:") || typeof v !== "string") continue;
    const raw = v.replace(/[\s\u00a0]/g, "").replace(",", ".");
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return { error: `«${k.slice(5)}» uchun reja noto'g'ri` };
    if (n > 0) plan[k.slice(5).slice(0, 80)] = n;
  }
  await db.$transaction(async (tx) => {
    const before = await tx.companySettings.findUnique({ where: { id: "main" }, select: { cashSalesPlan: true } });
    await tx.companySettings.upsert({ where: { id: "main" }, update: { cashSalesPlan: plan }, create: { id: "main", cashSalesPlan: plan } });
    await audit(tx, s.userId, "UPDATE", "CompanySettings", "main", before, { cashSalesPlan: plan });
  });
  refresh();
  return { ok: true };
}

const flagSchema = z.object({ line: zStr().pipe(z.string().max(120)), field: z.enum(["off", "scaled"]), value: z.enum(["1", "0"]) });

/** Kundalik xarajat qatori: «Hisobga olinsinmi» (off) yoki «Rejaga qarab o'zgaradi» (scaled). */
export async function saveDailyFlagAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await writer();
  const r = parseForm(flagSchema, fd);
  if ("error" in r) return { error: r.error };
  await db.$transaction(async (tx) => {
    const cur = await tx.companySettings.findUnique({ where: { id: "main" }, select: { cashDailyFlags: true } });
    const flags = { ...((cur?.cashDailyFlags ?? {}) as Record<string, { off?: boolean; scaled?: boolean }>) };
    flags[r.data.line] = { ...flags[r.data.line], [r.data.field]: r.data.value === "1" };
    await tx.companySettings.upsert({ where: { id: "main" }, update: { cashDailyFlags: flags }, create: { id: "main", cashDailyFlags: flags } });
    await audit(tx, s.userId, "UPDATE", "CompanySettings", "main", { cashDailyFlags: cur?.cashDailyFlags ?? null }, { cashDailyFlags: flags });
  });
  refresh();
  return { ok: true };
}

const paySchema = z.object({
  refType: z.enum(["RecurringPayment", "PlannedFlow"]),
  refId: zStr("Reja tanlanmagan").pipe(z.string().max(80)),
  cashAccountId: zStr("Kassa / hisob tanlanmagan"),
  date: zStr("Sana kerak").refine((v) => Number.isFinite(new Date(v).getTime()), "Sana noto'g'ri"),
  amount: zDec(1),
  category: zStr("Manba tanlanmagan"),
  subCategory: zOpt,
  note: zOpt,
});

/**
 * To'lov kalendari → «To'landi» / «Tushdi»: rejadagi to'lov Kirim-Chiqimga oddiy yozuv bo'lib tushadi (`lib/cash-entry.ts`
 * qoidalari bilan: sub manba shart, naqd kassa minusga tushmaydi) va reja yopiladi — doimiy to'lovning shu oyi yoki bir
 * martalik reja (DONE). Yozuv bekor qilinsa / o'chirilsa reja kalendarga qaytadi. Ruxsat — Kirim-chiqim yozish.
 */
export async function payCalendarItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("cashflow", "create");
  const r = parseForm(paySchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const date = new Date(d.date);
  if (date.getTime() > Date.now() + 86_400_000) return { error: "To'lov sanasi kelajakda bo'lmasin — pul bugun yoki oldin chiqadi" };
  let type: "INCOME" | "EXPENSE" = "EXPENSE", who = "", what = "";
  let supplierId: string | null = null; // ta'minotchi bilan kelishilgan to'lov — o'sha ta'minotchi qarzidan ayiriladi
  let customerId: string | null = null; // mijoz qarzidan rejalashtirilgan tushum — o'sha mijoz qarzidan ayiriladi
  if (d.refType === "RecurringPayment") {
    const m = /^([^:]+):(\d{4}-(0[1-9]|1[0-2]))$/.exec(d.refId);
    if (!m) return { error: "Doimiy to'lov oyi noto'g'ri" };
    const rec = await db.recurringPayment.findFirst({ where: { id: m[1], cancelledAt: null }, select: { name: true } });
    if (!rec) return { error: "Doimiy to'lov topilmadi yoki bekor qilingan" };
    who = rec.name; what = `${m[2]} oyi uchun`;
  } else {
    const p = await db.plannedFlow.findFirst({ where: { id: d.refId, status: "PLANNED" }, select: { type: true, counterparty: true, note: true, customerId: true, supplierId: true } });
    if (!p) return { error: "Reja topilmadi yoki allaqachon yopilgan" };
    type = p.type === "INCOME" ? "INCOME" : "EXPENSE"; who = p.counterparty; what = p.note ?? "";
    if (type === "INCOME") customerId = p.customerId; else supplierId = p.supplierId;
  }
  const res = await createCashEntry({
    type, date, cashAccountId: d.cashAccountId, amount: d.amount, category: d.category, subCategory: d.subCategory,
    // Mijozi ko'rsatilmagan «Savdo» rejasi yozilaveradi — Kassa / bank → «Bog'lanmagan to'lovlar»da bog'lanadi
    customerId, supplierId, customerUnknown: true,
    counterparty: who, note: [d.note, `To'lov kalendari: ${what || who}`].filter(Boolean).join(" · ") || null,
    requireSub: true, calendarRef: { refType: d.refType, refId: d.refId },
  }, s.userId);
  if (res.error) return { error: res.error };
  refresh();
  for (const path of ["/cashflow", "/payments", "/"]) revalidatePath(path);
  return { ok: true, note: type === "INCOME" ? "Tushum Kirim-Chiqimga yozildi" : "To'lov Kirim-Chiqimga yozildi" };
}
