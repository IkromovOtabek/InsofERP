import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { loadRevenue } from "@/lib/bi/core";
import { addDaysIso, dbToIso, isoToDb, todayIso } from "@/lib/crm/dates";
import { STAGE_KIND_LABEL } from "@/lib/crm/deals";
import { callStats } from "@/lib/crm/callcenter";
import { receivablesReport } from "@/lib/receivables";
import { stockSnapshot } from "@/lib/stock";
import { DEFAULT_DAYS, DEFAULT_LIMIT, HEAVY_MAX_DAYS, MAX_DAYS, MAX_LIMIT, type ResourceDef, type ResourceKey } from "./scopes";

/**
 * Tashqi API javoblari (`/api/v1/<bo'lim>`) — faqat o'qish. Maydonlar `select` bilan aniq sanaladi: jadvalga yangi ustun
 * qo'shilsa, u tashqariga o'zi chiqib ketmasin. Yopiq maydon ruxsatlari (`has`) javobdan olib tashlanadi.
 */
export class BadParam extends Error {}

export type Query = { from: string; to: string; start: Date; end: Date; since: Date | null; limit: number; cursor: string | null };
export type Page = { data: unknown[]; next: string | null; extra?: Record<string, unknown> };
type Has = (scope: string) => boolean;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const tzStart = (iso: string) => new Date(`${iso}T00:00:00+05:00`);

function day(v: string, name: string): string {
  if (!ISO_DAY.test(v) || Number.isNaN(isoToDb(v).getTime()) || dbToIso(isoToDb(v)) !== v) throw new BadParam(`${name}: sana 2026-12-25 ko'rinishida bo'lsin`);
  return v;
}

export function parseQuery(sp: URLSearchParams, r: ResourceDef): Query {
  const maxDays = r.heavy ? HEAVY_MAX_DAYS : MAX_DAYS;
  const to = day(sp.get("to") || todayIso(), "to");
  const from = day(sp.get("from") || addDaysIso(to, -(DEFAULT_DAYS - 1)), "from");
  const days = Math.round((isoToDb(to).getTime() - isoToDb(from).getTime()) / 86_400_000) + 1;
  if (days < 1) throw new BadParam("from sanasi to dan keyin bo'lmasin");
  if (r.period && days > maxDays) throw new BadParam(`Davr ko'pi bilan ${maxDays} kun`);
  const rawLimit = sp.get("limit"), limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new BadParam(`limit 1 dan ${MAX_LIMIT} gacha butun son bo'lsin`);
  const cursor = sp.get("cursor") || null;
  if (cursor && !/^[\w-]{1,64}$/.test(cursor)) throw new BadParam("cursor noto'g'ri");
  const rawSince = r.updated ? sp.get("updated_since") : null;
  const since = rawSince ? new Date(rawSince) : null;
  if (since && Number.isNaN(since.getTime())) throw new BadParam("updated_since: ISO vaqt bo'lsin (2026-12-25T10:00:00Z)");
  return { from, to, start: tzStart(from), end: tzStart(addDaysIso(to, 1)), since, limit, cursor };
}

/** Matn ichidagi telefonga o'xshash raqamlar (9 va undan ko'p raqam): telefon ruxsati yopiq bo'lsa yashiriladi */
export const hidePhones = (t: string) => t.replace(/\+?\d(?:[\s().-]{0,2}\d){8,}/g, "***");

/** AI natijasi (JSON) ichidagi har matnga — sonlarga tegmaydi */
const hideDeep = (v: unknown): unknown => typeof v === "string" ? hidePhones(v) : Array.isArray(v) ? v.map(hideDeep)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hideDeep(x)])) : v;

const num = (v: { toString(): string } | null) => (v === null ? null : Number(v));
const name = (u: { fullName: string } | null) => u?.fullName ?? null;
const label = (o: { label: string } | null) => o?.label ?? null;

