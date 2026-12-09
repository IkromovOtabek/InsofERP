"use server";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import type { ActionState } from "@/lib/action";
import { findDuplicates } from "@/lib/crm/clients";
import { callScope, canSeeClient, claimClient, crmOwnOnly } from "@/lib/crm/scope";
import { noteCallIntent } from "@/lib/pbx/attribution";

/** «Men olaman»: navbatdagi raqam (shu raqamning barcha ochiq qo'ng'iroqlari) operatorga biriktiriladi. Boshqasi olgan bo'lsa — rad */
export async function takeCallAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("crm", "calls");
  if (!ids.length) return { error: "Qo'ng'iroq tanlanmagan" };
  const r = await db.crmCall.updateMany({
    where: { id: { in: ids }, direction: "MISSED", handledAt: null, OR: [{ takenById: null }, { takenById: s.userId }], AND: [callScope(s)] },
    data: { takenById: s.userId, takenAt: new Date() },
  });
  if (r.count === 0) return { error: "Bu qo'ng'iroqni boshqa operator olgan yoki u hal bo'lgan" };
  // Mas'ulsiz lid — olgan operatorga biriktiriladi (faqat o'z mijozlarini ko'radigan xodimda)
  const custs = await db.crmCall.findMany({ where: { id: { in: ids }, customerId: { not: null } }, distinct: ["customerId"], select: { customerId: true } });
  for (const c of custs) await claimClient(s, c.customerId);
  await audit(db, s.userId, "UPDATE", "CrmCall", ids[0], undefined, { take: ids.length });
  revalidatePath("/crm/callcenter");
  return { ok: true, note: "Sizga biriktirildi" };
}

/** Qo'lda «Hal qilindi» (masalan, raqam xato yoki boshqa kanal orqali gaplashildi) */
export async function handleCallAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("crm", "calls");
  if (!ids.length) return { error: "Qo'ng'iroq tanlanmagan" };
  const r = await db.crmCall.updateMany({
    where: { id: { in: ids }, direction: "MISSED", handledAt: null, AND: [callScope(s)] },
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
  const seen = cust ? await canSeeClient(s, cust.id) : true;
  try {
    await noteCallIntent(s.userId, phone, "OUT");
    if (cust && seen) await claimClient(s, cust.id);
    await callNow(me.pbxExt, phone, seen ? cust?.name : undefined);
    return { ok: true, note: `Telefoningiz (${me.pbxExt}) jiringlaydi — ko'taring, keyin ${cust && seen ? cust.name : "raqam"}ga ulanadi` };
  } catch (e) {
    return { error: e instanceof PbxError ? e.message : "Qo'ng'iroq boshlanmadi" };
  }
}

/** Kiritilgan raqam bazada bormi (terish panelida oldindan ko'rsatish) */
export async function lookupPhoneAction(raw: string): Promise<{ id: string; name: string } | null> {
  const s = await requireAction("crm", "calls");
  const phone = normalizePhone(raw);
  if (!phone) return null;
  const d = (await findDuplicates({ phone }))[0];
  return d && (await canSeeClient(s, d.id)) ? { id: d.id, name: d.name } : null;
}

export type WrapResult = { id: string; label: string; group: string; nextRule: string; defaultDays: number | null };
export type WrapData = {
  customer: {
    id: string; name: string; status: string | null; blocked: string | null;
    owner: string | null; region: string | null; contactPerson: string | null; next: string | null; lastNote: string | null; lastAt: string | null; orders: number;
  } | null;
  results: WrapResult[]; canClient: boolean; canTask: boolean;
};

/** Qo'ng'iroqdan keyingi «Natijani saqlash» oynasi uchun: raqam bo'yicha mijoz va natijalar ro'yxati */
export async function callWrapData(raw: string): Promise<WrapData> {
  const s = await requireAction("crm", "calls");
  const phone = normalizePhone(raw);
  const [dup, results] = await Promise.all([
    phone ? findDuplicates({ phone }).then((d) => d.find((x) => x.inCrm) ?? d[0] ?? null) : null,
    db.crmResult.findMany({ where: { isActive: true }, orderBy: [{ sort: "asc" }], select: { id: true, label: true, group: true, nextRule: true, defaultDays: true } }),
  ]);
  // Kiruvchi/chiquvchi oyna uchun mijozning asosiy ma'lumotlari (blokdagi mijoz ham to'liq ko'rinadi)
  // Boshqa xodimning mijozi (faqat o'z mijozlarini ko'radigan xodimga) — ma'lumoti ko'rsatilmaydi
  if (dup && !(await canSeeClient(s, dup.id))) {
    const { canDo } = await import("@/lib/permissions");
    return {
      customer: { id: dup.id, name: "Boshqa xodimning mijozi", status: null, blocked: null, owner: null, region: null, contactPerson: null, next: null, lastNote: null, lastAt: null, orders: 0 },
      results, canClient: canDo(s, "crm", "client"), canTask: canDo(s, "crm", "task"),
    };
  }
  const cust = dup ? await db.customer.findUnique({
    where: { id: dup.id },
    select: {
      id: true, name: true, crmStatus: true, crmBlockedAt: true, crmBlockReason: true, region: true, contactPerson: true, nextContactAt: true,
      owner: { select: { fullName: true } },
      crmContacts: { where: { cancelledAt: null }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 1, select: { date: true, note: true, result: { select: { label: true } } } },
      _count: { select: { orders: { where: { kind: "SALE", status: { not: "CANCELLED" } } } } },
    },
  }) : null;
  const { canDo } = await import("@/lib/permissions");
  const dmy = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10).split("-").reverse().join(".") : null);
  const lc = cust?.crmContacts[0];
  return {
    customer: cust ? {
      id: cust.id, name: cust.name, status: cust.crmStatus, blocked: cust.crmBlockedAt ? cust.crmBlockReason || "sababi yozilmagan" : null,
      owner: cust.owner?.fullName ?? null, region: cust.region, contactPerson: cust.contactPerson, next: dmy(cust.nextContactAt),
      lastNote: lc ? [lc.result?.label, lc.note].filter(Boolean).join(" — ") || null : null, lastAt: dmy(lc?.date), orders: cust._count.orders,
    } : null,
    results, canClient: canDo(s, "crm", "client"), canTask: canDo(s, "crm", "task"),
  };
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
  if (!(await canSeeClient(s, customerId))) return { error: "Bu mijoz boshqa xodimga biriktirilgan" };
  await claimClient(s, customerId);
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
    where: { phone, state: "ENDED", talkSec: { gt: 0 }, startedAt: { gte: new Date(Date.now() - 15 * 60_000) }, AND: [callScope(s)] },
    orderBy: { startedAt: "desc" }, select: { uuid: true, talkSec: true },
  });
  return c;
}

