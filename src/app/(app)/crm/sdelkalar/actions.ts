"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { parseForm, zDec, zOpt, zStr, type ActionState } from "@/lib/action";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isClosedKind } from "@/lib/crm/deals";
import { canSeeClient, crmOwnOnly } from "@/lib/crm/scope";

type Who = Parameters<typeof canSeeClient>[0];
/** Faqat o'z mijozlarini ko'radigan xodim: o'z sdelkasi yoki o'z mijozining sdelkasi */
const dealVisible = async (s: Who, d: { ownerId: string | null; customerId: string }) =>
  !crmOwnOnly(s) || d.ownerId === s.userId || (await canSeeClient(s, d.customerId));

/**
 * Sdelkalar: ochish, tahrirlash, bosqichga surish, yopish (Muvaffaqiyatli / Rad — sababi bilan). O'chirish yo'q.
 * Bosqich o'zgarishi shartli `updateMany` (eski bosqich bo'yicha) — ikki kishi bir vaqtda sursa, ikkinchisiga xabar.
 */

const refresh = (id?: string, customerId?: string) => {
  revalidatePath("/crm/sdelkalar"); revalidatePath("/crm");
  if (id) revalidatePath(`/crm/sdelkalar/${id}`);
  if (customerId) revalidatePath(`/crm/mijozlar/${customerId}`);
};

const schema = z.object({
  customerId: zStr("Mijozni tanlang"),
  name: zOpt,
  pipelineId: zStr("Voronkani tanlang"),
  stageId: zOpt,
  amount: z.preprocess((v) => (v == null || v === "" ? "0" : v), zDec(0)),
  ownerId: zOpt,
  productId: zOpt,
  quantity: z.preprocess((v) => (v == null || v === "" ? undefined : v), zDec(0).optional()).transform((v) => v ?? null),
  objectType: zOpt,
  objectPlace: zOpt,
  sourceId: zOpt,
  note: zOpt,
});

/** Tanlangan ro'yxat qiymati shu turdagi bo'lsin */
async function optionOk(id: string | null, kind: "PRODUCT" | "SOURCE" | "LOSS_REASON") {
  if (!id) return true;
  return !!(await db.crmOption.findFirst({ where: { id, kind }, select: { id: true } }));
}

async function check(d: z.infer<typeof schema>, s: Who, manager: boolean) {
  const customer = await db.customer.findFirst({ where: { id: d.customerId, isInternal: false }, select: { id: true, name: true, ownerId: true } });
  if (!customer || !(await canSeeClient(s, customer.id))) return { error: "Mijoz topilmadi" } as const;
  const pipe = await db.crmPipeline.findFirst({ where: { id: d.pipelineId, isActive: true }, include: { stages: { where: { isActive: true }, orderBy: { sort: "asc" } } } });
  if (!pipe) return { error: "Voronka topilmadi" } as const;
  const stage = d.stageId ? pipe.stages.find((x) => x.id === d.stageId) : pipe.stages.find((x) => x.kind === "OPEN") ?? pipe.stages[0];
  if (!stage) return { error: "Bosqichni tanlang" } as const;
  if (!(await optionOk(d.productId, "PRODUCT")) || !(await optionOk(d.sourceId, "SOURCE"))) return { error: "Ro'yxat qiymati topilmadi" } as const;
  let ownerId = d.ownerId ?? s.userId;
  if (ownerId !== s.userId && !manager) ownerId = s.userId;
  if (ownerId !== s.userId && !(await db.user.findFirst({ where: { id: ownerId, isActive: true }, select: { id: true } }))) return { error: "Xodim topilmadi" } as const;
  return { customer, pipe, stage, ownerId } as const;
}

export async function createDealAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "deal");
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const d = r.data;
  const c = await check(d, s, canDo(s, "crm", "manage"));
  if ("error" in c) return { error: c.error };
  if (c.stage.kind === "LOST") return { error: "Yangi sdelkani «Rad etildi» bosqichida ochib bo'lmaydi" };
  const row = await db.crmDeal.create({
    data: {
      customerId: c.customer.id, pipelineId: c.pipe.id, stageId: c.stage.id, name: (d.name ?? c.customer.name).slice(0, 200),
      amount: d.amount, ownerId: c.ownerId, productId: d.productId, quantity: d.quantity, objectType: d.objectType, objectPlace: d.objectPlace,
      sourceId: d.sourceId, note: d.note, createdById: s.userId, closedAt: c.stage.kind === "WON" ? new Date() : null,
    },
  });
  await audit(db, s.userId, "CREATE", "CrmDeal", row.id, undefined, row);
  // CRM'ga kirmagan ERP mijozi — sdelka ochilganda CRM'ga qo'shiladi
  await db.customer.updateMany({ where: { id: c.customer.id, crmAt: null }, data: { crmAt: new Date(), crmStatus: "NEW", ownerId: c.customer.ownerId ?? c.ownerId } });
  refresh(row.id, c.customer.id);
  redirect(`/crm/sdelkalar/${row.id}`);
}

