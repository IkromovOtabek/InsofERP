import type { Prisma } from "@/generated/prisma";
import type { Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { canDo } from "@/lib/permissions";

/**
 * CRM ko'rinish chegarasi: «crm → all_clients» belgisi olingan xodim (menejer emas) faqat o'zi mas'ul mijozlarni, o'z qo'ng'iroq
 * va aloqalarini ko'radi. Bitta telefon (ichki raqam) bir nechta xodimda bo'lganda ular bir-birining mijozini ko'rmasligi uchun.
 * Mas'uli yo'q mijoz (yangi kiruvchi lid) va kimga yozilmagan o'tkazib yuborilgan qo'ng'iroq — umumiy: «Men olaman» bilan egasi topiladi.
 */
type Who = Pick<Session, "role" | "perms" | "userId">;

export function crmOwnOnly(s: Who): boolean {
  return !canDo(s, "crm", "manage") && !canDo(s, "crm", "all_clients");
}

/** Mijozlar ro'yxati uchun filtr (mas'ulsizlar kirmaydi — ular navbat orqali olinadi) */
export function clientScope(s: Who): Prisma.CustomerWhereInput {
  return crmOwnOnly(s) ? { ownerId: s.userId } : {};
}

/** Qo'ng'iroqlar uchun filtr: o'zi qilgan/olgan, o'z mijozi yoki hali hech kimniki emas */
export function callScope(s: Who): Prisma.CrmCallWhereInput {
  if (!crmOwnOnly(s)) return {};
  return {
    OR: [
      { userId: s.userId }, { takenById: s.userId }, { handledById: s.userId }, { customer: { ownerId: s.userId } },
      { userId: null, takenById: null, OR: [{ customerId: null }, { customer: { ownerId: null } }] },
    ],
  };
}

/** Mijoz kartasini ochish/o'zgartirish mumkinmi: o'zi mas'ul yoki mas'ulsiz (lid) */
export async function canSeeClient(s: Who, customerId: string): Promise<boolean> {
  if (!crmOwnOnly(s)) return true;
  const c = await db.customer.findUnique({ where: { id: customerId }, select: { ownerId: true } });
  return !!c && (c.ownerId === null || c.ownerId === s.userId);
}

/** Qo'ng'iroq sahifasini ochish mumkinmi */
export async function canSeeCall(s: Who, callId: string): Promise<boolean> {
  if (!crmOwnOnly(s)) return true;
  return (await db.crmCall.count({ where: { id: callId, ...callScope(s) } })) > 0;
}

/**
 * Faqat o'z mijozlarini ko'radigan xodim mas'ulsiz mijoz (lid) bilan ishlasa — mijoz unga biriktiriladi (boshqasiga ko'rinmay qoladi).
 * Shartli yangilash: ikki xodim bir vaqtda olsa — birinchisi egasi bo'ladi.
 */
export async function claimClient(s: Who, customerId: string | null | undefined): Promise<void> {
  if (!customerId || !crmOwnOnly(s)) return;
  const r = await db.customer.updateMany({ where: { id: customerId, ownerId: null }, data: { ownerId: s.userId } });
  if (r.count) {
    const { audit } = await import("@/lib/audit");
    await audit(db, s.userId, "UPDATE", "CustomerCrm", customerId, { ownerId: null }, { ownerId: s.userId, via: "lidni olish" });
  }
}
