import type { CrmStageKind, Prisma } from "@/generated/prisma";
import type { BadgeColor } from "@/components/ui";
import { db } from "@/lib/db";

/**
 * Sotuv CRM sdelkalari (amoCRM «Сделки»): voronka → bosqich → sdelka. Mijoz — `Customer`, bir mijozda bir nechta sdelka.
 * Yopilgan sdelka (WON/LOST) doskada ustun sifatida emas, jami soni bilan ko'rinadi. Hech narsa o'chirilmaydi.
 */

export const STAGE_COLORS: BadgeColor[] = ["slate", "blue", "violet", "amber", "green", "red"];
export const STAGE_KIND_LABEL: Record<CrmStageKind, string> = { UNSORTED: "Saralanmagan", OPEN: "Ishda", WON: "Muvaffaqiyatli", LOST: "Rad etildi" };
export const isClosedKind = (k: CrmStageKind) => k === "WON" || k === "LOST";
export const stageColor = (c: string): BadgeColor => ((STAGE_COLORS as string[]).includes(c) ? (c as BadgeColor) : "slate");

export type PipelineRow = { id: string; name: string; stages: { id: string; name: string; kind: CrmStageKind; color: string; sort: number }[] };

/** Faol voronkalar va ularning faol bosqichlari (tartib bo'yicha) */
export async function pipelines(includeInactive = false): Promise<PipelineRow[]> {
  return db.crmPipeline.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [{ sort: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, stages: { where: includeInactive ? {} : { isActive: true }, orderBy: { sort: "asc" }, select: { id: true, name: true, kind: true, color: true, sort: true } } },
  });
}

/** Voronkadagi birinchi ochiq bosqich (yangi sdelka shu yerga tushadi) */
export const firstOpenStage = (p: PipelineRow) => p.stages.find((s) => s.kind === "OPEN") ?? p.stages.find((s) => s.kind === "UNSORTED") ?? p.stages[0];

export type BoardDeal = {
  id: string; name: string; amount: number; customerId: string; customer: string; owner: string | null;
  stageId: string; days: number; nextTaskAt: Date | null; lateTask: boolean; product: string | null;
  phone: string | null; updatedAt: Date; tags: string[];
};
export type BoardColumn = { id: string; name: string; kind: CrmStageKind; color: string; count: number; sum: number; deals: BoardDeal[] };
export type Board = { columns: BoardColumn[]; closed: { won: { count: number; sum: number; stageId: string | null }; lost: { count: number; sum: number; stageId: string | null } } };

const PER_COLUMN = 60;

/** Doska: ochiq bosqichlar — ustunlar (har birida oxirgi 60 ta), yopilganlar — jami (davr bo'yicha). `ownerId` — faqat shu xodimniki. */
export async function board(p: PipelineRow, opts: { ownerId?: string | null; q?: string; closedFrom?: Date }): Promise<Board> {
  const base: Prisma.CrmDealWhereInput = {
    pipelineId: p.id,
    ...(opts.ownerId ? { ownerId: opts.ownerId } : {}),
    ...(opts.q ? { OR: [{ name: { contains: opts.q, mode: "insensitive" } }, { customer: { name: { contains: opts.q, mode: "insensitive" } } }, { customer: { phone: { contains: opts.q.replace(/\D+/g, "") || opts.q } } }] } : {}),
  };
  const open = p.stages.filter((s) => !isClosedKind(s.kind));
  const [agg, deals, closedAgg] = await Promise.all([
    db.crmDeal.groupBy({ by: ["stageId"], where: { ...base, stageId: { in: open.map((s) => s.id) } }, _count: { _all: true }, _sum: { amount: true } }),
    Promise.all(open.map((s) => db.crmDeal.findMany({
      where: { ...base, stageId: s.id }, orderBy: { stageChangedAt: "desc" }, take: PER_COLUMN,
      select: {
        id: true, name: true, amount: true, customerId: true, stageId: true, stageChangedAt: true, updatedAt: true,
        customer: { select: { name: true, phone: true, crmTags: { select: { option: { select: { label: true } } }, take: 3 } } },
        owner: { select: { fullName: true } }, product: { select: { label: true } },
        tasks: { where: { doneAt: null, cancelledAt: null }, orderBy: { dueAt: "asc" }, take: 1, select: { dueAt: true } },
      },
    }))),
    db.crmDeal.groupBy({
      by: ["stageId"], where: { ...base, stage: { kind: { in: ["WON", "LOST"] } }, ...(opts.closedFrom ? { closedAt: { gte: opts.closedFrom } } : {}) },
      _count: { _all: true }, _sum: { amount: true },
    }),
  ]);
  const now = Date.now();
  const columns: BoardColumn[] = open.map((s, i) => {
    const a = agg.find((x) => x.stageId === s.id);
    return {
      id: s.id, name: s.name, kind: s.kind, color: s.color, count: a?._count._all ?? 0, sum: Number(a?._sum.amount ?? 0),
      deals: deals[i].map((d) => ({
        id: d.id, name: d.name, amount: Number(d.amount), customerId: d.customerId, customer: d.customer.name, owner: d.owner?.fullName ?? null,
        stageId: d.stageId, days: Math.floor((now - d.stageChangedAt.getTime()) / 86_400_000),
        nextTaskAt: d.tasks[0]?.dueAt ?? null, lateTask: !!d.tasks[0] && d.tasks[0].dueAt.getTime() < now, product: d.product?.label ?? null,
        phone: d.customer.phone, updatedAt: d.updatedAt, tags: d.customer.crmTags.map((t) => t.option.label),
      })),
    };
  });
  const sumKind = (k: "WON" | "LOST") => {
    const ids = p.stages.filter((s) => s.kind === k).map((s) => s.id);
    const rows = closedAgg.filter((x) => ids.includes(x.stageId));
    return { count: rows.reduce((n, x) => n + x._count._all, 0), sum: rows.reduce((n, x) => n + Number(x._sum.amount ?? 0), 0), stageId: ids[0] ?? null };
  };
  return { columns, closed: { won: sumKind("WON"), lost: sumKind("LOST") } };
}

