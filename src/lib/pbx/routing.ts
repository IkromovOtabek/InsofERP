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

/** Asosiy va qo'shimcha telefonlar uchun kartochka va jurnal bilan bir xil moslik. */
export async function incomingOwner(ext: string, number: string) {
  const [operators, matches] = await Promise.all([lineOperators(ext), findDuplicates({ phone: number })]);
  const match = matches.find((d) => d.inCrm) ?? matches[0];
  if (operators.length < 2 || !match) return null;
  const customer = await db.customer.findUnique({ where: { id: match.id }, select: { ownerId: true } });
  return customer?.ownerId && operators.includes(customer.ownerId) ? customer.ownerId : null;
}
