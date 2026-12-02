import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";

type Tx = Prisma.TransactionClient | typeof db;

/**
 * Mijozga bog'lanmagan qo'ng'iroqlarni (raqam bazada yo'q paytda bo'lgan — `customerId` bo'sh) shu mijozga ulash:
 * telefonining oxirgi 9 raqami bo'yicha (asosiy telefon yoki prorab telefoni). Raqam keyin mijoz sifatida saqlansa,
 * Jurnal va kartochkada eski qo'ng'iroqlar ham mijoz nomi bilan ko'rinsin. Ulangan qo'ng'iroqlar soni qaytadi.
 */
export async function attachOrphanCalls(tx: Tx, customerId: string): Promise<number> {
  return tx.$executeRaw`
    UPDATE "CrmCall" k SET "customerId" = c.id
    FROM "Customer" c
    WHERE c.id = ${customerId} AND k."customerId" IS NULL AND k.phone IS NOT NULL AND k.direction <> 'INTERNAL'
      AND length(regexp_replace(k.phone, '\\D', '', 'g')) >= 9
      AND right(regexp_replace(k.phone, '\\D', '', 'g'), 9) IN (
        right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 9),
        right(regexp_replace(coalesce(c."foremanPhone", ''), '\\D', '', 'g'), 9))`;
}
