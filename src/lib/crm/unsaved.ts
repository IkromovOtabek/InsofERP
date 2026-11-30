import { db } from "@/lib/db";

/**
 * Saqlanmagan raqamlar (Bugun sahifasidagi «Saqlang» tavsiyasi): oxirgi 30 kunda qo'ng'iroq bo'lgan, lekin bazada mijoz
 * sifatida saqlanmagan raqamlar — (1) qo'ng'irog'i hech kimga bog'lanmagan raqamlar (odatda chiquvchi), (2) kiruvchi
 * qo'ng'iroqdan avtomatik ochilgan «Kiruvchi +998…» lidlar, hali «Saqlangan» belgisi qo'yilmagan. Bloklanganlar chiqmaydi.
 */
export const SAVED_TAG_ID = "crmtag_saqlangan";

export type UnsavedRow = { phone: string; customerId: string | null; calls: number; lastAt: Date; lastDir: string };

export async function unsavedNumbers(limit = 30): Promise<{ rows: UnsavedRow[]; total: number }> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const calls = await db.crmCall.findMany({
    where: {
      startedAt: { gte: since }, phone: { not: null }, direction: { not: "INTERNAL" },
      OR: [
        { customerId: null },
        { customer: { name: { startsWith: "Kiruvchi +" }, crmBlockedAt: null, crmTags: { none: { optionId: SAVED_TAG_ID } } } },
      ],
    },
    orderBy: { startedAt: "desc" }, take: 2000,
    select: { phone: true, customerId: true, startedAt: true, direction: true },
  });
  const by = new Map<string, UnsavedRow>();
  for (const c of calls) {
    const k = c.phone!.replace(/\D/g, "").slice(-9);
    const r = by.get(k);
    if (!r) by.set(k, { phone: c.phone!, customerId: c.customerId, calls: 1, lastAt: c.startedAt, lastDir: c.direction });
    else { r.calls++; r.customerId ??= c.customerId; }
  }
  const rows = [...by.values()];
  return { rows: rows.slice(0, limit), total: rows.length };
}
