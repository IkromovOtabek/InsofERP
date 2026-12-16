"use server";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import type { ActionState } from "@/lib/action";
import { canSeeClient } from "@/lib/crm/scope";
import { normalizePhone } from "@/lib/phone";
import { TASK_SLOTS, addDaysIso, fullIso, isSunday, nowHm, slotOf, todayIso } from "@/lib/crm/dates";

/**
 * Mijoz kartasi (amoCRM kabi): izoh, vazifa (qo'yish / bajarish / bekor qilish), belgilar, blok.
 * Hammasi `AuditLog` ga yoziladi va kartadagi tarix lentasida ko'rinadi.
 */

const TASK_KINDS = ["CALL", "MEETING", "REMIND", "OTHER"] as const;
const refresh = (customerId: string, dealId?: string | null) => {
  revalidatePath(`/crm/mijozlar/${customerId}`); revalidatePath("/crm/vazifalar"); revalidatePath("/crm");
  if (dealId) { revalidatePath(`/crm/sdelkalar/${dealId}`); revalidatePath("/crm/sdelkalar"); }
};
/** Mijoz bor va xodim uni ko'ra oladi (faqat o'z mijozlari cheklovi — `lib/crm/scope.ts`) */
const live = async (s: Parameters<typeof canSeeClient>[0], id: string) =>
  (await canSeeClient(s, id)) ? db.customer.findFirst({ where: { id, isInternal: false }, select: { id: true } }) : null;
/** Sdelka shu mijozniki bo'lsa — id, bo'lmasa null (bo'sh — sdelkasiz) */
async function dealOf(customerId: string, dealId: string | null | undefined): Promise<string | null | false> {
  if (!dealId) return null;
  const d = await db.crmDeal.findFirst({ where: { id: dealId, customerId }, select: { id: true } });
  return d ? d.id : false;
}

export async function addNoteAction(customerId: string, text: string, dealIdIn?: string | null): Promise<ActionState> {
  const s = await requireAction("crm", "task");
  const t = text.trim();
  if (!t) return { error: "Izoh yozing", field: "text" };
  if (t.length > 4000) return { error: "Izoh juda uzun (4000 belgigacha)", field: "text" };
  if (!(await live(s, customerId))) return { error: "Mijoz topilmadi" };
  const dealId = await dealOf(customerId, dealIdIn);
  if (dealId === false) return { error: "Sdelka topilmadi" };
  const n = await db.crmNote.create({ data: { customerId, userId: s.userId, text: t, dealId } });
  await audit(db, s.userId, "CREATE", "CrmNote", n.id, undefined, { customerId, dealId, text: t });
  refresh(customerId, dealId);
  return { ok: true, note: "Izoh saqlandi" };
}

/** `due` — Toshkent vaqti `yyyy-mm-ddThh:mm` (datetime-local). Boshqa xodimga — faqat menejer */
/** Xodimning shu kundagi band slotlari («HH:MM»): ochiq (bajarilmagan, bekor qilinmagan) vazifalar muddati. */
async function busyTaskSlots(assigneeId: string, date: string): Promise<string[]> {
  const from = new Date(`${date}T00:00:00+05:00`);
  const rows = await db.crmTask.findMany({
    where: { assigneeId, doneAt: null, cancelledAt: null, dueAt: { gte: from, lt: new Date(from.getTime() + 864e5) } },
    select: { dueAt: true },
  });
  return [...new Set(rows.map((r) => slotOf(r.dueAt)))];
}

/**
 * So'ralgan vaqtdan boshlab xodimning birinchi bo'sh sloti: shu kun (o'tgan vaqt emas), to'lsa — keyingi kunlar 08:00 dan
 * (yakshanba o'tkazib yuboriladi), 14 kungacha. Masalan 12:15 band — 12:20.
 */
async function freeTaskDue(assigneeId: string, date: string, hm: string): Promise<{ date: string; hm: string } | null> {
  for (let k = 0; k < 14; k++) {
    const d = addDaysIso(date, k);
    if (k > 0 && isSunday(d)) continue;
    const today = todayIso();
    if (d < today) continue;
    const past = d === today ? nowHm() : "";
    const busy = new Set(await busyTaskSlots(assigneeId, d));
    const t = TASK_SLOTS.find((x) => (k > 0 || x >= hm) && x > past && !busy.has(x));
    if (t) return { date: d, hm: t };
  }
  return null;
}

