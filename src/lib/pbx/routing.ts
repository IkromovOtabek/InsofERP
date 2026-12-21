import { db } from "@/lib/db";
import { findDuplicates } from "@/lib/crm/clients";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";

/** Faol va aynan shu raqamdan qo'ng'iroq qila oladigan operatorlar. */
export async function lineOperators(ext: string) {
  const users = await db.user.findMany({
    where: { pbxExt: ext, isActive: true }, select: { id: true, role: true, perms: true },
  });
  return users.filter((u) => canDo({ role: u.role, perms: parsePerms(u.perms) }, "crm", "calls")).map((u) => u.id);
}

/** Qayta qo'ng'iroq: shu raqamga oxirgi 30 daqiqada ERP'dan qo'ng'iroq qilgan operator. */
export const CALLBACK_MS = 30 * 60_000;

export async function recentCaller(number: string | null | undefined, operators: string[], at = Date.now()) {
  const tail = (number ?? "").replace(/\D/g, "").slice(-9);
  if (tail.length < 9 || !operators.length) return null;
  const it = await db.crmCallIntent.findFirst({
    where: { tail, direction: "OUT", userId: { in: operators }, createdAt: { gte: new Date(at - CALLBACK_MS), lte: new Date(at) } },
    orderBy: { createdAt: "desc" }, select: { userId: true },
  });
  return it?.userId ?? null;
}

/**
 * Umumiy ichki raqamda avval kimga jiringlaydi: mijozga yaqinda qo'ng'iroq qilgan operator, bo'lmasa — mijoz mas'uli.
 * Asosiy va qo'shimcha telefonlar uchun kartochka va jurnal bilan bir xil moslik.
 */
export async function incomingOwner(ext: string, number: string) {
  const operators = await lineOperators(ext);
  if (operators.length < 2) return null;
  const caller = await recentCaller(number, operators);
  if (caller) return caller;
  const matches = await findDuplicates({ phone: number });
  const match = matches.find((d) => d.inCrm) ?? matches[0];
  if (!match) return null;
  const customer = await db.customer.findUnique({ where: { id: match.id }, select: { ownerId: true } });
  return customer?.ownerId && operators.includes(customer.ownerId) ? customer.ownerId : null;
}