/** Sdelka kartasi */
export async function dealCard(id: string) {
  return db.crmDeal.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, name: true, phone: true, contactPerson: true, crmBlockedAt: true } },
      pipeline: { select: { id: true, name: true } },
      stage: true,
      owner: { select: { id: true, fullName: true } },
      createdBy: { select: { fullName: true } },
      product: { select: { id: true, label: true } },
      source: { select: { id: true, label: true } },
      lossReason: { select: { id: true, label: true } },
      tasks: { orderBy: { dueAt: "desc" }, include: { assignee: { select: { fullName: true } }, doneBy: { select: { fullName: true } } } },
      notes: { orderBy: { createdAt: "desc" }, include: { user: { select: { fullName: true } } } },
    },
  });
}

/** Mijoz kartasidagi sdelkalar ro'yxati */
export async function customerDeals(customerId: string) {
  return db.crmDeal.findMany({
    where: { customerId }, orderBy: [{ closedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
    select: { id: true, name: true, amount: true, closedAt: true, pipeline: { select: { name: true } }, stage: { select: { name: true, kind: true, color: true } }, owner: { select: { fullName: true } } },
  });
}

/** Bosh sahifa vidjetlari: vazifasiz ochiq sdelkalar, bosqichlar bo'yicha soni va summasi (barcha voronkalar) */
export async function dealDesk(from: Date, to: Date, userId: string | null) {
  const own: Prisma.CrmDealWhereInput = userId ? { ownerId: userId } : {};
  const openWhere: Prisma.CrmDealWhereInput = { ...own, closedAt: null, pipeline: { isActive: true } };
  const [noTask, noTaskNew, byStage, won, lost, created] = await Promise.all([
    db.crmDeal.count({ where: { ...openWhere, tasks: { none: { doneAt: null, cancelledAt: null } } } }),
    db.crmDeal.count({ where: { ...openWhere, tasks: { none: { doneAt: null, cancelledAt: null } }, createdAt: { gte: from, lt: to } } }),
    db.crmDeal.groupBy({ by: ["stageId"], where: openWhere, _count: { _all: true }, _sum: { amount: true } }),
    db.crmDeal.aggregate({ where: { ...own, stage: { kind: "WON" }, closedAt: { gte: from, lt: to } }, _count: { _all: true }, _sum: { amount: true } }),
    db.crmDeal.aggregate({ where: { ...own, stage: { kind: "LOST" }, closedAt: { gte: from, lt: to } }, _count: { _all: true }, _sum: { amount: true } }),
    db.crmDeal.count({ where: { ...own, createdAt: { gte: from, lt: to } } }),
  ]);
  const stages = await db.crmStage.findMany({ where: { id: { in: byStage.map((x) => x.stageId) } }, select: { id: true, name: true, color: true, sort: true, pipeline: { select: { name: true, sort: true } } } });
  const rows = stages
    .sort((a, b) => a.pipeline.sort - b.pipeline.sort || a.pipeline.name.localeCompare(b.pipeline.name) || a.sort - b.sort)
    .map((s) => { const x = byStage.find((r) => r.stageId === s.id)!; return { id: s.id, name: s.name, pipeline: s.pipeline.name, color: s.color, n: x._count._all, sum: Number(x._sum.amount ?? 0) }; });
  return {
    noTask, noTaskNew, stages: rows, open: rows.reduce((n, r) => n + r.n, 0), openSum: rows.reduce((n, r) => n + r.sum, 0), created,
    won: { n: won._count._all, sum: Number(won._sum.amount ?? 0) }, lost: { n: lost._count._all, sum: Number(lost._sum.amount ?? 0) },
  };
}