/** Vazifa formasi uchun: tanlangan xodim va kunda band vaqtlar (ro'yxatda ko'rsatilmaydi). Boshqa xodimniki — menejerga. */
export async function taskBusySlotsAction(assigneeId: string | null, date: string): Promise<string[]> {
  const s = await requireAction("crm", "task");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const who = assigneeId && assigneeId !== s.userId && canDo(s, "crm", "manage") ? assigneeId : s.userId;
  return busyTaskSlots(who, date);
}

export async function addTaskAction(customerId: string, input: { kind: string; text: string; due: string; assigneeId?: string | null; dealId?: string | null }): Promise<ActionState> {
  const s = await requireAction("crm", "task");
  const kind = (TASK_KINDS as readonly string[]).includes(input.kind) ? input.kind : "CALL";
  const text = input.text.trim();
  if (!text) return { error: "Vazifani yozing", field: "text" };
  if (text.length > 1000) return { error: "Vazifa matni juda uzun", field: "text" };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input.due)) return { error: "Muddatni tanlang", field: "due" };
  const dueAt = new Date(`${input.due}:00+05:00`);
  if (Number.isNaN(dueAt.getTime())) return { error: "Muddat noto'g'ri", field: "due" };
  let assigneeId = s.userId;
  if (input.assigneeId && input.assigneeId !== s.userId) {
    if (!canDo(s, "crm", "manage")) return { error: "Boshqa xodimga vazifani faqat CRM menejeri qo'yadi" };
    const u = await db.user.findFirst({ where: { id: input.assigneeId, isActive: true }, select: { id: true } });
    if (!u) return { error: "Xodim topilmadi" };
    assigneeId = u.id;
  }
  if (!(await live(s, customerId))) return { error: "Mijoz topilmadi" };
  const dealId = await dealOf(customerId, input.dealId);
  if (dealId === false) return { error: "Sdelka topilmadi" };
  // Bir slotda bitta vazifa: tanlangan vaqt band bo'lsa (yoki o'tib ketgan) — keyingi bo'sh vaqtga suriladi, rad etilmaydi
  const want = { date: input.due.slice(0, 10), hm: slotOf(dueAt) };
  const got = await freeTaskDue(assigneeId, want.date, want.hm);
  if (!got) return { error: "Keyingi 2 haftada bo'sh vaqt yo'q — eski vazifalarni yoping", field: "due" };
  const moved = got.date !== want.date || got.hm !== want.hm;
  const due = moved ? new Date(`${got.date}T${got.hm}:00+05:00`) : dueAt;
  const t = await db.crmTask.create({ data: { customerId, kind, text, dueAt: due, assigneeId, createdById: s.userId, dealId } });
  await audit(db, s.userId, "CREATE", "CrmTask", t.id, undefined, t);
  if (assigneeId !== s.userId) {
    const { notifyUsers } = await import("@/lib/notify");
    const c = await db.customer.findUnique({ where: { id: customerId }, select: { name: true } });
    await notifyUsers([assigneeId], { type: "CRM_TASK", title: "Sizga yangi vazifa", body: `${c?.name ?? ""} — ${text}`, link: { key: "crm-client", id: customerId } }).catch(() => {});
  }
  refresh(customerId, dealId);
  if (moved) return { ok: true, note: `${input.due.slice(11)} band edi — vazifa ${got.date !== want.date ? `${fullIso(got.date)} ` : ""}${got.hm} ga qo'yildi` };
  return { ok: true, note: `Vazifa qo'yildi — ${got.hm}` };
}

/** Bajarildi — natija bilan (shartli: ikki marta bosilsa ham bitta) */
export async function doneTaskAction(taskId: string, result: string): Promise<ActionState> {
  const s = await requireAction("crm", "task");
  const t = await db.crmTask.findUnique({ where: { id: taskId }, select: { customerId: true, assigneeId: true, dealId: true } });
  if (!t) return { error: "Vazifa topilmadi" };
  if (t.assigneeId !== s.userId && !canDo(s, "crm", "manage")) return { error: "Bu vazifa sizga qo'yilmagan" };
  const r = await db.crmTask.updateMany({
    where: { id: taskId, doneAt: null, cancelledAt: null },
    data: { doneAt: new Date(), doneById: s.userId, result: result.trim().slice(0, 2000) || null },
  });
  if (r.count === 0) return { error: "Vazifa allaqachon yopilgan" };
  await audit(db, s.userId, "STATUS_CHANGE", "CrmTask", taskId, { doneAt: null }, { doneAt: new Date(), result: result.trim() || null });
  refresh(t.customerId, t.dealId);
  return { ok: true, note: "Bajarildi" };
}