export type DialHit = { phone: string; name: string | null; customerId: string | null; last: string | null; blocked: boolean };

/**
 * Klaviaturada terish paytida takliflar (Samsung telefonidagi kabi): raqam qismi yoki ism bo'yicha — bazadagi mijozlar
 * va qo'ng'iroqlar jurnalidagi raqamlar (saqlanmaganlari ham). Ko'pi bilan 6 ta.
 */
export async function dialSearchAction(q: string, limit = 6): Promise<DialHit[]> {
  const max = Math.min(Math.max(1, limit), 20);
  const s = await requireAction("crm", "calls");
  // Faqat o'z mijozlarini ko'radigan xodim: o'zi mas'ul yoki mas'ulsiz mijozlar, o'z qo'ng'iroqlari
  const own = crmOwnOnly(s) ? s.userId : null;
  const raw = q.trim();
  const d = raw.replace(/\D/g, "");
  if (d.length < 3 && raw.length < 2) return [];
  const hits: DialHit[] = [];
  const seen = new Set<string>();
  const key = (p: string) => p.replace(/\D/g, "").slice(-9);
  if (d.length >= 3 || raw.length >= 2) {
    const rows: { id: string; name: string; phone: string | null; blocked: Date | null }[] = d.length >= 3
      ? await db.$queryRaw`SELECT id, name, phone, "crmBlockedAt" AS blocked FROM "Customer"
          WHERE "isInternal" = false AND "isActive" = true AND regexp_replace(coalesce(phone, ''), '\D', '', 'g') LIKE ${`%${d}%`}
            AND (${own}::text IS NULL OR "ownerId" IS NULL OR "ownerId" = ${own})
          ORDER BY "crmAt" DESC NULLS LAST LIMIT ${max}`
      : await db.customer.findMany({
          where: { isInternal: false, isActive: true, phone: { not: null }, name: { contains: raw, mode: "insensitive" }, ...(own ? { OR: [{ ownerId: own }, { ownerId: null }] } : {}) },
          orderBy: { crmAt: { sort: "desc", nulls: "last" } }, take: max, select: { id: true, name: true, phone: true, crmBlockedAt: true },
        }).then((r) => r.map((x) => ({ id: x.id, name: x.name, phone: x.phone, blocked: x.crmBlockedAt })));
    for (const r of rows) {
      if (!r.phone || seen.has(key(r.phone))) continue;
      seen.add(key(r.phone));
      hits.push({ phone: r.phone, name: r.name, customerId: r.id, last: null, blocked: !!r.blocked });
    }
  }
  if (d.length >= 3 && hits.length < max) {
    const calls = await db.crmCall.findMany({
      where: { phone: { contains: d.length > 9 ? d.slice(-9) : d }, direction: { not: "INTERNAL" }, AND: [callScope(s)] },
      orderBy: { startedAt: "desc" }, take: 30, select: { phone: true, startedAt: true, customer: { select: { id: true, name: true, crmBlockedAt: true } } },
    });
    for (const c of calls) {
      if (!c.phone || seen.has(key(c.phone))) continue;
      seen.add(key(c.phone));
      const t = new Date(c.startedAt.getTime() + 5 * 3_600_000);
      hits.push({ phone: c.phone, name: c.customer?.name ?? null, customerId: c.customer?.id ?? null, blocked: !!c.customer?.crmBlockedAt,
        last: `${String(t.getUTCDate()).padStart(2, "0")}.${String(t.getUTCMonth() + 1).padStart(2, "0")} ${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")}` });
      if (hits.length >= max) break;
    }
  }
  return hits.slice(0, max);
}

/** AI tahlilini qayta ishga tushirish (xato bo'lsa yoki yozuv kech chiqqan bo'lsa) — CRM menejeri; vazifa takror ochilmaydi */
export async function reanalyzeCallAction(id: string): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const { callAiReady, processCall } = await import("@/lib/crm/call-ai");
  if (!callAiReady()) return { error: "AI tahlil sozlanmagan (CRM → Sozlamalar → Telefoniya)" };
  const r = await processCall(id, { force: true, byUserId: s.userId });
  revalidatePath(`/crm/callcenter/${id}`);
  return r.ok ? { ok: true, note: "Tahlil yangilandi" } : { error: r.error ?? "Tahlil bo'lmadi" };
}
