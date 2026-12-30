import { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { CASH_FIELD, FIELD, diff, idNames } from "@/lib/activity";
import { ENTITY_LABEL, entityPage } from "@/lib/audit-labels";
import { sectionLabel } from "@/lib/section-label";
import { ROLE_LABELS } from "@/lib/nav";
import { money, noSerial, qty } from "@/lib/format";
import type { Role } from "@/generated/prisma";

/**
 * Xodimlarning ERP'da qilgan ishlari (Tahlil → Xodimlar → «Qilgan ishlari», faqat direktor). Yangi jadval yo'q — ikki jurnal birga:
 *   · `AuditLog` — yaratgan / tahrirlagan (holat o'zgarishi ham) / o'chirgan, kamera ko'rish (`VIEW`);
 *   · `VisitLog` (PAGE) — ochgan sahifalari; `VISIT_KEEP_DAYS` kun saqlanadi, IT (SSO) kirishlari chiqmaydi.
 *
 * «Orqa sana» (zadniy chislo): hujjat sanasi amal qilingan kundan (Toshkent) oldin —
 *   kiritilganda eski sana qo'yilgan, yoki o'tgan kunga sanalangan hujjat tahrirlangan / o'chirilgan / bekor qilingan.
 * Sana avval audit yozuvining o'zidan (`date`, tahrirda eski va yangisining kichigi), bo'lmasa hujjatning joriy sanasidan olinadi.
 * Holat o'zgarishi (yetkazildi, tasdiqlandi…) orqa sana emas. Zayavkada — yetkazish sanasi: ochilganda yoki o'zgartirilganda o'tgan kun qo'yilgan bo'lsa.
 */

export const KINDS = ["create", "edit", "delete", "view"] as const;
export type Kind = (typeof KINDS)[number];
export const LOG_PAGE = 100;

/** Hujjat sanasi bor jadvallar: ustun va turi (`ts` — zonasiz UTC vaqt, `date` — kun) */
const DATED: Record<string, [col: "date" | "day", type: "ts" | "date"]> = {
  CashTransaction: ["date", "ts"], CashTransfer: ["date", "ts"], Payment: ["date", "ts"], OpeningBalance: ["date", "ts"], CashCount: ["day", "ts"],
  RealizationEntry: ["date", "ts"], SalesRegister: ["date", "ts"], CustomerDebtTransfer: ["date", "ts"], Invoice: ["date", "ts"],
  StockMove: ["date", "ts"], GoodsReceipt: ["date", "ts"], BrigadeMove: ["date", "ts"],
  ProductionBatch: ["date", "ts"], ProductDefect: ["date", "ts"], TaskProgress: ["date", "ts"], ProductionReport: ["date", "date"], BrigadeShift: ["date", "date"],
  LogisticsEntry: ["date", "ts"], LogisticsTx: ["date", "ts"], FuelLog: ["date", "ts"], TransportExpense: ["date", "ts"], VehicleService: ["date", "ts"], Waybill: ["date", "ts"],
  RentTx: ["date", "ts"], Attendance: ["date", "date"], HrCallLog: ["date", "date"], CrmContact: ["date", "date"],
};
/** Sanasi faqat audit yozuvida (jadvali yo'q yoki kaliti boshqa) */
const DATED_JSON = ["RealizationNote", "IssueCopy", "BrigadeIssue"];

const TZ = Prisma.sql`interval '5 hours'`;
/** JSON'dagi sana → Toshkent kuni: "2026-11-07" — o'zi, "2026-11-06T19:00:00.000Z" — +5 soat */
const jsonDay = (v: Prisma.Sql) => Prisma.sql`CASE WHEN ${v} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN ${v}::date WHEN ${v} ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}' THEN (left(${v}, 19)::timestamp + ${TZ})::date END`;
const names = (xs: string[]) => Prisma.raw(xs.map((x) => `'${x}'`).join(","));

const DOC_DAY = Prisma.sql`CASE
  WHEN a.entity = 'Order' THEN CASE
    WHEN a.after->>'dateUnknown' = 'true' THEN NULL
    WHEN a.action = 'CREATE' OR (a.action = 'UPDATE' AND a.before->>'deliveryDate' IS DISTINCT FROM a.after->>'deliveryDate') THEN ${jsonDay(Prisma.sql`(a.after->>'deliveryDate')`)} END
  WHEN a.entity = 'Tabel' THEN (SELECT min(${jsonDay(Prisma.sql`(v #>> '{}')`)}) FROM jsonb_path_query(a.after, '$.ozgarishlar[*].kun') v)
  WHEN a.entity = 'BrigadeSheet' THEN (SELECT min(${jsonDay(Prisma.sql`(v #>> '{}')`)}) FROM jsonb_path_query(a.after, '$.soat[*].kun') v)
  WHEN a.entity IN (${names([...Object.keys(DATED), ...DATED_JSON])}) THEN COALESCE(
    LEAST(${jsonDay(Prisma.sql`COALESCE(a.before->>'date', a.before->>'day')`)}, ${jsonDay(Prisma.sql`COALESCE(a.after->>'date', a.after->>'day')`)}),
    CASE a.entity ${Prisma.raw(Object.entries(DATED).map(([t, [col, type]]) =>
      `WHEN '${t}' THEN (SELECT ${type === "ts" ? `(d."${col}" + interval '5 hours')::date` : `d."${col}"`} FROM "${t}" d WHERE d.id = a."entityId")`).join("\n      "))} END)
END`;
/** Orqa sana hisoblanadigan amallar: holat o'zgarishidan — faqat bekor qilish */
const COUNTS = Prisma.sql`(a.action IN ('CREATE', 'UPDATE', 'DELETE') OR (a.action = 'STATUS_CHANGE' AND (a.after->>'status' = 'CANCELLED' OR a.after->>'cancelledAt' IS NOT NULL OR a.after->>'cancelReason' IS NOT NULL OR a.entity = 'CashTransaction')))`;

/** Davrdagi barcha amallar bitta ro'yxatda: src A — audit, V — sahifa ochish; `back` — necha kun orqaga (0 — yo'q) */
const events = (from: Date, to: Date) => Prisma.sql`ev AS (
  SELECT x.*, CASE WHEN x."docDay" < (x.at + ${TZ})::date THEN (x.at + ${TZ})::date - x."docDay" ELSE 0 END AS back FROM (
    SELECT a.id, 'A' AS src, a."userId", a.entity, NULL::text AS path, a."createdAt" AS at,
      CASE a.action WHEN 'CREATE' THEN 'create' WHEN 'DELETE' THEN 'delete' WHEN 'VIEW' THEN 'view' ELSE 'edit' END AS kind,
      CASE WHEN ${COUNTS} THEN ${DOC_DAY} END AS "docDay"
    FROM "AuditLog" a WHERE a."createdAt" >= ${from} AND a."createdAt" < ${to}
    UNION ALL
    SELECT v.id, 'V', v."userId", NULL, v.path, v."createdAt", 'view', NULL::date
    FROM "VisitLog" v WHERE v.kind = 'PAGE' AND NOT v.superadmin AND v."createdAt" >= ${from} AND v."createdAt" < ${to}
  ) x)`;

export type Counts = Record<Kind, number> & { back: number };
const zero = (): Counts => ({ create: 0, edit: 0, delete: 0, view: 0, back: 0 });
export const workOf = (c: Counts) => c.create + c.edit + c.delete;

export type LogUser = Counts & { id: string; fullName: string; role: string; isActive: boolean; last: Date | null };
export type LogSection = Counts & { label: string };
export type LogRow = {
  id: string; at: Date; userId: string; by: string; role: string; kind: Kind; section: string; page: string | null;
  /** Amal nomi: «Yaratdi», «Tahrirladi», «Bekor qildi»… */
  verb: string; what: string; subject: string | null; details: string[];
  docDay: Date | null; back: number; href: string | null;
};
export type LogFilter = { userId?: string; kind?: Kind; section?: string; back?: boolean; page: number };

export const OTHER = "Boshqa";
const sectionOf = (g: { entity: string | null; path: string | null }) => {
  const p = g.path ?? (g.entity ? entityPage(g.entity) : null);
  return p ? sectionLabel(p) : OTHER;
};

type Group = { userId: string; entity: string | null; path: string | null; kind: Kind; back: boolean; n: number; last: Date };
type Raw = { id: string; src: "A" | "V"; userId: string; path: string | null; at: Date; docDay: Date | null; back: number };

/**
 * Bo'laklardan yig'ilgan so'rov: matn `$1, $2…` bilan, qiymatlar alohida bog'lanadi (matnga qo'shilmaydi). `$queryRaw` ishlatilmaydi:
 * dev'da `db` (globalThis) boshqa bundle nusxasi bo'lib, bu yerdagi `Prisma.Sql` ni tanimaydi.
 */
const run = <T,>(q: Prisma.Sql) => db.$queryRawUnsafe<T[]>(q.text, ...q.values);

export async function staffLog(from: Date, to: Date, f: LogFilter): Promise<{ users: LogUser[]; sections: LogSection[]; totals: Counts; rows: LogRow[]; total: number; page: number }> {
  const ev = events(from, to);
  const [groups, people] = await Promise.all([
    run<Group>(Prisma.sql`WITH ${ev} SELECT "userId", entity, path, kind, back > 0 AS back, count(*)::int AS n, max(at) AS last FROM ev GROUP BY 1, 2, 3, 4, 5`),
    db.user.findMany({ select: { id: true, fullName: true, role: true, isActive: true } }),
  ]);
  const add = (c: Counts, g: Group) => { c[g.kind] += g.n; if (g.back) c.back += g.n; };

  // Xodimlar jadvali — filtrsiz (kim nima qilgani solishtirilsin); bo'limlar va sonlar — tanlangan xodim bo'yicha
  const byUser = new Map<string, LogUser>();
  for (const p of people) if (p.isActive && p.role !== "SUPERADMIN") byUser.set(p.id, { ...zero(), id: p.id, fullName: p.fullName, role: ROLE_LABELS[p.role as Role] ?? p.role, isActive: true, last: null });
  const person = new Map(people.map((p) => [p.id, p]));
  const secs = new Map<string, LogSection>();
  const totals = zero();
  let total = 0;
  const entities = new Set<string>(), paths = new Set<string>();
  let noEntityPage = false;
  for (const g of groups) {
    const p = person.get(g.userId);
    const u = byUser.get(g.userId) ?? { ...zero(), id: g.userId, fullName: p?.fullName ?? "—", role: p ? ROLE_LABELS[p.role as Role] ?? p.role : "", isActive: !!p?.isActive, last: null };
    add(u, g);
    if (!u.last || g.last > u.last) u.last = g.last;
    byUser.set(g.userId, u);
    if (f.userId && g.userId !== f.userId) continue;
    const label = sectionOf(g);
    const s = secs.get(label) ?? { ...zero(), label };
    add(s, g); secs.set(label, s);
    if (f.section && f.section !== label) continue;
    add(totals, g);
    if (f.section) { if (g.entity) entities.add(g.entity); if (g.path) paths.add(g.path); if (!g.entity && !g.path) noEntityPage = true; }
    if ((f.kind && g.kind !== f.kind) || (f.back && !g.back)) continue;
    total += g.n;
  }

  const page = Math.min(Math.max(1, f.page), Math.max(1, Math.ceil(total / LOG_PAGE)));
  const cond = [Prisma.sql`true`];
  if (f.userId) cond.push(Prisma.sql`"userId" = ${f.userId}`);
  if (f.kind) cond.push(Prisma.sql`kind = ${f.kind}`);
  if (f.back) cond.push(Prisma.sql`back > 0`);
  if (f.section) cond.push(Prisma.sql`(entity = ANY(${[...entities]}) OR path = ANY(${[...paths]})${noEntityPage ? Prisma.sql` OR (entity IS NULL AND path IS NULL)` : Prisma.empty})`);
  const raw = total ? await run<Raw>(Prisma.sql`WITH ${ev} SELECT id, src, "userId", path, at, "docDay", back FROM ev WHERE ${Prisma.join(cond, " AND ")} ORDER BY at DESC, id DESC LIMIT ${LOG_PAGE} OFFSET ${(page - 1) * LOG_PAGE}`) : [];

  return {
    users: [...byUser.values()].sort((a, b) => workOf(b) - workOf(a) || b.view - a.view || a.fullName.localeCompare(b.fullName)),
    sections: [...secs.values()].sort((a, b) => workOf(b) - workOf(a) || b.view - a.view),
    totals, total, page, rows: await toRows(raw, person),
  };
}

/* ───────────── Qator matni ───────────── */

type Json = Record<string, unknown> | null;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

const LABELS: Record<string, string> = {
  ...FIELD, ...CASH_FIELD, name: "Nomi", fullName: "F.I.Sh.", phone: "Telefon", inn: "STIR", creditLimit: "Kredit limiti", defaultCreditLimit: "Standart kredit limiti", minStock: "Eng kam qoldiq",
  qtyM3: "Hajm, m³", liters: "Litr", pricePerL: "1 litr narxi", km: "Km", trips: "Reyslar", revenue: "Tushum", cargo: "Yuk", pickup: "Qayerdan olingan", dropoff: "Qayerga", driverName: "Haydovchi",
  vehicle: "Mashina", destination: "Manzil", loadPlace: "Yuklash joyi", customerName: "Mijoz", clientName: "Mijoz", month: "Oy", net: "Qo'lga", gross: "Hisoblandi", deductions: "Ushlanma",
  keldi: "Keldi", ketdi: "Ketdi", checkIn: "Keldi", checkOut: "Ketdi", hours: "Soat", summa: "Summa", tur: "Turi", oldin: "Oldin", keyin: "Keyin", reason: "Sabab", sabab: "Sabab", izoh: "Izoh",
  isActive: "Faol", status: "Holat", text: "Matn", dueAt: "Muddat", dueDate: "Muddat", taskNo: "Topshiriq", fact: "Fakt", counted: "Sanaldi", system: "Tizimda", diff: "Farq", unitCost: "Tannarx", doneQty: "Bajarildi",
};
const STATUS: Record<string, string> = {
  DRAFT: "qoralama", NEW: "yangi", OPEN: "ochiq", CONFIRMED: "tasdiqlandi", BLOCKED: "bloklandi", CANCELLED: "bekor qilindi", DELIVERED: "yetkazildi", IN_PRODUCTION: "ishlab chiqarishda", CLOSED: "yopildi",
  PLANNED: "rejalashtirildi", LOADED: "yuklandi", ON_ROAD: "yo'lga chiqdi", PRICED: "narx qo'yildi", APPROVED: "tasdiqlandi", FUNDED: "pul ajratildi", RECEIVED: "qabul qilindi", ORDERED: "buyurtma berildi",
  IN_PROGRESS: "bajarilmoqda", CONVERTED: "mijozga aylantirildi", REJECTED: "rad etildi", DONE: "bajarildi", TODO: "bajarilishi kerak", PAID: "to'landi", PENDING: "kutilmoqda", POSTED: "o'tkazildi", SENT: "yuborildi",
  ACTIVE: "faol", ACCEPTED: "qabul qilindi", EXPIRED: "muddati o'tdi", PARTIAL: "qisman", FIRED: "bo'shatildi", PRESENT: "keldi", ABSENT: "kelmadi", LATE: "kechikdi",
};
/** Texnik qiymatlar (inglizcha kodlar) ko'rsatilmaydi; tarjimasi borlari qoladi */
const KNOWN = new Set(["INCOME", "EXPENSE", "CASH", "BANK", "PAYROLL"]);
const ENUM_KEYS = ["type", "kind", "category", "payType", "payMethod", "unit"];
/** Decimal JSON'da matn («"100"»), forma qiymati — son: bir xil ko'rinsin, aks holda o'zgarmagan maydon farq bo'lib chiqadi */
const MONEY_KEYS = ["revenue", "summa", "net", "gross", "deductions", "creditLimit", "defaultCreditLimit", "pricePerL", "unitCost", "counted", "system", "diff"];
const NUM_KEYS = ["qty", "qtyM3", "doneQty", "liters", "km", "trips", "hours", "minStock"];
function clean(o: Json): Json {
  if (!o) return null;
  const x = { ...o };
  delete x.items;
  for (const k of ENUM_KEYS) if (typeof x[k] === "string" && /^[A-Z][A-Z_]{2,}$/.test(x[k] as string) && !KNOWN.has(x[k] as string)) delete x[k];
  const num = (v: unknown) => v != null && v !== "" && Number.isFinite(Number(v));
  for (const k of MONEY_KEYS) if (num(x[k])) x[k] = money(Number(x[k]));
  for (const k of NUM_KEYS) if (num(x[k])) x[k] = qty(Number(x[k]));
  if (typeof x.status === "string") { if (STATUS[x.status]) x.status = STATUS[x.status]; else delete x.status; }
  // Hujjat raqamlari (QY-, OT-…) ekranda ko'rsatilmaydi
  if (typeof x.note === "string") x.note = noSerial(x.note);
  for (const [k, v] of Object.entries(x)) if (v && typeof v === "object") delete x[k];
  return x;
}

const VERB: Record<string, string> = { CREATE: "Yaratdi", UPDATE: "Tahrirladi", DELETE: "O'chirdi", STATUS_CHANGE: "Holatini o'zgartirdi", VIEW: "Ko'rdi" };
const HREF: Record<string, string> = { Order: "/orders", Customer: "/customers", Trip: "/trips", Employee: "/employees", GoodsReceipt: "/receipts", Supplier: "/suppliers", CommercialOffer: "/takliflar" };
const MAX_DETAILS = 8;

type Log = { id: string; entity: string; entityId: string; action: string; before: Prisma.JsonValue; after: Prisma.JsonValue };

async function toRows(raw: Raw[], person: Map<string, { fullName: string; role: string }>): Promise<LogRow[]> {
  const ids = raw.filter((r) => r.src === "A").map((r) => r.id);
  const logs: Log[] = ids.length ? await db.auditLog.findMany({ where: { id: { in: ids } }, select: { id: true, entity: true, entityId: true, action: true, before: true, after: true } }) : [];
  const logOf = new Map(logs.map((l) => [l.id, l]));
  const [idName, live] = await Promise.all([idNames(logs), subjects(logs)]);
  return raw.map((r): LogRow => {
    const u = person.get(r.userId);
    const base = { id: `${r.src}${r.id}`, at: r.at, userId: r.userId, by: u?.fullName ?? "—", role: u ? ROLE_LABELS[u.role as Role] ?? u.role : "", docDay: r.docDay, back: Number(r.back) };
    const l = logOf.get(r.id);
    if (r.src === "V" || !l) {
      return { ...base, kind: "view", section: sectionOf({ entity: null, path: r.path }), page: r.path, verb: "Sahifani ochdi", what: "", subject: null, details: [], href: r.path };
    }
    const b = clean(obj(l.before)), a = clean(obj(l.after));
    const cancelled = l.action === "STATUS_CHANGE" && (obj(l.after)?.status === "CANCELLED" || !!a?.cancelledAt || !!a?.cancelReason);
    const now = live.get(`${l.entity}:${l.entityId}`);
    const src = l.action === "DELETE" ? { ...a, ...b } : { ...b, ...a };
    const subject = now ?? str(src.xodim) ?? str(src.fullName) ?? str(src.name) ?? str(src.customerName) ?? str(src.clientName) ?? str(src.title) ?? str(src.plate) ?? str(src.product) ?? str(src.productName) ?? str(src.counterparty);
    // O'chirilganda — nima o'chirilgani (eski holat) va sababi; yaratilganda — kiritilgan qiymatlar; tahrirda — eski → yangi
    const lines = l.action === "DELETE" ? [...diff(null, b, LABELS, idName), ...diff(null, { reason: a?.reason, sabab: a?.sabab }, LABELS, idName)] : diff(l.action === "CREATE" ? null : b, a, LABELS, idName);
    const kept = [...new Set(lines)].filter((t) => !/: —$/.test(t) && !(l.action !== "UPDATE" && /: yo'q$/.test(t)) && !(subject && t.endsWith(`: ${subject}`)));
    if (Array.isArray(obj(l.after)?.ozgarishlar)) kept.push(...(obj(l.after)!.ozgarishlar as Record<string, unknown>[]).map((o) => [o.xodim, o.kun, `${o.oldin ?? "—"} → ${o.keyin ?? "—"}`].filter(Boolean).join(" · ")));
    if (Array.isArray(obj(l.after)?.soat)) kept.push(...(obj(l.after)!.soat as Record<string, unknown>[]).map((o) => [o.xodim, o.kun, `${o.oldin ?? "—"} → ${o.keyin ?? "—"} soat`].filter(Boolean).join(" · ")));
    if (l.action !== "DELETE" && Array.isArray(obj(l.before)?.items) && Array.isArray(obj(l.after)?.items) && JSON.stringify(obj(l.before)!.items) !== JSON.stringify(obj(l.after)!.items)) kept.push("Mahsulot qatorlari o'zgardi");
    const page = entityPage(l.entity);
    return {
      ...base, kind: l.action === "CREATE" ? "create" : l.action === "DELETE" ? "delete" : l.action === "VIEW" ? "view" : "edit",
      section: sectionOf({ entity: l.entity, path: null }), page, verb: cancelled ? "Bekor qildi" : VERB[l.action] ?? "O'zgartirdi",
      what: ENTITY_LABEL[l.entity] ?? l.entity, subject,
      details: kept.length > MAX_DETAILS ? [...kept.slice(0, MAX_DETAILS), `yana ${kept.length - MAX_DETAILS} ta`] : kept,
      href: now && HREF[l.entity] ? `${HREF[l.entity]}/${l.entityId}` : null,
    };
  });
}

/** Sahifadagi yozuvlarning hozirgi nomi («kimga / nima»): zayavka → mijoz, reys → mijoz va mashina… O'chirilgani — topilmaydi. */
async function subjects(logs: Log[]): Promise<Map<string, string>> {
  const by = new Map<string, Set<string>>();
  for (const l of logs) by.set(l.entity, (by.get(l.entity) ?? new Set()).add(l.entityId));
  const out = new Map<string, string>();
  const join = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(" · ");
  const put = async <T extends { id: string }>(entity: string, load: (where: { id: { in: string[] } }) => Promise<T[]>, name: (x: T) => string | null | undefined) => {
    const ids = by.get(entity);
    if (!ids?.size) return;
    for (const x of await load({ id: { in: [...ids] } })) { const n = name(x); if (n) out.set(`${entity}:${x.id}`, n); }
  };
  const cust = { customer: { select: { name: true } } } as const;
  await Promise.all([
    put("Order", (where) => db.order.findMany({ where, select: { id: true, ...cust } }), (x) => x.customer.name),
    put("Trip", (where) => db.trip.findMany({ where, select: { id: true, order: { select: cust }, vehicle: { select: { plate: true } } } }), (x) => join(x.order.customer.name, x.vehicle.plate)),
    put("Customer", (where) => db.customer.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("CustomerCrm", (where) => db.customer.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("Supplier", (where) => db.supplier.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("Employee", (where) => db.employee.findMany({ where, select: { id: true, fullName: true } }), (x) => x.fullName),
    put("User", (where) => db.user.findMany({ where, select: { id: true, fullName: true } }), (x) => x.fullName),
    put("Product", (where) => db.product.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("Material", (where) => db.material.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("Vehicle", (where) => db.vehicle.findMany({ where, select: { id: true, plate: true } }), (x) => x.plate),
    put("Brigade", (where) => db.brigade.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    put("GoodsReceipt", (where) => db.goodsReceipt.findMany({ where, select: { id: true, supplier: { select: { name: true } } } }), (x) => x.supplier.name),
    put("RealizationEntry", (where) => db.realizationEntry.findMany({ where, select: { id: true, customerName: true, productName: true } }), (x) => join(x.customerName, x.productName)),
    put("CashTransaction", (where) => db.cashTransaction.findMany({ where, select: { id: true, amount: true, category: true, counterparty: true } }), (x) => join(money(x.amount), x.category, x.counterparty)),
    put("LogisticsEntry", (where) => db.logisticsEntry.findMany({ where, select: { id: true, driver: { select: { fullName: true } }, vehicle: { select: { plate: true } } } }), (x) => join(x.driver?.fullName, x.vehicle?.plate)),
    put("LogisticsTx", (where) => db.logisticsTx.findMany({ where, select: { id: true, amount: true, category: true } }), (x) => join(money(x.amount), x.category)),
    put("Waybill", (where) => db.waybill.findMany({ where, select: { id: true, customerName: true, destination: true } }), (x) => x.customerName ?? x.destination),
    put("Payment", (where) => db.payment.findMany({ where, select: { id: true, amount: true, ...cust } }), (x) => join(x.customer.name, money(x.amount))),
    put("Invoice", (where) => db.invoice.findMany({ where, select: { id: true, amount: true, ...cust } }), (x) => join(x.customer.name, money(x.amount))),
    put("CrmContact", (where) => db.crmContact.findMany({ where, select: { id: true, ...cust } }), (x) => x.customer.name),
    put("CrmTask", (where) => db.crmTask.findMany({ where, select: { id: true, ...cust } }), (x) => x.customer.name),
    put("CrmDeal", (where) => db.crmDeal.findMany({ where, select: { id: true, name: true, ...cust } }), (x) => join(x.customer.name, x.name)),
    put("StockMove", (where) => db.stockMove.findMany({ where, select: { id: true, material: { select: { name: true } }, product: { select: { name: true } } } }), (x) => x.material?.name ?? x.product?.name),
    put("BrigadeTask", (where) => db.brigadeTask.findMany({ where, select: { id: true, brigade: { select: { name: true } } } }), (x) => x.brigade.name),
    put("BrigadeMove", (where) => db.brigadeMove.findMany({ where, select: { id: true, brigade: { select: { name: true } }, material: { select: { name: true } } } }), (x) => join(x.brigade.name, x.material.name)),
    put("ProductDefect", (where) => db.productDefect.findMany({ where, select: { id: true, product: { select: { name: true } } } }), (x) => x.product.name),
    put("FuelLog", (where) => db.fuelLog.findMany({ where, select: { id: true, amount: true, vehicle: { select: { plate: true } } } }), (x) => join(x.vehicle.plate, money(x.amount))),
    put("Attendance", (where) => db.attendance.findMany({ where, select: { id: true, employee: { select: { fullName: true } } } }), (x) => x.employee.fullName),
  ]);
  return out;
}