export async function cancelTaskAction(taskId: string): Promise<ActionState> {
  const s = await requireAction("crm", "task");
  const t = await db.crmTask.findUnique({ where: { id: taskId }, select: { customerId: true, assigneeId: true, createdById: true, dealId: true } });
  if (!t) return { error: "Vazifa topilmadi" };
  if (![t.assigneeId, t.createdById].includes(s.userId) && !canDo(s, "crm", "manage")) return { error: "Bu vazifani bekor qila olmaysiz" };
  const r = await db.crmTask.updateMany({ where: { id: taskId, doneAt: null, cancelledAt: null }, data: { cancelledAt: new Date() } });
  if (r.count === 0) return { error: "Vazifa allaqachon yopilgan" };
  await audit(db, s.userId, "STATUS_CHANGE", "CrmTask", taskId, { cancelledAt: null }, { cancelledAt: new Date() });
  refresh(t.customerId, t.dealId);
  return { ok: true, note: "Bekor qilindi" };
}

/** Belgini qo'yish / olish */
export async function setTagAction(customerId: string, optionId: string, on: boolean): Promise<ActionState> {
  const s = await requireAction("crm", "tags");
  const opt = await db.crmOption.findFirst({ where: { id: optionId, kind: "TAG" }, select: { id: true, label: true, isActive: true } });
  if (!opt) return { error: "Belgi topilmadi" };
  if (!(await live(s, customerId))) return { error: "Mijoz topilmadi" };
  if (on) {
    if (!opt.isActive) return { error: "Bu belgi nofaol" };
    await db.crmClientTag.upsert({ where: { customerId_optionId: { customerId, optionId } }, create: { customerId, optionId }, update: {} });
  } else {
    await db.crmClientTag.deleteMany({ where: { customerId, optionId } });
  }
  await audit(db, s.userId, "UPDATE", "Customer", customerId, { tags: on ? null : opt.label }, { tags: on ? opt.label : null });
  refresh(customerId);
  return { ok: true };
}

export async function blockClientAction(customerId: string, reason: string): Promise<ActionState> {
  const s = await requireAction("crm", "block");
  const why = reason.trim();
  if (why.length < 3) return { error: "Blok sababini yozing", field: "reason" };
  const r = await db.customer.updateMany({
    where: { id: customerId, isInternal: false, crmBlockedAt: null },
    data: { crmBlockedAt: new Date(), crmBlockReason: why.slice(0, 500), crmBlockedById: s.userId },
  });
  if (r.count === 0) return { error: "Mijoz topilmadi yoki allaqachon blokda" };
  await audit(db, s.userId, "STATUS_CHANGE", "Customer", customerId, { crmBlockedAt: null }, { crmBlockedAt: new Date(), crmBlockReason: why });
  refresh(customerId);
  revalidatePath("/crm/mijozlar");
  return { ok: true, note: "Blokka qo'yildi" };
}

export async function unblockClientAction(customerId: string): Promise<ActionState> {
  const s = await requireAction("crm", "block");
  const before = await db.customer.findUnique({ where: { id: customerId }, select: { crmBlockedAt: true, crmBlockReason: true } });
  const r = await db.customer.updateMany({ where: { id: customerId, crmBlockedAt: { not: null } }, data: { crmBlockedAt: null, crmBlockReason: null, crmBlockedById: null } });
  if (r.count === 0) return { error: "Mijoz blokda emas" };
  await audit(db, s.userId, "STATUS_CHANGE", "Customer", customerId, before, { crmBlockedAt: null, crmBlockReason: null });
  refresh(customerId);
  revalidatePath("/crm/mijozlar");
  return { ok: true, note: "Blokdan chiqarildi" };
}

/**
 * Saqlanmagan raqamni mijoz qilib saqlash (Bugun → «Saqlanmagan raqamlar»): avtomatik ochilgan lid bo'lsa — nomi
 * yangilanadi, bo'lmasa yangi mijoz ochiladi; «Saqlangan» belgisi qo'yiladi, shu raqamning qo'ng'iroqlari bog'lanadi.
 */
