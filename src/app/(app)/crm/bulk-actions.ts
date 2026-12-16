"use server";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import type { ActionState } from "@/lib/action";
import { isClosedKind } from "@/lib/crm/deals";
import { crmOwnOnly } from "@/lib/crm/scope";
import { TaskSlots } from "@/lib/crm/task-slot";
import type { Prisma } from "@/generated/prisma";

/** Faqat o'z mijozlarini ko'radigan xodim: o'zi mas'ul yoki mas'ulsiz mijozlar va ularning sdelkalari (`lib/crm/scope.ts`) */
const ownClients = (s: { userId: string }): Prisma.CustomerWhereInput => ({ OR: [{ ownerId: s.userId }, { ownerId: null }] });
const dealScope = (s: Parameters<typeof crmOwnOnly>[0]): Prisma.CrmDealWhereInput =>
  crmOwnOnly(s) ? { OR: [{ ownerId: s.userId }, { customer: ownClients(s) }] } : {};

/**
 * Ommaviy amallar (amoCRM kabi: belgilab → pastki paneldan amal): bir nechta sdelka yoki mijozga vazifa qo'yish,
 * sdelkalarni bosqichga o'tkazish / yopish, mas'ulni almashtirish. Hammasi bitta tranzaksiyada, har yozuv auditga.
 */

const MAX = 500;
const TASK_KINDS = ["CALL", "MEETING", "REMIND", "OTHER"];

export type BulkTaskInput = { kind: string; text: string; due: string; assigneeId?: string | null; useOwner?: boolean };

/**
 * Tanlangan sdelkalar (`dealIds`) yoki mijozlarga (`customerIds`) bir xil vazifa. `useOwner` — har biriga o'z mas'uli
 * (sdelka/mijoz egasi; bo'lmasa — men); aks holda `assigneeId` (boshqa xodim — faqat menejer) yoki men.
 */
export async function bulkTaskAction(target: { dealIds?: string[]; customerIds?: string[] }, input: BulkTaskInput): Promise<ActionState> {
  const s = await requireAction("crm", "task");
  const manager = canDo(s, "crm", "manage");
  const kind = TASK_KINDS.includes(input.kind) ? input.kind : "CALL";
  const text = input.text.trim();
  if (!text) return { error: "Vazifani yozing", field: "text" };
  if (text.length > 1000) return { error: "Vazifa matni juda uzun", field: "text" };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input.due)) return { error: "Muddatni tanlang", field: "due" };
  const dueAt = new Date(`${input.due}:00+05:00`);
  if (Number.isNaN(dueAt.getTime())) return { error: "Muddat noto'g'ri", field: "due" };
  if ((input.useOwner || (input.assigneeId && input.assigneeId !== s.userId)) && !manager) return { error: "Boshqa xodimga vazifani faqat CRM menejeri qo'yadi" };
  if (input.assigneeId && !input.useOwner && !(await db.user.findFirst({ where: { id: input.assigneeId, isActive: true }, select: { id: true } }))) return { error: "Xodim topilmadi" };

  const rows: { customerId: string; dealId: string | null; assigneeId: string }[] = [];
  if (target.dealIds?.length) {
    const deals = await db.crmDeal.findMany({ where: { id: { in: [...new Set(target.dealIds)].slice(0, MAX) }, ...dealScope(s) }, select: { id: true, customerId: true, ownerId: true } });
    for (const d of deals) rows.push({ customerId: d.customerId, dealId: d.id, assigneeId: input.useOwner ? d.ownerId ?? s.userId : input.assigneeId || s.userId });
  } else if (target.customerIds?.length) {
    const cs = await db.customer.findMany({ where: { id: { in: [...new Set(target.customerIds)].slice(0, MAX) }, isInternal: false, ...(crmOwnOnly(s) ? ownClients(s) : {}) }, select: { id: true, ownerId: true } });
    for (const c of cs) rows.push({ customerId: c.id, dealId: null, assigneeId: input.useOwner ? c.ownerId ?? s.userId : input.assigneeId || s.userId });
  }
  if (!rows.length) return { error: "Hech narsa tanlanmagan" };
  // Mas'ul o'chirilgan (nofaol) bo'lsa — vazifa menga
  const active = new Set((await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.assigneeId))] }, isActive: true }, select: { id: true } })).map((u) => u.id));
  for (const r of rows) if (!active.has(r.assigneeId)) r.assigneeId = s.userId;

  await db.$transaction(async (tx) => {
    // Bitta xodimga ko'p vazifa — hammasi bir vaqtga emas: tanlangan vaqtdan keyingi bo'sh 5 daqiqalik vaqtlarga, kun to'lsa —
    // keyingi ish kuniga (`task-slot.ts`, mijoz kartasidagi vazifa bilan bir xil)
    const slots = new TaskSlots(tx);
    for (const r of rows) {
      const t = await tx.crmTask.create({ data: { ...r, kind, text, dueAt: await slots.pick(r.assigneeId, dueAt), createdById: s.userId } });
      await audit(tx, s.userId, "CREATE", "CrmTask", t.id, undefined, { ...t, ommaviy: rows.length });
    }
  });
  const others = [...new Set(rows.map((r) => r.assigneeId))].filter((u) => u !== s.userId);
  if (others.length) {
    const { notifyUsers } = await import("@/lib/notify");
    for (const u of others) {
      const n = rows.filter((r) => r.assigneeId === u).length;
      await notifyUsers([u], { type: "CRM_TASK", title: `Sizga ${n} ta yangi vazifa`, body: text, link: { key: "crm-tasks", id: "" } }).catch(() => {});
    }
  }
  revalidatePath("/crm", "layout");
  return { ok: true, note: `${rows.length} ta vazifa qo'yildi` };
}

