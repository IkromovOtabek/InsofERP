"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { parseForm, zStr, zOpt, MAX_AMOUNT, validDate, type ActionState } from "@/lib/action";
import { cancelCashEntry, createCashEntry, payReceiptEntry, updateCashEntry } from "@/lib/cash-entry";
import { createTransfer } from "@/lib/cash-transfer";
import { PEREKIT_CATEGORY, isStaffSettle } from "@/lib/cash-categories";

const schema = z.object({
  type: z.enum(["INCOME", "EXPENSE"]),
  date: zStr("Sana kerak").refine(validDate, "sana noto'g'ri"),
  cashAccountId: zStr("Kassa/hisob tanlanmagan"),
  amount: z.coerce.number().positive("summa 0 dan katta bo'lsin").max(MAX_AMOUNT, "summa juda katta"),
  category: zStr("Kategoriya tanlanmagan"),
  counterparty: zOpt,
  supplierId: zOpt,
  // Mijoz qarziga: kirim — qarz to'lovi, chiqim — mijozga qaytarilgan pul (`lib/receivables.ts`); kontragent boshqa bo'lishi mumkin
  customerId: zOpt,
  // «Savdo» kirimi mijozsiz: «Mijozi aniqlanmagan» belgisi (izoh shart)
  customerUnknown: z.string().optional().transform((v) => v === "1"),
  // Chiqim qaysi kirim hujjati (yetkazuvchidan olingan mol) uchun — bog'lansa kirim "to'langan" summasiga qo'shiladi
  receiptId: zOpt,
  note: zOpt,
  // Kategoriya daraxti: sub manba, loyiha, kredit (`lib/fin-report/categories`)
  subCategory: zOpt,
  projectId: zOpt,
  loanId: zOpt,
  // «Perekit» tanlanganda: pul qaysi o'z hisobimizga o'tadi
  toAccountId: zOpt,
  clientToken: zOpt,
  // «Hodimlar bilan hisob-kitob»: "e:<xodim>" | "b:<brigada>" | "t:<komanda>"; xodimga — nasiya (oy soni, boshlanadigan oy)
  staff: zOpt,
  // Transport chiqimi — qaysi mashinaga (Hisob varag'ida shu mashina qatori); faqat transport manbasida
  vehicleId: zOpt,
  debtOn: zOpt,
  debtMonths: zOpt,
  debtStart: zOpt,
});

export async function createCashTx(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error };
  // «Perekit» — chiqim emas: o'z hisoblararo o'tkazma hujjati (ikkala hisob tarixida ±, P&L ga kirmaydi)
  if (r.data.type === "EXPENSE" && r.data.category === PEREKIT_CATEGORY) {
    const s = await requireAction("cashflow", "transfer");
    if (!r.data.toAccountId) return { error: "Perekit: pul qaysi hisobga o'tishini tanlang («Qayerga»)" };
    const t = r.data.clientToken && /^[A-Za-z0-9-]{16,64}$/.test(r.data.clientToken) ? r.data.clientToken : null;
    const res = await createTransfer({ date: new Date(r.data.date), fromAccountId: r.data.cashAccountId, toAccountId: r.data.toAccountId, amount: r.data.amount, note: r.data.note, clientToken: t }, s.userId);
    if (res.error) return { error: res.error };
    revalidatePath("/cashflow"); revalidatePath("/payments"); revalidatePath("/");
    return { ok: true, note: res.duplicate ? `${res.docNo} allaqachon saqlangan (qayta bosildi)` : `Perekit ${res.docNo} saqlandi` };
  }
  const s = await requireAction("cashflow", "create");
  const { staff, debtOn, debtMonths, debtStart, ...data } = r.data;
  const staffSettle = (r.data.type === "EXPENSE" || r.data.type === "INCOME") && isStaffSettle(r.data.category, r.data.subCategory);
  const m = staffSettle && staff ? /^([ebt]):(\S+)$/.exec(staff) : null;
  if (staffSettle && !m) return { error: r.data.type === "INCOME" ? "Kimdan: pulni qaytargan xodimni tanlang" : "Kimga: xodimni (yoki «+» bilan brigada / komandani) tanlang", field: "staff" };
  const who = { employeeId: m?.[1] === "e" ? m[2] : null, brigadeId: m?.[1] === "b" ? m[2] : null, teamId: m?.[1] === "t" ? m[2] : null };
  const debt = who.employeeId && debtOn && r.data.type === "EXPENSE" ? { months: Number(debtMonths), startMonth: String(debtStart ?? "") } : null;
  // Qoida `lib/cash-entry.ts` da — mobil ilovadagi kassa ham shuni chaqiradi
  // Veb formada sub manba majburiy (barcha manbalarda); mobil ilova, Excel importi va avtomatik yozuvlar — `requireSub`siz
  const res = await createCashEntry({ ...data, ...who, debt, date: new Date(r.data.date), requireSub: true }, s.userId);
  if (res.error) return { error: res.error };
  revalidatePath("/cashflow"); revalidatePath("/payments"); revalidatePath("/"); revalidatePath("/moliya", "layout");
  if (who.employeeId) revalidatePath("/ish-haqi", "layout");
  if (who.teamId || who.brigadeId) revalidatePath("/otdel-kadr");
  if (r.data.customerId) revalidatePath("/bi-tahlil/mijozlar", "layout");
  if (r.data.vehicleId) revalidatePath("/logistika", "layout");
  if (debt) return { ok: true, note: `Saqlandi. Qarz ${debt.months} oyga bo'lib oylikdan ushlanadi (Ish haqi → Xodim qarzlari)` };
  if (who.employeeId && r.data.type === "INCOME") return { ok: true, note: "Saqlandi. Ish haqi → Ushlanmalar → «Oylikdan qarz» dan shu oy ayiriladi" };
  if (who.employeeId) return { ok: true, note: "Saqlandi. Ish haqi → Ushlanmalar → «Oylikdan qarz» ga tushdi — oy yakunida oylikdan ushlanadi" };
  return { ok: true, note: r.data.category === ASSET_PURCHASE_CATEGORY ? "Saqlandi. Endi Moliya → Asosiy vositalar sahifasida shu xarid uchun kartochka oching (amortizatsiya shundan hisoblanadi)" : undefined };
}