export async function saveUnsavedAction(input: { phone: string; customerId: string | null; name: string }): Promise<ActionState & { id?: string }> {
  const s = await requireAction("crm", "client");
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2) return { error: "Nomini yozing", field: "name" };
  const { normalizePhone } = await import("@/lib/phone");
  const { SAVED_TAG_ID } = await import("@/lib/crm/unsaved");
  const phone = normalizePhone(input.phone) ?? input.phone;
  let id = input.customerId;
  if (id && !(await canSeeClient(s, id))) return { error: "Mijoz topilmadi" };
  if (id) {
    const before = await db.customer.findFirst({ where: { id, isInternal: false }, select: { name: true } });
    if (!before) return { error: "Mijoz topilmadi" };
    const { findSameNameCustomer } = await import("@/lib/customer-name");
    if (await findSameNameCustomer(name, id)) return { error: `«${name}» nomli mijoz bor — boshqacha yozing`, field: "name" };
    await db.customer.update({ where: { id }, data: { name: name.slice(0, 200) } });
    await audit(db, s.userId, "UPDATE", "Customer", id, { name: before.name }, { name });
  } else {
    const { findDuplicates } = await import("@/lib/crm/clients");
    const dup = (await findDuplicates({ phone }))[0];
    if (dup) id = dup.id;
    else {
      const { createClient } = await import("@/lib/crm/import/apply");
      const { defaultCreditLimit } = await import("@/lib/finance");
      id = await createClient(
        { key: "", name: name.slice(0, 200), inn: null, phone, rawPhone: input.phone, contactPerson: null, region: null, district: null,
          objectType: null, foremanName: null, foremanPhone: null, clientType: null, source: null, ownerId: null, link: null, note: null },
        { ownerId: s.userId, crmNote: "Saqlanmagan raqamdan saqlandi" }, await defaultCreditLimit(), s.userId,
      );
    }
  }
  const tag = await db.crmOption.findFirst({ where: { id: SAVED_TAG_ID, kind: "TAG" }, select: { id: true } });
  if (tag) await db.crmClientTag.upsert({ where: { customerId_optionId: { customerId: id, optionId: tag.id } }, create: { customerId: id, optionId: tag.id }, update: {} });
  const tail = phone.replace(/\D/g, "").slice(-9);
  if (tail.length === 9) await db.crmCall.updateMany({ where: { customerId: null, phone: { endsWith: tail } }, data: { customerId: id } });
  revalidatePath("/crm");
  revalidatePath(`/crm/mijozlar/${id}`);
  return { ok: true, note: "Saqlandi", id };
}

/** Kartada ustiga bosib to'ldiriladigan maydonlar */
const CORE_FIELDS = ["phone", "contactPerson", "inn"] as const;
const CRM_FIELDS = ["region", "district", "objectType", "link", "crmNote", "sourceId", "clientTypeId", "ownerId"] as const;
export type InlineField = (typeof CORE_FIELDS)[number] | (typeof CRM_FIELDS)[number];

/**
 * Mijoz kartasidagi bitta maydonni joyida saqlash (ustiga bosib to'ldirish). Asosiy maydonlar (telefon, ism, STIR) —
 * ERP mijoz kartasi qoidasi bilan (`saveCustomerLib`: STIR tekshiruvi, audit); qolganlari CRM maydoni sifatida auditga yoziladi.
 * Telefon boshqa mijozda bo'lsa — `force` bilan tasdiqlanmaguncha saqlanmaydi.
 */