/** Baza ro'yxati: `limit + 1` olinadi, ortig'i bo'lsa keyingi sahifa bor */
const paging = (q: Query) => ({ take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
function cut<T extends { id: string }, R>(rows: T[], q: Query, map: (r: T) => R): Page {
  const page = rows.slice(0, q.limit);
  return { data: page.map(map), next: rows.length > q.limit ? page[page.length - 1].id : null };
}
/** Hisoblab chiqilgan ro'yxat (reestr, debitorka): kursor — tartib raqami */
function slice(rows: unknown[], q: Query): Page {
  const at = q.cursor ? Number(q.cursor) : 0;
  if (!Number.isInteger(at) || at < 0) throw new BadParam("cursor noto'g'ri");
  return { data: rows.slice(at, at + q.limit), next: at + q.limit < rows.length ? String(at + q.limit) : null };
}
/** `updated_since` berilsa davr o'rniga shu; aks holda berilgan sana ustuni bo'yicha davr */
const range = (q: Query) => ({ gte: q.start, lt: q.end });
/** `@db.Date` ustunlari UTC yarim tunida saqlanadi */
const dateRange = (q: Query) => ({ gte: isoToDb(q.from), lte: isoToDb(q.to) });

const CUSTOMER = { select: { id: true, name: true } } as const;
const USER = { select: { id: true, fullName: true } } as const;
const LABEL = { select: { label: true } } as const;

export async function fetchResource(key: ResourceKey, q: Query, has: Has): Promise<Page> {
  const phone = has("customers.phone");
  const txt = (t: string | null) => (t === null || phone ? t : hidePhones(t));
  const cust = (c: { id: string; name: string } | null) => (c ? { id: c.id, name: txt(c.name) } : null);
  const user = (u: { id: string; fullName: string } | null) => (u ? { id: u.id, name: u.fullName } : null);

  switch (key) {
    case "pipelines": {
      const rows = await db.crmPipeline.findMany({
        where: { isActive: true }, orderBy: { sort: "asc" },
        select: { id: true, name: true, stages: { where: { isActive: true }, orderBy: { sort: "asc" }, select: { id: true, name: true, kind: true } } },
      });
      return { data: rows.map((p) => ({ ...p, stages: p.stages.map((s) => ({ ...s, kindLabel: STAGE_KIND_LABEL[s.kind] })) })), next: null };
    }
    case "deals": {
      const where: Prisma.CrmDealWhereInput = q.since ? { updatedAt: { gte: q.since } } : { createdAt: range(q) };
      const rows = await db.crmDeal.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, name: true, amount: true, quantity: true, objectType: true, objectPlace: true, lossNote: true, note: true,
          stageChangedAt: true, closedAt: true, createdAt: true, updatedAt: true, customer: CUSTOMER, owner: USER, product: LABEL, source: LABEL, lossReason: LABEL,
          pipeline: { select: { id: true, name: true } }, stage: { select: { id: true, name: true, kind: true } },
        },
      });
      return cut(rows, q, (d) => ({
        id: d.id, name: txt(d.name), customer: cust(d.customer), pipeline: d.pipeline, stage: d.stage, amount: num(d.amount), quantity: num(d.quantity), product: label(d.product),
        manager: user(d.owner), source: label(d.source), objectType: txt(d.objectType), objectPlace: txt(d.objectPlace), lossReason: label(d.lossReason), lossNote: txt(d.lossNote), note: txt(d.note),
        stageChangedAt: d.stageChangedAt, closedAt: d.closedAt, createdAt: d.createdAt, updatedAt: d.updatedAt,
      }));
    }
    case "calls": {
      const text = has("crm.call_text");
      const rows = await db.crmCall.findMany({
        where: { startedAt: range(q), state: "ENDED", direction: { in: ["IN", "OUT", "MISSED"] } }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, direction: true, phone, startedAt: true, durationSec: true, talkSec: true, handledAt: true, customer: CUSTOMER, user: USER, handledBy: USER,
          transcript: text, aiResult: text,
        },
      });
      return cut(rows, q, (c) => {
        // Prisma `select: { x: boolean }` turida maydon yo'qolmaydi — yopiq bo'lsa qiymat kelmaydi (undefined), JSON'ga tushmaydi
        const ai = phone ? c.aiResult : hideDeep(c.aiResult);
        return {
          id: c.id, direction: c.direction, answered: c.talkSec > 0, startedAt: c.startedAt, durationSec: c.durationSec, talkSec: c.talkSec,
          manager: user(c.user), customer: cust(c.customer), callbackAt: c.handledAt, callbackBy: user(c.handledBy),
          ...(phone ? { phone: c.phone } : {}), ...(text ? { transcript: txt(c.transcript), ai } : {}),
        };
      });
    }
    case "call-stats": {
      const s = await callStats(q.from, q.to);
      return { data: s.operators, next: null, extra: { totals: { ...s, operators: undefined, hours: undefined }, hours: s.hours } };
    }
    case "contacts": {
      const rows = await db.crmContact.findMany({
        where: { cancelledAt: null, date: dateRange(q) }, orderBy: [{ date: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, date: true, offeredPrice: true, nextContactDate: true, note: true, createdAt: true, customer: CUSTOMER, user: USER,
          channel: LABEL, product: LABEL, leadSource: LABEL, result: { select: { code: true, label: true, stage: true } },
        },
      });
      return cut(rows, q, (c) => ({
        id: c.id, date: dbToIso(c.date), customer: cust(c.customer), manager: user(c.user), channel: label(c.channel), result: c.result, product: label(c.product),
        offeredPrice: num(c.offeredPrice), nextContactDate: c.nextContactDate ? dbToIso(c.nextContactDate) : null, leadSource: label(c.leadSource), note: txt(c.note), createdAt: c.createdAt,
      }));
    }
    case "tasks": {
      const rows = await db.crmTask.findMany({
        where: { cancelledAt: null, dueAt: range(q) }, orderBy: [{ dueAt: "desc" }, { id: "desc" }], ...paging(q),
        select: { id: true, kind: true, text: true, dueAt: true, doneAt: true, result: true, dealId: true, createdAt: true, customer: CUSTOMER, assignee: USER },
      });
      const now = Date.now();
      return cut(rows, q, (t) => ({
        id: t.id, kind: t.kind, text: txt(t.text), dueAt: t.dueAt, doneAt: t.doneAt, overdue: !t.doneAt && t.dueAt.getTime() < now, result: txt(t.result),
        dealId: t.dealId, customer: cust(t.customer), manager: user(t.assignee), createdAt: t.createdAt,
      }));
    }
    case "customers": {
      const rows = await db.customer.findMany({
        where: { isInternal: false, ...(q.since ? { updatedAt: { gte: q.since } } : { isActive: true }) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, name: true, isActive: true, region: true, district: true, objectType: true, crmStatus: true, lastContactAt: true, nextContactAt: true, createdAt: true, updatedAt: true,
          owner: USER, clientType: LABEL, source: LABEL, phone, inn: phone, address: phone, contactPerson: phone, extraPhones: phone ? { select: { phone: true } } : false,
        },
      });
      return cut(rows, q, (c) => ({
        id: c.id, name: txt(c.name), isActive: c.isActive, status: c.crmStatus, type: label(c.clientType), source: label(c.source), region: txt(c.region), district: txt(c.district),
        objectType: txt(c.objectType), manager: user(c.owner), lastContactAt: c.lastContactAt ? dbToIso(c.lastContactAt) : null, nextContactAt: c.nextContactAt ? dbToIso(c.nextContactAt) : null,
        createdAt: c.createdAt, updatedAt: c.updatedAt,
        ...(phone ? { phone: c.phone, extraPhones: (c.extraPhones as { phone: string }[]).map((p) => p.phone), inn: c.inn, address: c.address, contactPerson: c.contactPerson } : {}),
      }));
    }
    case "orders": {
      const price = has("orders.price");
      const rows = await db.order.findMany({
        where: { kind: "SALE", ...(q.since ? { updatedAt: { gte: q.since } } : { date: range(q) }) }, orderBy: [{ date: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, orderNo: true, date: true, status: true, deliveryDate: true, deliveryTime: true, needsDelivery: true, onCredit: true, payMethod: true, deliveryFee: true,
          createdAt: true, updatedAt: true, customer: CUSTOMER, createdBy: USER, items: { select: { qtyM3: true, price: true, product: { select: { id: true, name: true, unit: true } } } },
        },
      });
      return cut(rows, q, (o) => ({
        id: o.id, orderNo: o.orderNo, date: o.date, status: o.status, customer: cust(o.customer), manager: user(o.createdBy), deliveryDate: o.deliveryDate, deliveryTime: o.deliveryTime,
        needsDelivery: o.needsDelivery, onCredit: o.onCredit, payMethod: o.payMethod,
        items: o.items.map((i) => ({ product: i.product, qty: num(i.qtyM3), ...(price ? { price: num(i.price), amount: Number(i.qtyM3.mul(i.price).toFixed(2)) } : {}) })),
        ...(price ? { deliveryFee: num(o.deliveryFee), total: Number(o.items.reduce((s, i) => s.add(i.qtyM3.mul(i.price)), o.deliveryFee).toFixed(2)) } : {}),
        createdAt: o.createdAt, updatedAt: o.updatedAt,
      }));
    }
    case "trips": {
      const rows = await db.trip.findMany({
        where: { createdAt: range(q) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...paging(q),
        select: {
          id: true, status: true, qtyM3: true, acceptedQty: true, loadedAt: true, departedAt: true, arrivedAt: true, deliveredAt: true, createdAt: true,
          order: { select: { id: true, orderNo: true, customer: CUSTOMER } },
        },
      });
      return cut(rows, q, (t) => ({
        id: t.id, status: t.status, orderId: t.order.id, orderNo: t.order.orderNo, customer: cust(t.order.customer), qty: num(t.qtyM3), acceptedQty: num(t.acceptedQty),
        loadedAt: t.loadedAt, departedAt: t.departedAt, arrivedAt: t.arrivedAt, deliveredAt: t.deliveredAt, createdAt: t.createdAt,
      }));
    }
    case "products": {
      const rows = await db.product.findMany({
        where: { isActive: true }, orderBy: [{ name: "asc" }, { id: "asc" }], ...paging(q),
        select: { id: true, code: true, name: true, aliases: true, unit: true, price: true, group: { select: { name: true } } },
      });
      return cut(rows, q, (p) => ({ id: p.id, code: p.code, name: p.name, aliases: p.aliases, unit: p.unit, price: num(p.price), group: p.group?.name ?? null }));
    }
    case "sales": {
      // ERP'dagi «Realizatsiya» reestri bilan bitta manba. Tannarx va foyda ustunlari ataylab berilmaydi.
      const [y1, m1, d1] = q.from.split("-").map(Number), [y2, m2, d2] = q.to.split("-").map(Number);
      const rows = await loadRevenue(new Date(y1, m1 - 1, d1), new Date(y2, m2 - 1, d2 + 1));
      rows.sort((a, b) => b.date.getTime() - a.date.getTime());
      return slice(rows.map((r) => ({
        date: r.date, customer: r.customerId ? { id: r.customerId, name: txt(r.customer) } : { id: null, name: txt(r.customer) }, manager: r.seller,
        product: r.product, unit: r.unit, qty: r.qty, price: r.price, revenue: r.revenue,
      })), q);
    }
    case "payments": {
      const rows = await db.payment.findMany({
        where: { date: range(q) }, orderBy: [{ date: "desc" }, { id: "desc" }], ...paging(q),
        select: { id: true, date: true, amount: true, orderId: true, createdAt: true, customer: CUSTOMER },
      });
      return cut(rows, q, (p) => ({ id: p.id, date: p.date, customer: cust(p.customer), amount: num(p.amount), orderId: p.orderId, createdAt: p.createdAt }));
    }
    case "debts": {
      const r = await receivablesReport();
      return { ...slice(r.rows.map((x) => ({ customer: { id: x.customerId, name: txt(x.name) }, debt: x.debt, overdue: x.overdue, oldestDays: x.oldestDays })), q), extra: { totals: { debt: r.total, overdue: r.overdue, debtors: r.debtors } } };
    }
    case "stock": {
      const s = await stockSnapshot();
      return slice([...s.pieces, ...s.concrete].map((p) => ({ id: p.id, name: p.name, unit: p.unit, total: p.total, reserved: p.owned, free: p.free })), q);
    }
    case "brigades": {
      const rows = await db.brigade.findMany({
        where: { isActive: true, archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }], ...paging(q),
        select: { id: true, name: true, aliases: true, isBru: true, leader: { select: { fullName: true } } },
      });
      return cut(rows, q, (b) => ({ id: b.id, name: b.name, aliases: b.aliases, leader: name(b.leader), isBru: b.isBru }));
    }
    case "staff": {
      const rows = await db.user.findMany({
        where: { isActive: true, role: { in: ["SALES", "SUPERVISOR", "CALL_CENTER"] } }, orderBy: [{ fullName: "asc" }, { id: "asc" }], ...paging(q),
        select: { id: true, fullName: true, role: true },
      });
      return cut(rows, q, (u) => ({ id: u.id, name: name(u), role: u.role }));
    }
  }
}
