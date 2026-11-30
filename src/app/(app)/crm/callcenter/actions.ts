"use server";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import type { ActionState } from "@/lib/action";
import { findDuplicates } from "@/lib/crm/clients";

/** «Men olaman»: navbatdagi raqam (shu raqamning barcha ochiq qo'ng'iroqlari) operatorga biriktiriladi. Boshqasi olgan bo'lsa — rad */
export async function takeCallAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("crm", "calls");
  if (!ids.length) return { error: "Qo'ng'iroq tanlanmagan" };
  const r = await db.crmCall.updateMany({
    where: { id: { in: ids }, direction: "MISSED", handledAt: null, OR: [{ takenById: null }, { takenById: s.userId }] },
    data: { takenById: s.userId, takenAt: new Date() },
  });
  if (r.count === 0) return { error: "Bu qo'ng'iroqni boshqa operator olgan yoki u hal bo'lgan" };
  await audit(db, s.userId, "UPDATE", "CrmCall", ids[0], undefined, { take: ids.length });
  revalidatePath("/crm/callcenter");
  return { ok: true, note: "Sizga biriktirildi" };
}

/** Qo'lda «Hal qilindi» (masalan, raqam xato yoki boshqa kanal orqali gaplashildi) */
export async function handleCallAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("crm", "calls");
  if (!ids.length) return { error: "Qo'ng'iroq tanlanmagan" };
  const r = await db.crmCall.updateMany({
    where: { id: { in: ids }, direction: "MISSED", handledAt: null },
    data: { handledAt: new Date(), handledById: s.userId },
  });
  if (r.count === 0) return { error: "Qo'ng'iroq allaqachon hal qilingan" };
  await audit(db, s.userId, "STATUS_CHANGE", "CrmCall", ids[0], undefined, { handled: ids.length });
  revalidatePath("/crm/callcenter");
  return { ok: true, note: "Navbatdan olindi" };
}

/** Raqam terish: istalgan raqamga onlinePBX orqali (avval operatorning ichki raqami jiringlaydi) */
export async function dialAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "calls");
  const phone = normalizePhone(String(fd.get("phone") ?? ""));
  if (!phone) return { error: "Raqam noto'g'ri — masalan 90 123 45 67", field: "phone" };
  const { pbxEnabled, callNow, PbxError } = await import("@/lib/pbx/onlinepbx");
  if (!pbxEnabled()) return { error: "Telefoniya ulanmagan" };
  const me = await db.user.findUnique({ where: { id: s.userId }, select: { pbxExt: true } });
  if (!me?.pbxExt) return { error: "Sizga onlinePBX ichki raqami biriktirilmagan (CRM → Sozlamalar → Telefoniya)" };
  const cust = (await findDuplicates({ phone }))[0];
  try {
    await callNow(me.pbxExt, phone, cust?.name);
    return { ok: true, note: `Telefoningiz (${me.pbxExt}) jiringlaydi — ko'taring, keyin ${cust ? cust.name : "raqam"}ga ulanadi` };
  } catch (e) {
    return { error: e instanceof PbxError ? e.message : "Qo'ng'iroq boshlanmadi" };
  }
}

/** Kiritilgan raqam bazada bormi (terish panelida oldindan ko'rsatish) */
export async function lookupPhoneAction(raw: string): Promise<{ id: string; name: string } | null> {
  await requireAction("crm", "calls");
  const phone = normalizePhone(raw);
  if (!phone) return null;
  const d = (await findDuplicates({ phone }))[0];
  return d ? { id: d.id, name: d.name } : null;
}

export type WrapResult = { id: string; label: string; group: string; nextRule: string; defaultDays: number | null };
export type WrapData = { customer: { id: string; name: string; status: string | null } | null; results: WrapResult[]; canClient: boolean };

