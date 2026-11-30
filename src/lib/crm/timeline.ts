import { db } from "@/lib/db";
import { orderTotal } from "@/lib/order-total";

/**
 * Mijoz kartasidagi umumiy tarix lentasi (amoCRM kabi): aloqalar, qo'ng'iroqlar (yozuv bilan), izohlar, vazifalar,
 * zayavkalar va o'zgarishlar jurnali (AuditLog) — bitta vaqt o'qida, eng yangisi tepada.
 */

export type FeedKind = "contact" | "call" | "note" | "task" | "order" | "audit";
export type FeedItem = { id: string; kind: FeedKind; at: Date } & (
  | { kind: "contact"; d: { result: { label: string; group: string } | null; channel: string | null; product: string | null; price: number | null; note: string | null; user: string; cancelled: boolean; cancelReason: string | null; cancelledBy: string | null } }
  | { kind: "call"; d: { uuid: string; direction: string; state: string; talkSec: number; user: string | null; ext: string | null } }
  | { kind: "note"; d: { text: string; user: string } }
  | { kind: "task"; d: { kind: string; text: string; dueAt: Date; assignee: string; createdBy: string; doneAt: Date | null; doneBy: string | null; result: string | null; cancelled: boolean } }
  | { kind: "order"; d: { orderNo: string; status: string; total: number } }
  | { kind: "audit"; d: { action: string; entity: string; user: string; fields: string[] } }
);

const FIELD_LABEL: Record<string, string> = {
  name: "Nomi", phone: "Telefon", ownerId: "Mas'ul", crmStatus: "Holat", sourceId: "Manba", clientTypeId: "Mijoz turi", region: "Viloyat",
  district: "Tuman", contactPerson: "Aloqa shaxsi", inn: "STIR", objectType: "Nima qurilmoqda", foremanName: "Prorab", foremanPhone: "Prorab telefoni",
  crmNote: "Izoh", link: "Havola", crmBlockedAt: "Blok", crmBlockReason: "Blok sababi", tags: "Belgilar", creditLimit: "Limit",
  doneAt: "Vazifa bajarildi", result: "Natija", cancelledAt: "Bekor qilindi",
};

/** O'zgarish yozuvidan o'zgargan maydonlar (before ↔ after) */
function changed(before: unknown, after: unknown): string[] {
  const b = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === "object" ? after : {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(a)].filter((k) => !["id", "updatedAt", "createdAt", "ommaviy", "crmStatusManual", "customerId"].includes(k)));
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => FIELD_LABEL[k] ?? k);
}

export async function clientTimeline(customerId: string, limit = 300): Promise<FeedItem[]> {
  const [contacts, calls, notes, tasks, orders] = await Promise.all([
    db.crmContact.findMany({
      where: { customerId }, orderBy: { createdAt: "desc" }, take: limit,
      include: { result: { select: { label: true, group: true } }, channel: { select: { label: true } }, product: { select: { label: true } }, user: { select: { fullName: true } }, cancelledBy: { select: { fullName: true } } },
    }),
    db.crmCall.findMany({ where: { customerId, direction: { not: "INTERNAL" } }, orderBy: { startedAt: "desc" }, take: limit, include: { user: { select: { fullName: true } } } }),
    db.crmNote.findMany({ where: { customerId }, orderBy: { createdAt: "desc" }, take: limit, include: { user: { select: { fullName: true } } } }),
    db.crmTask.findMany({
      where: { customerId }, orderBy: { createdAt: "desc" }, take: limit,
      include: { assignee: { select: { fullName: true } }, createdBy: { select: { fullName: true } }, doneBy: { select: { fullName: true } } },
    }),
    db.order.findMany({
      where: { customerId, kind: "SALE" }, orderBy: { createdAt: "desc" }, take: 50,
      select: { id: true, orderNo: true, status: true, createdAt: true, deliveryFee: true, items: { select: { qtyM3: true, price: true } } },
    }),
  ]);
  const ids = [customerId, ...contacts.map((x) => x.id), ...notes.map((x) => x.id), ...tasks.map((x) => x.id)];
  const audits = await db.auditLog.findMany({
    where: { entityId: { in: ids }, entity: { in: ["Customer", "CrmContact", "CrmNote", "CrmTask", "CrmClientTag"] } },
    orderBy: { createdAt: "desc" }, take: limit, include: { user: { select: { fullName: true } } },
  });

  const feed: FeedItem[] = [
    ...contacts.map((x): FeedItem => ({
      id: x.id, kind: "contact", at: x.createdAt,
      d: {
        result: x.result, channel: x.channel?.label ?? null, product: x.product?.label ?? null, price: x.offeredPrice ? Number(x.offeredPrice) : null,
        note: x.note, user: x.user.fullName, cancelled: !!x.cancelledAt, cancelReason: x.cancelReason, cancelledBy: x.cancelledBy?.fullName ?? null,
      },
    })),
    ...calls.map((x): FeedItem => ({ id: x.id, kind: "call", at: x.startedAt, d: { uuid: x.uuid, direction: x.direction, state: x.state, talkSec: x.talkSec, user: x.user?.fullName ?? null, ext: x.ext } })),
    ...notes.map((x): FeedItem => ({ id: x.id, kind: "note", at: x.createdAt, d: { text: x.text, user: x.user.fullName } })),
    ...tasks.map((x): FeedItem => ({
      id: x.id, kind: "task", at: x.doneAt ?? x.createdAt,
      d: { kind: x.kind, text: x.text, dueAt: x.dueAt, assignee: x.assignee.fullName, createdBy: x.createdBy.fullName, doneAt: x.doneAt, doneBy: x.doneBy?.fullName ?? null, result: x.result, cancelled: !!x.cancelledAt },
    })),
    ...orders.map((x): FeedItem => ({ id: x.id, kind: "order", at: x.createdAt, d: { orderNo: x.orderNo, status: x.status, total: orderTotal(x) } })),
    // Jurnal: aloqa/izoh/vazifa yaratilishi lentada o'zi ko'rinadi — faqat o'zgarishlar (tahrir, holat, belgilar, blok)
    ...audits.filter((a) => !(a.action === "CREATE" && a.entity !== "Customer")).map((a): FeedItem => ({
      id: a.id, kind: "audit", at: a.createdAt, d: { action: a.action, entity: a.entity, user: a.user.fullName, fields: changed(a.before, a.after) },
    })),
  ];
  return feed.sort((x, y) => y.at.getTime() - x.at.getTime()).slice(0, limit);
}

/** Kartaning yuqorisidagi «Rejada» bloki: bajarilmagan, bekor qilinmagan vazifalar (eng yaqini birinchi) */
export async function openTasks(customerId: string) {
  return db.crmTask.findMany({
    where: { customerId, doneAt: null, cancelledAt: null }, orderBy: { dueAt: "asc" }, take: 10,
    include: { assignee: { select: { fullName: true } } },
  });
}
