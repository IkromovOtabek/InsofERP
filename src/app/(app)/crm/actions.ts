"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { parseForm, zDec, zOpt, type ActionState } from "@/lib/action";
import { cancelContact, saveContact } from "@/lib/crm/contacts";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import { canSeeClient, claimClient } from "@/lib/crm/scope";
import { noteCallIntent } from "@/lib/pbx/attribution";

const schema = z.object({
  customerId: z.string().min(1),
  date: z.string().min(1, "Sana kiritilmagan"),
  channelId: zOpt,
  resultId: z.string().min(1, "Natijani tanlang"),
  productId: zOpt,
  offeredPrice: z.union([z.literal("").transform(() => null), zDec(0)]).optional().transform((v) => (v == null ? null : v)),
  nextContactDate: zOpt,
  leadSourceId: zOpt,
  objectName: zOpt,
  objectArea: zOpt,
  note: zOpt,
  clientToken: zOpt,
  back: zOpt,
});

/** Aloqa yozish (CRM_SPEC 5.4). «Zayafka oldim» — saqlangach zayavka formasi mijoz bilan ochiladi. */
export async function saveContactAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "contact");
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const { back, ...d } = r.data;
  if (!(await canSeeClient(s, d.customerId))) return { error: "Mijoz topilmadi" };
  const res = await saveContact({ ...d, date: d.date, resultId: d.resultId }, s.userId);
  if (!res.ok) return { error: res.error, field: res.field };
  await claimClient(s, d.customerId);
  revalidatePath("/crm");
  // Zayavka ochish huquqi bo'lsa — forma mijoz bilan ochiladi; bo'lmasa kartochkaga (zayavkani sotuv ochadi)
  if (res.win && canDo(s, "orders", "create")) redirect(`/orders/new?customer=${d.customerId}&crm=${res.id}`);
  // Faqat ichki yo'l (ochiq redirect bo'lmasin)
  redirect(back && back.startsWith("/crm") && !back.startsWith("//") ? back : `/crm/mijozlar/${d.customerId}`);
}

/** Menejer aloqani bekor qiladi (sababi bilan). */
export async function cancelContactAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const res = await cancelContact(id, String(fd.get("reason") ?? ""), s.userId);
  if (!res.ok) return { error: res.error };
  revalidatePath(`/crm/mijozlar/${res.customerId}`);
  revalidatePath("/crm");
  return { ok: true };
}

/**
 * onlinePBX orqali qo'ng'iroq (click-to-call): avval xodimning ichki raqami jiringlaydi, ko'targach mijozga ulanadi.
 * Natija keyin tarix sinxronida `CrmCall` bo'lib tushadi.
 */
export async function callClientAction(customerId: string): Promise<ActionState> {
  const s = await requireAction("crm", "contact");
  const { pbxEnabled, callNow, PbxError } = await import("@/lib/pbx/onlinepbx");
  if (!pbxEnabled()) return { error: "Telefoniya ulanmagan" };
  const [me, c] = await Promise.all([
    db.user.findUnique({ where: { id: s.userId }, select: { pbxExt: true } }),
    db.customer.findFirst({ where: { id: customerId, isInternal: false }, select: { name: true, phone: true } }),
  ]);
  if (!me?.pbxExt) return { error: "Sizga onlinePBX ichki raqami biriktirilmagan (CRM → Sozlamalar → Telefoniya)" };
  const phone = normalizePhone(c?.phone);
  if (!c || !phone || !(await canSeeClient(s, customerId))) return { error: "Mijozning telefon raqami yo'q yoki noto'g'ri" };
  try {
    await noteCallIntent(s.userId, phone, "OUT"); // umumiy ichki raqamda qo'ng'iroq kimniki ekanini bilish uchun
    await claimClient(s, customerId);
    await callNow(me.pbxExt, phone, c.name);
    return { ok: true, note: `Telefoningiz (${me.pbxExt}) jiringlaydi — ko'taring, keyin mijozga ulanadi` };
  } catch (e) {
    return { error: e instanceof PbxError ? e.message : "Qo'ng'iroq boshlanmadi" };
  }
}