/** Asosiy vosita xaridi — saqlangach kartochka ochishni eslatamiz (migratsiyadagi tizim kategoriyasi nomi). */
const ASSET_PURCHASE_CATEGORY = "Asosiy vosita xaridi";

/**
 * Qo'lda yozilgan kirim/chiqimni bekor qilish — sabab bilan (`ConfirmButton reason="required"`). Yozuv o'chirilmaydi,
 * «Bekor qilingan» bo'lib qoladi. Qoida `lib/cash-entry.ts` da (mobil ham). Ruxsat — avvalgi `cashflow.delete` amali.
 */
const editSchema = z.object({
  // Berilmasa — turi o'zgarmaydi (eski forma); berilsa chiqim ⇄ kirim
  type: z.enum(["INCOME", "EXPENSE"]).optional(),
  date: zStr("Sana kerak").refine(validDate, "sana noto'g'ri"),
  cashAccountId: zStr("Kassa/hisob tanlanmagan"),
  amount: z.coerce.number().positive("summa 0 dan katta bo'lsin").max(MAX_AMOUNT, "summa juda katta"),
  category: zStr("Manba tanlanmagan"),
  subCategory: zOpt,
  counterparty: zOpt,
  // Maydon yuborilmasa — mijoz bog'lanishi o'zgarmaydi; bo'sh — qarzdan olinadi
  customerId: z.string().trim().optional().transform((v) => (v === undefined ? undefined : v || null)),
  customerUnknown: z.string().optional().transform((v) => v === "1"),
  // Kredit / loyiha manbasida — qaysi qarz / loyiha (boshqa manbadan shunday manbaga o'tilsa shart)
  loanId: zOpt,
  projectId: zOpt,
  // Maydon yuborilmasa — mashina o'zgarmaydi; bo'sh — olinadi
  vehicleId: z.string().trim().optional().transform((v) => (v === undefined ? undefined : v || null)),
  note: zOpt,
  sig: z.string().max(5000),
});

/** Kassa / bank → Kassa jurnali: kirim/chiqimni tuzatish (turi ham). Qoida — `lib/cash-entry.ts` → `updateCashEntry`. */
export async function updateCashTx(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("cashflow", "edit");
  const r = parseForm(editSchema, fd);
  if ("error" in r) return { error: r.error };
  const res = await updateCashEntry(id, { ...r.data, date: new Date(r.data.date), requireSub: true }, s.userId);
  if (res.error) return { error: res.error };
  revalidatePath("/cashflow"); revalidatePath("/payments"); revalidatePath("/"); revalidatePath("/moliya", "layout"); revalidatePath("/bi-tahlil/mijozlar", "layout");
  if (r.data.vehicleId !== undefined) revalidatePath("/logistika", "layout");
  return { ok: true, note: "Saqlandi" };
}

export async function cancelCashTx(id: string, reason: string): Promise<ActionState> {
  const s = await requireAction("cashflow", "delete");
  const res = await cancelCashEntry(id, String(reason ?? ""), s.userId);
  if (res.error) return { error: res.error };
  revalidatePath("/cashflow"); revalidatePath("/payments"); revalidatePath("/receipts", "layout"); revalidatePath("/");
  return { ok: true, note: "Bekor qilindi" };
}

/**
 * To'lanmagan kirimni to'lash: moliya hisobni tanlaydi, kirimning QOLGAN summasi (yoki kiritilgan qismi)
 * chiqim bo'lib yoziladi. Qoida `lib/cash-entry.ts` → `payReceiptEntry` da (mobil kirim kartochkasi ham).
 */
export async function payReceipt(receiptId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("cashflow", "pay");
  const cashAccountId = String(fd.get("cashAccountId") ?? "");
  // Bo'sh — qolgan summaning hammasi; kiritilsa — qisman to'lov
  const rawAmount = String(fd.get("amount") ?? "").replace(/[\s,]/g, "");
  const res = await payReceiptEntry(receiptId, { cashAccountId, amount: rawAmount ? Number(rawAmount) : null }, s.userId);
  if (res.error) return { error: res.error };
  revalidatePath("/cashflow"); revalidatePath("/payments"); revalidatePath(`/receipts/${receiptId}`); revalidatePath("/");
  return { ok: true };
}
