import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SALES_INCOME } from "@/lib/cash-tx";
import { CALENDAR_REFS } from "@/lib/cash-entry";
import { findPayer, loadPartyIndex } from "@/lib/counterparty-link";
import { isPlaceName, PHONE_SELECT, similarIn } from "@/lib/customer-phone";
import { PeriodClosedError } from "@/lib/period-sections";

/**
 * Bog'lanmagan to'lovlar: mijozi ko'rsatilmagan «Savdo» kirimlari — pul kassada bor, mijoz qarzi esa kamaymagan.
 * Alohida belgi saqlanmaydi: ro'yxat yozuvning o'zidan chiqadi, shuning uchun eski (Excel importidagi) to'lovlar ham shu yerda.
 */
export const UNLINKED_WHERE: Prisma.CashTransactionWhereInput = {
  ...SALES_INCOME, customerId: null, supplierId: null, employeeId: null,
  OR: [{ refType: null }, { refType: { in: [...CALENDAR_REFS] } }],
};

export type UnlinkedPayment = {
  id: string; date: Date; account: string; who: string | null; note: string | null; amount: number;
  /** Taklif: telefon yoki nom bitta mijozga aniq mos (`sure`), yoki eng o'xshash karta — tanlovda oldindan turadi, saqlash baribir qo'lda */
  hint: { id: string; name: string; why: string; sure: boolean } | null;
};

export async function unlinkedPayments(): Promise<UnlinkedPayment[]> {
  const [rows, idx, customers] = await Promise.all([
    db.cashTransaction.findMany({
      where: UNLINKED_WHERE, orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      select: { id: true, date: true, counterparty: true, note: true, amount: true, cashAccount: { select: { name: true } } },
    }),
    loadPartyIndex(),
    db.customer.findMany({ where: { isInternal: false }, select: PHONE_SELECT }),
  ]);
  return rows.map((t) => {
    // Kontragent bo'sh bo'lsa ism va telefon ko'pincha izohda
    const text = t.counterparty?.trim() || t.note?.trim() || "";
    const payer = findPayer(idx, text);
    // Faqat hudud nomi mos bo'lsa («Yangiyol 1234567») taklif yo'q: begona mijoz bir bosishda bog'lanib ketmasin
    const near = payer || !text ? null : similarIn(customers, { name: text }, 5).find((c) => c.why !== "nomi o'xshash" || !isPlaceName(text)) ?? null;
    return {
      id: t.id, date: t.date, account: t.cashAccount.name, who: t.counterparty, note: t.note, amount: Number(t.amount),
      hint: payer ? { id: payer.id, name: payer.name, why: "mos keldi", sure: true } : near ? { id: near.id, name: near.name, why: near.why, sure: false } : null,
    };
  });
}

/** To'lovni mijoz qarziga bog'lash. Summa, sana, hisob va kassadagi nom o'zgarmaydi — faqat mijoz yoziladi (AuditLog'da). */
export async function linkUnlinkedPayment(id: string, customerId: string, userId: string): Promise<{ error?: string }> {
  const c = await db.customer.findFirst({ where: { id: customerId, isInternal: false }, select: { id: true, name: true } });
  if (!c) return { error: "Mijoz topilmadi" };
  try {
    return await db.$transaction(async (tx) => {
      // Shartli: ikki xodim bir to'lovni bir vaqtda bog'lasa yoki yozuv bekor qilinsa — ikkinchisi rad
      const u = await tx.cashTransaction.updateMany({ where: { ...UNLINKED_WHERE, id }, data: { customerId: c.id } });
      if (!u.count) return { error: "To'lov allaqachon bog'langan yoki bekor qilingan — sahifani yangilang" };
      await audit(tx, userId, "UPDATE", "CashTransaction", id, { customerId: null }, { customerId: c.id, customer: c.name, via: "bog'lanmagan to'lovlar" });
      return {};
    });
  } catch (e) {
    if (e instanceof PeriodClosedError) return { error: e.message };
    throw e;
  }
}