export async function updateDealAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "deal");
  const before = await db.crmDeal.findUnique({ where: { id } });
  if (!before || !(await dealVisible(s, before))) return { error: "Sdelka topilmadi" };
  const manager = canDo(s, "crm", "manage");
  if (before.ownerId && before.ownerId !== s.userId && !manager) return { error: "Bu sdelka boshqa xodimniki — faqat CRM menejeri tahrirlaydi" };
  fd.set("customerId", before.customerId);
  fd.set("pipelineId", before.pipelineId);
  fd.set("stageId", before.stageId);
  if (!manager) fd.set("ownerId", before.ownerId ?? s.userId);
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const d = r.data;
  if (!(await optionOk(d.productId, "PRODUCT")) || !(await optionOk(d.sourceId, "SOURCE"))) return { error: "Ro'yxat qiymati topilmadi" };
  if (d.ownerId && d.ownerId !== before.ownerId && !(await db.user.findFirst({ where: { id: d.ownerId, isActive: true }, select: { id: true } }))) return { error: "Xodim topilmadi" };
  const after = await db.crmDeal.update({
    where: { id },
    data: {
      name: (d.name ?? before.name).slice(0, 200), amount: d.amount, ownerId: d.ownerId ?? before.ownerId, productId: d.productId, quantity: d.quantity,
      objectType: d.objectType, objectPlace: d.objectPlace, sourceId: d.sourceId, note: d.note,
    },
  });
  await audit(db, s.userId, "UPDATE", "CrmDeal", id, before, after);
  refresh(id, before.customerId);
  return { ok: true, note: "Saqlandi" };
}

/**
 * Bosqichga surish (doska yoki karta). `from` — foydalanuvchi ko'rgan bosqich (poyga himoyasi).
 * LOST bosqichga — faqat rad sababi bilan; WON/LOST dan ochiq bosqichga qaytarilsa yopilish ma'lumoti tozalanadi.
 */
export async function moveDealAction(id: string, from: string, to: string, loss?: { reasonId: string; note?: string }): Promise<ActionState> {
  const s = await requireAction("crm", "deal");
  const deal = await db.crmDeal.findUnique({ where: { id }, select: { id: true, customerId: true, pipelineId: true, ownerId: true, stageId: true } });
  if (!deal || !(await dealVisible(s, deal))) return { error: "Sdelka topilmadi" };
  if (from === to) return { ok: true };
  const stage = await db.crmStage.findFirst({ where: { id: to, pipelineId: deal.pipelineId, isActive: true } });
  if (!stage) return { error: "Bosqich topilmadi" };
  if (stage.kind === "LOST") {
    if (!loss?.reasonId) return { error: "Rad sababini tanlang", field: "reason" };
    if (!(await optionOk(loss.reasonId, "LOSS_REASON"))) return { error: "Rad sababi topilmadi" };
  }
  const closed = isClosedKind(stage.kind);
  const r = await db.crmDeal.updateMany({
    where: { id, stageId: from },
    data: {
      stageId: to, stageChangedAt: new Date(), closedAt: closed ? new Date() : null,
      lossReasonId: stage.kind === "LOST" ? loss!.reasonId : null, lossNote: stage.kind === "LOST" ? loss?.note?.trim().slice(0, 1000) || null : null,
    },
  });
  if (r.count === 0) return { error: "Sdelka allaqachon boshqa bosqichga o'tkazilgan — sahifani yangilang" };
  await audit(db, s.userId, "STATUS_CHANGE", "CrmDeal", id, { stageId: from }, { stageId: to, stage: stage.name, lossReasonId: loss?.reasonId ?? null });
  refresh(id, deal.customerId);
  return { ok: true, note: `«${stage.name}» bosqichiga o'tkazildi` };
}

/** Yopish tugmalari: voronkaning WON yoki LOST bosqichiga */
export async function closeDealAction(id: string, won: boolean, reasonId?: string, note?: string): Promise<ActionState> {
  await requireAction("crm", "deal");
  const deal = await db.crmDeal.findUnique({ where: { id }, select: { stageId: true, pipelineId: true } });
  if (!deal) return { error: "Sdelka topilmadi" };
  const target = await db.crmStage.findFirst({ where: { pipelineId: deal.pipelineId, kind: won ? "WON" : "LOST", isActive: true }, orderBy: { sort: "asc" } });
  if (!target) return { error: won ? "Voronkada «Muvaffaqiyatli» bosqichi yo'q" : "Voronkada «Rad etildi» bosqichi yo'q" };
  return moveDealAction(id, deal.stageId, target.id, won ? undefined : { reasonId: reasonId ?? "", note });
}

/** Boshqa voronkaga ko'chirish (birinchi ochiq bosqichiga) */
export async function changePipelineAction(id: string, pipelineId: string): Promise<ActionState> {
  const s = await requireAction("crm", "deal");
  const deal = await db.crmDeal.findUnique({ where: { id }, select: { stageId: true, pipelineId: true, customerId: true, ownerId: true } });
  if (!deal || !(await dealVisible(s, deal))) return { error: "Sdelka topilmadi" };
  if (deal.pipelineId === pipelineId) return { ok: true };
  const stage = await db.crmStage.findFirst({ where: { pipelineId, isActive: true, kind: "OPEN", pipeline: { isActive: true } }, orderBy: { sort: "asc" } });
  if (!stage) return { error: "Voronkada ochiq bosqich yo'q" };
  const r = await db.crmDeal.updateMany({ where: { id, stageId: deal.stageId }, data: { pipelineId, stageId: stage.id, stageChangedAt: new Date(), closedAt: null, lossReasonId: null, lossNote: null } });
  if (r.count === 0) return { error: "Sdelka o'zgargan — sahifani yangilang" };
  await audit(db, s.userId, "UPDATE", "CrmDeal", id, { pipelineId: deal.pipelineId, stageId: deal.stageId }, { pipelineId, stageId: stage.id });
  refresh(id, deal.customerId);
  return { ok: true, note: "Voronka o'zgartirildi" };
}