/** Qo'ng'iroqdan keyingi «Natijani saqlash» oynasi uchun: raqam bo'yicha mijoz va natijalar ro'yxati */
export async function callWrapData(raw: string): Promise<WrapData> {
  const s = await requireAction("crm", "calls");
  const phone = normalizePhone(raw);
  const [dup, results] = await Promise.all([
    phone ? findDuplicates({ phone }).then((d) => d.find((x) => x.inCrm) ?? d[0] ?? null) : null,
    db.crmResult.findMany({ where: { isActive: true }, orderBy: [{ sort: "asc" }], select: { id: true, label: true, group: true, nextRule: true, defaultDays: true } }),
  ]);
  const cust = dup ? await db.customer.findUnique({ where: { id: dup.id }, select: { id: true, name: true, crmStatus: true } }) : null;
  const { canDo } = await import("@/lib/permissions");
  return { customer: cust ? { id: cust.id, name: cust.name, status: cust.crmStatus } : null, results, canClient: canDo(s, "crm", "client") };
}

/**
 * Qo'ng'iroq natijasini saqlash (amoCRM kabi, qo'ng'iroq tugashi bilan): mijoz bo'lmasa — nomi bilan yangi mijoz ochiladi,
 * keyin aloqa yoziladi (kanal — qo'ng'iroq). Qo'ng'iroq yozuvi `saveContact` ichida shu aloqaga bog'lanadi.
 */
export async function saveCallResultAction(input: {
  phone: string; direction: "in" | "out"; customerId: string | null; newName: string | null;
  resultId: string; note: string; next: string | null; clientToken: string;
}): Promise<ActionState & { customerId?: string }> {
  const s = await requireAction("crm", "contact");
  const phone = normalizePhone(input.phone);
  let customerId = input.customerId;
  if (!customerId) {
    const name = (input.newName ?? "").trim().replace(/\s+/g, " ");
    if (name.length < 2) return { error: "Mijoz nomini yozing", field: "newName" };
    const { canDo } = await import("@/lib/permissions");
    if (!canDo(s, "crm", "client")) return { error: "Mijoz qo'shish huquqi yo'q" };
    const dup = phone ? (await findDuplicates({ phone }))[0] : undefined;
    if (dup) customerId = dup.id;
    else {
      const { createClient } = await import("@/lib/crm/import/apply");
      const { defaultCreditLimit } = await import("@/lib/finance");
      customerId = await createClient(
        { key: "", name: name.slice(0, 200), inn: null, phone, rawPhone: input.phone, contactPerson: null, region: null, district: null,
          objectType: null, foremanName: null, foremanPhone: null, clientType: null, source: null, ownerId: null, link: null, note: null },
        { ownerId: s.userId, crmNote: "Qo'ng'iroqdan (brauzer telefoni)" }, await defaultCreditLimit(), s.userId,
      );
    }
  }
  const channel = await db.crmOption.findUnique({ where: { kind_code: { kind: "CHANNEL", code: input.direction === "in" ? "incoming" : "call" } }, select: { id: true } });
  const { saveContact } = await import("@/lib/crm/contacts");
  const { todayIso } = await import("@/lib/crm/dates");
  const r = await saveContact({
    customerId, date: todayIso(), channelId: channel?.id ?? null, resultId: input.resultId, productId: null, offeredPrice: null,
    nextContactDate: input.next || null, leadSourceId: null, objectName: null, objectArea: null,
    note: input.note.trim().slice(0, 2000) || null, clientToken: input.clientToken,
  }, s.userId);
  if (!r.ok) return { error: r.error, field: r.field };
  revalidatePath("/crm");
  return { ok: true, note: "Saqlandi", customerId };
}

/**
 * Shu raqam bilan so'nggi 15 daqiqadagi tugagan suhbat yozuvi (natija oynasida tinglash uchun). onlinePBX yozuvni qo'ng'iroq
 * tugagach bir necha soniyada beradi — oyna bir oz kutib qayta so'raydi. Faqat `crm.records` huquqi bilan.
 */
export async function lastCallRecord(raw: string): Promise<{ uuid: string; talkSec: number } | null | "denied"> {
  const s = await requireAction("crm", "calls");
  const { canDo } = await import("@/lib/permissions");
  if (!canDo(s, "crm", "records")) return "denied";
  const phone = normalizePhone(raw) ?? (raw.replace(/\D/g, "") ? `+${raw.replace(/\D/g, "")}` : null);
  if (!phone) return null;
  const c = await db.crmCall.findFirst({
    where: { phone, state: "ENDED", talkSec: { gt: 0 }, startedAt: { gte: new Date(Date.now() - 15 * 60_000) } },
    orderBy: { startedAt: "desc" }, select: { uuid: true, talkSec: true },
  });
  return c;
}
