import type { CrmClientStatus, Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { addDaysIso, isoToDb, todayIso } from "./dates";
import { CRM_STATUSES } from "./labels";

/**
 * Sotuv CRM «Bosh sahifa» (amoCRM «Рабочий стол» kabi): davr bo'yicha ko'rsatkichlar. «Vazifa» o'rnida — keyingi aloqa sanasi
 * (aloqa yozilganda qo'yiladi), «bitim» o'rnida — CRM mijozi va uning holati. `userId` berilsa — faqat shu xodim (mas'ul / yozgan).
 */

const tzStart = (iso: string) => new Date(`${iso}T00:00:00+05:00`);

export type DeskStats = {
  overdue: number; overdueNew: number; due: number; dueToday: number; done: number; noNext: number; noNextNew: number;
  statuses: { status: CrmClientStatus; n: number; added: number }[]; clients: number; clientsNew: number;
  owners: { name: string; n: number; added: number }[];
  callsIn: number; callsOut: number; callsMissed: number; talkSec: number;
  notes: number; wins: number; orders: number;
  people: { name: string; contacts: number; calls: number; talkSec: number }[];
};

export async function deskStats(from: string, to: string, userId: string | null): Promise<DeskStats> {
  const today = todayIso();
  const [a, b] = [tzStart(from), tzStart(addDaysIso(to, 1))];
  const own: Prisma.CustomerWhereInput = { isInternal: false, crmAt: { not: null }, ...(userId ? { ownerId: userId } : {}) };
  const live: Prisma.CustomerWhereInput = { ...own, OR: [{ crmStatus: null }, { crmStatus: { notIn: ["LOST", "OLD"] } }] };
  const by: Prisma.CrmContactWhereInput = { cancelledAt: null, date: { gte: isoToDb(from), lte: isoToDb(to) }, ...(userId ? { userId } : {}) };

  const [overdue, overdueNew, due, dueToday, done, noNext, noNextNew, statusRows, statusNew, ownerRows, ownerNew, calls, notes, wins, orders, contactsBy, callsBy] = await Promise.all([
    db.customer.count({ where: { ...live, nextContactAt: { lt: isoToDb(today) } } }),
    db.customer.count({ where: { ...live, nextContactAt: { gte: isoToDb(from), lt: isoToDb(today), lte: isoToDb(to) } } }),
    db.customer.count({ where: { ...live, nextContactAt: { gte: isoToDb(today) } } }),
    db.customer.count({ where: { ...live, nextContactAt: isoToDb(today) } }),
    db.crmContact.count({ where: by }),
    db.customer.count({ where: { ...live, nextContactAt: null } }),
    db.customer.count({ where: { ...live, nextContactAt: null, crmAt: { gte: a, lt: b } } }),
    db.customer.groupBy({ by: ["crmStatus"], where: own, _count: { _all: true } }),
    db.customer.groupBy({ by: ["crmStatus"], where: { ...own, crmAt: { gte: a, lt: b } }, _count: { _all: true } }),
    db.customer.groupBy({ by: ["ownerId"], where: own, _count: { _all: true } }),
    db.customer.groupBy({ by: ["ownerId"], where: { ...own, crmAt: { gte: a, lt: b } }, _count: { _all: true } }),
    db.crmCall.groupBy({
      by: ["direction"], _count: { _all: true }, _sum: { talkSec: true },
      where: { startedAt: { gte: a, lt: b }, state: "ENDED", OR: [{ direction: "MISSED" }, { direction: { in: ["IN", "OUT"] }, ...(userId ? { userId } : {}) }] },
    }),
    db.crmContact.count({ where: { ...by, note: { not: null } } }),
    db.crmContact.count({ where: { ...by, result: { group: "WIN" } } }),
    db.order.count({ where: { crmContact: by } }),
    db.crmContact.groupBy({ by: ["userId"], where: by, _count: { _all: true } }),
    // Ichki raqami xodimga biriktirilmagan qo'ng'iroqlar ham (userId bo'sh) — jami «Gaplashuv vaqti» kartasi bilan teng bo'lsin
    db.crmCall.groupBy({ by: ["userId"], where: { startedAt: { gte: a, lt: b }, state: "ENDED", direction: { in: ["IN", "OUT"] }, ...(userId ? { userId } : {}) }, _count: { _all: true }, _sum: { talkSec: true } }),
  ]);

  const ids = [...new Set([...ownerRows.map((o) => o.ownerId), ...contactsBy.map((c) => c.userId), ...callsBy.map((c) => c.userId)].filter((x): x is string => !!x))];
  const users = new Map((await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const st = (s: CrmClientStatus | null) => s ?? "NEW";
  const statuses = CRM_STATUSES.map((status) => ({
    status,
    n: statusRows.filter((r) => st(r.crmStatus) === status).reduce((x, r) => x + r._count._all, 0),
    added: statusNew.filter((r) => st(r.crmStatus) === status).reduce((x, r) => x + r._count._all, 0),
  }));
  const owners = ownerRows.map((o) => ({
    name: o.ownerId ? users.get(o.ownerId) ?? "—" : "Mas'ulsiz", n: o._count._all,
    added: ownerNew.find((x) => x.ownerId === o.ownerId)?._count._all ?? 0,
  })).sort((x, y) => y.n - x.n);
  const call = (d: string) => calls.find((c) => c.direction === d);
  const peopleIds = new Set([...contactsBy.map((c) => c.userId), ...callsBy.map((c) => c.userId).filter((x): x is string => !!x)]);
  const people = [...peopleIds].map((id) => ({
    name: users.get(id) ?? "—",
    contacts: contactsBy.find((c) => c.userId === id)?._count._all ?? 0,
    calls: callsBy.find((c) => c.userId === id)?._count._all ?? 0,
    talkSec: callsBy.find((c) => c.userId === id)?._sum.talkSec ?? 0,
  })).sort((x, y) => y.contacts + y.calls - (x.contacts + x.calls));
  const orphan = callsBy.find((c) => c.userId === null);
  if (orphan) people.push({ name: "Xodimga biriktirilmagan ichki raqam", contacts: 0, calls: orphan._count._all, talkSec: orphan._sum.talkSec ?? 0 });

  return {
    overdue, overdueNew, due, dueToday, done, noNext, noNextNew,
    statuses, clients: statuses.reduce((x, s) => x + s.n, 0), clientsNew: statuses.reduce((x, s) => x + s.added, 0), owners,
    callsIn: call("IN")?._count._all ?? 0, callsOut: call("OUT")?._count._all ?? 0, callsMissed: call("MISSED")?._count._all ?? 0,
    talkSec: (call("IN")?._sum.talkSec ?? 0) + (call("OUT")?._sum.talkSec ?? 0),
    notes, wins, orders, people,
  };
}