export type BulkDealOp = { stageId?: string; ownerId?: string | null; close?: "won" | "lost"; reasonId?: string; note?: string };

/** Tanlangan sdelkalar: bosqichga o'tkazish (bir voronka ichida), yopish (rad — sababi bilan), mas'ulni almashtirish (menejer) */
export async function bulkDealsAction(ids: string[], op: BulkDealOp): Promise<ActionState> {
  const s = await requireAction("crm", "deal");
  const deals = await db.crmDeal.findMany({ where: { id: { in: [...new Set(ids)].slice(0, MAX) }, ...dealScope(s) }, select: { id: true, pipelineId: true, stageId: true, ownerId: true, customerId: true } });
  if (!deals.length) return { error: "Sdelka tanlanmagan" };

  if (op.ownerId !== undefined) {
    if (!canDo(s, "crm", "manage")) return { error: "Mas'ulni faqat CRM menejeri almashtiradi" };
    if (op.ownerId && !(await db.user.findFirst({ where: { id: op.ownerId, isActive: true }, select: { id: true } }))) return { error: "Xodim topilmadi" };
    await db.$transaction(async (tx) => {
      await tx.crmDeal.updateMany({ where: { id: { in: deals.map((d) => d.id) } }, data: { ownerId: op.ownerId } });
      for (const d of deals) await audit(tx, s.userId, "UPDATE", "CrmDeal", d.id, { ownerId: d.ownerId }, { ownerId: op.ownerId, ommaviy: deals.length });
    });
    revalidatePath("/crm", "layout");
    return { ok: true, note: `${deals.length} ta sdelkaning mas'uli almashtirildi` };
  }

  // Har voronka uchun maqsad bosqich: aniq bosqich (o'sha voronkadagilarga) yoki WON/LOST
  const pipes = [...new Set(deals.map((d) => d.pipelineId))];
  const stages = await db.crmStage.findMany({ where: { pipelineId: { in: pipes }, isActive: true }, orderBy: { sort: "asc" } });
  const target = (pipelineId: string) => op.close
    ? stages.find((x) => x.pipelineId === pipelineId && x.kind === (op.close === "won" ? "WON" : "LOST"))
    : stages.find((x) => x.pipelineId === pipelineId && x.id === op.stageId);
  if (!op.close && !op.stageId) return { error: "Amal tanlanmagan" };
  if (op.close === "lost") {
    if (!op.reasonId) return { error: "Rad sababini tanlang", field: "reason" };
    if (!(await db.crmOption.findFirst({ where: { id: op.reasonId, kind: "LOSS_REASON" }, select: { id: true } }))) return { error: "Rad sababi topilmadi" };
  }
  const moves = deals.map((d) => ({ d, st: target(d.pipelineId) })).filter((m) => m.st && m.st.id !== m.d.stageId);
  const skipped = deals.length - moves.length;
  if (!moves.length) return { error: op.stageId ? "Tanlangan sdelkalar boshqa voronkada yoki allaqachon shu bosqichda" : "O'zgaradigan sdelka yo'q" };
  let done = 0;
  await db.$transaction(async (tx) => {
    for (const { d, st } of moves) {
      const lost = st!.kind === "LOST";
      const r = await tx.crmDeal.updateMany({
        where: { id: d.id, stageId: d.stageId },
        data: {
          stageId: st!.id, stageChangedAt: new Date(), closedAt: isClosedKind(st!.kind) ? new Date() : null,
          lossReasonId: lost ? op.reasonId! : null, lossNote: lost ? op.note?.trim().slice(0, 1000) || null : null,
        },
      });
      if (r.count) {
        done++;
        await audit(tx, s.userId, "STATUS_CHANGE", "CrmDeal", d.id, { stageId: d.stageId }, { stageId: st!.id, stage: st!.name, lossReasonId: lost ? op.reasonId : null, ommaviy: moves.length });
      }
    }
  });
  revalidatePath("/crm", "layout");
  return { ok: true, note: `${done} ta sdelka o'zgartirildi${skipped ? ` (${skipped} tasi o'tkazib yuborildi — boshqa voronkada yoki o'sha bosqichda)` : ""}` };
}

/** Sdelkalarni butunlay o'chirish (xato/takror ochilgan): vazifa va izohlari mijozda qoladi (dealId bo'shatiladi), har biri auditga. */
export async function bulkDeleteDealsAction(ids: string[]): Promise<ActionState> {
  const s = await requireAction("crm", "deal_delete");
  const list = [...new Set(ids)].slice(0, MAX);
  if (!list.length) return { error: "Hech narsa tanlanmagan" };
  const n = await db.$transaction(async (tx) => {
    const deals = await tx.crmDeal.findMany({ where: { id: { in: list } } });
    for (const d of deals) {
      await tx.crmTask.updateMany({ where: { dealId: d.id }, data: { dealId: null } });
      await tx.crmNote.updateMany({ where: { dealId: d.id }, data: { dealId: null } });
      await tx.crmDeal.delete({ where: { id: d.id } });
      await audit(tx, s.userId, "DELETE", "CrmDeal", d.id, d, undefined);
    }
    return deals.length;
  });
  if (!n) return { error: "Sdelka topilmadi" };
  revalidatePath("/crm", "layout");
  return { ok: true, note: `${n} ta sdelka o'chirildi` };
}