export async function updateClientFieldAction(customerId: string, field: InlineField, raw: string, force = false): Promise<ActionState & { dup?: boolean }> {
  const s = await requireAction("crm", "client");
  const { normalizePhone } = await import("@/lib/phone");
  const { findDuplicates } = await import("@/lib/crm/clients");
  if (!(await canSeeClient(s, customerId))) return { error: "Mijoz topilmadi" };
  const cur = await db.customer.findFirst({ where: { id: customerId, isInternal: false } });
  if (!cur) return { error: "Mijoz topilmadi" };
  const value = raw.trim() ? raw.trim().slice(0, field === "crmNote" ? 4000 : 300) : null;

  if ((CORE_FIELDS as readonly string[]).includes(field)) {
    let phone = cur.phone, inn = cur.inn, contactPerson = cur.contactPerson;
    if (field === "phone") {
      phone = value ? normalizePhone(value) : null;
      if (value && !phone) return { error: "Telefon raqami noto'g'ri — +998 XX XXX XX XX" };
      if (phone && !force) {
        const dups = await findDuplicates({ phone, excludeId: customerId });
        if (dups.length) return { error: `Bu raqam boshqa mijozda bor: ${dups.map((x) => x.name).join(", ")}`, dup: true };
      }
    } else if (field === "inn") {
      inn = value ? value.replace(/\D/g, "") : null;
      if (inn) {
        const byInn = (await findDuplicates({ inn, excludeId: customerId })).find((x) => x.by === "inn");
        if (byInn) return { error: `Bu STIR bilan mijoz bor: ${byInn.name}` };
      }
    } else contactPerson = value;
    const { saveCustomerLib } = await import("@/lib/customer-admin");
    const r = await saveCustomerLib(customerId, {
      name: cur.name, inn, phone, contactPerson, address: cur.address, isActive: cur.isActive, creditLimit: Number(cur.creditLimit),
    }, { userId: s.userId, role: s.role }, String(cur.creditLimit));
    if (!r.ok) return { error: r.error };
    if (!cur.crmAt) await db.customer.update({ where: { id: customerId }, data: { crmAt: new Date() } });
  } else if ((CRM_FIELDS as readonly string[]).includes(field)) {
    if (field === "link" && value && !/^https?:\/\//i.test(value)) return { error: "Havola http:// yoki https:// bilan boshlansin" };
    if (field === "sourceId") {
      if (!value || !(await db.crmOption.findFirst({ where: { id: value, kind: "SOURCE" }, select: { id: true } }))) return { error: "Manbani tanlang" };
    }
    if (field === "clientTypeId" && value && !(await db.crmOption.findFirst({ where: { id: value, kind: "CLIENT_TYPE" }, select: { id: true } }))) return { error: "Mijoz turi noto'g'ri" };
    if (field === "ownerId") {
      if (!canDo(s, "crm", "manage")) return { error: "Mas'ulni faqat CRM menejeri almashtiradi" };
      if (value && !(await db.user.findFirst({ where: { id: value, isActive: true }, select: { id: true } }))) return { error: "Xodim topilmadi" };
    }
    const data = { [field]: value, ...(cur.crmAt ? {} : { crmAt: new Date() }) };
    await db.$transaction(async (tx) => {
      await tx.customer.update({ where: { id: customerId }, data });
      await audit(tx, s.userId, "UPDATE", "CustomerCrm", customerId, { [field]: cur[field] }, { [field]: value, via: "karta" });
    });
  } else return { error: "Maydon noto'g'ri" };

  const { syncCustomerLater } = await import("@/lib/eco/customers");
  syncCustomerLater(customerId);
  revalidatePath(`/crm/mijozlar/${customerId}`);
  revalidatePath("/crm/mijozlar");
  return { ok: true, note: "Saqlandi" };
}

/**
 * Qo'shimcha kontaktlar (zavodning boshqa xodimlari): nomi + raqami. Ro'yxat butunligicha almashtiriladi (tartib — kiritilgan
 * tartibda); oldingi va yangi holat auditga yoziladi.
 */
export async function saveExtraPhonesAction(customerId: string, rows: { name: string; phone: string }[]): Promise<ActionState> {
  const s = await requireAction("crm", "client");
  if (!(await live(s, customerId))) return { error: "Mijoz topilmadi" };
  const list = rows.map((r) => ({ name: r.name.trim(), phone: r.phone.trim() })).filter((r) => r.name || r.phone);
  if (list.length > 30) return { error: "Ko'pi bilan 30 ta qo'shimcha raqam" };
  const data: { name: string; phone: string; phoneNorm: string; sort: number }[] = [];
  for (const [i, r] of list.entries()) {
    if (!r.phone) return { error: `${i + 1}-qator: raqamni yozing` };
    if (!r.name) return { error: `${i + 1}-qator: kimning raqami — nomini yozing (masalan «Ta'minotchi Alisher»)` };
    if (r.name.length > 120) return { error: `${i + 1}-qator: nom juda uzun` };
    const norm = normalizePhone(r.phone);
    if (!norm) return { error: `${i + 1}-qator: raqam noto'g'ri — +998 90 123 45 67 ko'rinishida yozing` };
    if (data.some((x) => x.phoneNorm === norm)) return { error: `${i + 1}-qator: bu raqam ro'yxatda bor` };
    data.push({ name: r.name, phone: norm, phoneNorm: norm, sort: i });
  }
  await db.$transaction(async (tx) => {
    const before = await tx.customerPhone.findMany({ where: { customerId }, orderBy: { sort: "asc" }, select: { name: true, phone: true } });
    await tx.customerPhone.deleteMany({ where: { customerId } });
    if (data.length) await tx.customerPhone.createMany({ data: data.map((d) => ({ ...d, customerId })) });
    await audit(tx, s.userId, "UPDATE", "CustomerPhone", customerId, { raqamlar: before }, { raqamlar: data.map((d) => ({ name: d.name, phone: d.phone })) });
  });
  refresh(customerId);
  return { ok: true, note: data.length ? `${data.length} ta qo'shimcha raqam saqlandi` : "Qo'shimcha raqamlar tozalandi" };
}
