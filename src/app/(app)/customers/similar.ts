"use server";

import { requireSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { similarCustomers, type SimilarCustomer } from "@/lib/customer-phone";

/** Mijoz ochadigan formalardagi «O'xshash mijoz bor» ogohlantirishi. Faqat mijoz yoki zayavka ocha oladigan xodimga. */
export async function similarCustomersAction(name: string, phone: string, exceptId: string | null): Promise<SimilarCustomer[]> {
  const s = await requireSession();
  if (!canDo(s, "customers", "edit") && !canDo(s, "orders", "create") && !canDo(s, "crm", "client")) return [];
  return similarCustomers({ name: String(name ?? "").slice(0, 200), phone: String(phone ?? "").slice(0, 40), exceptId });
}
