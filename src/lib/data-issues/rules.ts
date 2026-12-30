import { createHash } from "node:crypto";
import type { Role } from "@/generated/prisma";
import { db } from "@/lib/db";
import { customerNameKey } from "@/lib/customer-name";
import { nameStem, nearlySame } from "@/lib/customer-phone";
import { dateRu, fmtNum, isoDate, money, qty } from "@/lib/format";
import { PAY_GROUPS } from "@/lib/order-day-sheet";
import { STOCK_EPS } from "@/lib/stock-lock";
import { ttnKey } from "@/lib/ttn-key";
import { unlinkedPayments } from "@/lib/unlinked-payments";
import type { IssueDiff, IssueKind, IssueRule } from "./kinds";
import { waybillNoText } from "@/lib/waybill-no";

/**
 * Nazorat agentining qoidalari — FAQAT O'QIYDI. Har qoida hujjatlarni qatorma-qator solishtirib, farqlar ro'yxatini qaytaradi;
 * jadvalga yozish, mas'ul va xabar — `sync.ts`, `watch.ts`. Qiymatlar 28.12.2026 da prod nusxasida o'lchangan.
 */
export type Found = {
  key: string; rule: IssueRule; kind: IssueKind; severity: "crit" | "warn"; title: string; href: string; hrefB?: string;
  diffs: IssueDiff[]; hash: string; docDate: Date;
  /** Mas'ul nomzodlari, birinchi mosi olinadi; hech biri bo'lmasa — `role` */
  people: (string | null | undefined)[]; role: Role;
};

/** Kirim narxi shu material medianasidan necha barobar farq qilsa shubhali; mediana uchun kamida shuncha kirim kerak. */
export const PRICE_FACTOR = 5;
export const PRICE_MIN_DOCS = 4;

const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 24);
const payLabel = (k: string) => PAY_GROUPS.find((g) => g.key === k)?.label ?? k;
const price = (v: { toString(): string }) => fmtNum(v, 3);

const digits = (s: string) => s.replace(/\D/g, "");
/** Bitta mijoz: nomi mos yoki faqat imlosi farq qiladi («Eco Karon» — «Eco Karton»). Raqami boshqa bo'lsa — boshqa mijoz («Yangiyol 8172»). */
export const sameCustomer = (a: string, b: string) =>
  customerNameKey(a) === customerNameKey(b) || (digits(a) === digits(b) && !!nameStem(a) && nearlySame(nameStem(a), nameStem(b)));

/** Yozilgan TTN qatori ↔ undan tushgan realizatsiya qatori. Bitta TTN — bitta farq. */
export async function ttnRule(from: Date): Promise<Found[]> {
  const ws = await db.waybill.findMany({
    where: { status: "POSTED", toWarehouseId: null, date: { gte: from } },
    select: { id: true, no: true, date: true, customerName: true, payGroup: true, createdById: true, lines: { orderBy: { pos: "asc" }, select: { productName: true, qty: true, price: true, realizationEntryId: true } } },
  });
  const ids = ws.flatMap((w) => w.lines.flatMap((l) => (l.realizationEntryId ? [l.realizationEntryId] : [])));
  if (!ws.length) return [];
  const [entries, edits] = await Promise.all([
    db.realizationEntry.findMany({
      where: { id: { in: ids }, cancelledAt: null },
      select: { id: true, date: true, ttn: true, qty: true, price: true, payGroup: true, customerName: true, customer: { select: { name: true, aliases: true } } },
    }),
    db.auditLog.findMany({ where: { entity: "RealizationEntry", entityId: { in: ids }, action: { in: ["UPDATE", "DELETE"] } }, orderBy: { createdAt: "desc" }, select: { entityId: true, userId: true } }),
  ]);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const editors = new Map<string, string[]>();
  for (const a of edits) editors.set(a.entityId, [...(editors.get(a.entityId) ?? []), a.userId]);

  const out: Found[] = [];
  for (const w of ws) {
    const diffs: IssueDiff[] = [], lost: IssueDiff[] = [], raw: unknown[] = [], people: string[] = [];
    const many = w.lines.length > 1;
    let crit = false, realTtn = w.no, realDay = w.date;
    const seen = new Set<string>();
    // Hujjat darajasidagi maydon (sana, mijoz…) har qatorda takrorlanmasin
    const doc = (field: string, a: string, b: string) => { if (!seen.has(`${field}|${b}`)) { seen.add(`${field}|${b}`); diffs.push({ field, a, b }); } };
    for (const l of w.lines) {
      const id = l.realizationEntryId, e = id ? byId.get(id) : undefined;
      const before = diffs.length + lost.length;
      if (!e) {
        lost.push({ field: l.productName, a: qty(l.qty) });
        raw.push([l.productName, String(l.qty), null]);
      } else {
        const name = (f: string) => (many ? `${l.productName}: ${f}` : f);
        if (!l.qty.equals(e.qty)) { diffs.push({ field: name("miqdor"), a: qty(l.qty), b: qty(e.qty) }); crit = true; }
        if (!l.price.equals(e.price)) { diffs.push({ field: name("narx"), a: price(l.price), b: price(e.price) }); crit = true; }
        if (isoDate(w.date) !== isoDate(e.date)) doc("sana", dateRu(w.date), dateRu(e.date));
        if (ttnKey(w.no) !== ttnKey(e.ttn)) doc("TTN raqami", w.no, e.ttn || "—");
        if (w.payGroup !== e.payGroup) doc("to'lov turi", payLabel(w.payGroup), payLabel(e.payGroup));
        const names = [e.customerName, ...(e.customer ? [e.customer.name, ...e.customer.aliases] : [])];
        if (!names.some((n) => sameCustomer(n, w.customerName))) { doc("mijoz", w.customerName, e.customer?.name ?? e.customerName); crit = true; }
        realTtn = e.ttn || w.no; realDay = e.date;
      }
      if (diffs.length + lost.length > before && id) people.push(...(editors.get(id) ?? []));
    }
    if (!diffs.length && !lost.length) continue;
    const base = { rule: "ttn" as const, title: `TTN №${waybillNoText(w)} · ${w.customerName}`, href: `/logistika/ttn/${w.id}`, docDate: w.date, people: [...people, w.createdById], role: "LOGISTICS" as const };
    if (lost.length) out.push({ ...base, key: `ttn_yoq:${w.id}`, kind: "ttn_yoq", severity: "crit", diffs: lost, hash: hashOf(raw) });
    if (diffs.length) {
      const day = isoDate(realDay);
      out.push({ ...base, key: `ttn:${w.id}`, kind: "ttn_farq", severity: crit ? "crit" : "warn", diffs, hash: hashOf(diffs), hrefB: `/sales/realizatsiya?from=${day}&to=${day}&q=${encodeURIComponent(realTtn)}` });
    }
  }
  return out;
}

/** «Savdo» kirimi bor, mijozi yo'q — qarz kamaymagan. Sana chegarasi yo'q: har biri mijoz qarzini noto'g'ri ko'rsatadi. */
export async function paymentRule(): Promise<Found[]> {
  const rows = await unlinkedPayments();
  const by = new Map((await db.cashTransaction.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { id: true, createdById: true } })).map((t) => [t.id, t.createdById]));
  return rows.map((r) => ({
    key: `tolov:${r.id}`, rule: "tolov", kind: "tolov", severity: "crit", title: `${dateRu(r.date)} · ${money(r.amount)}`, href: "/payments/boglanmagan",
    diffs: [
      { field: "Kimdan", a: r.who || r.note || "yozilmagan" }, { field: "Hisob", a: r.account },
      ...(r.hint ? [{ field: r.hint.sure ? "Mos mijoz" : "O'xshash mijoz", a: r.hint.name }] : []),
    ],
    hash: hashOf([r.amount, r.who, r.note]), docDate: r.date, people: [by.get(r.id)], role: "CASHIER",
  }));
}

/** Kirim narxi materialning odatdagi (mediana) narxidan keskin farq qiladi: kg/tonna yoki nol xatosi belgisi. */
export async function receiptPriceRule(from: Date): Promise<Found[]> {
  const items = await db.goodsReceiptItem.findMany({
    where: { price: { gt: 0 }, receipt: { cancelledAt: null } },
    select: { id: true, receiptId: true, materialId: true, price: true, qty: true, material: { select: { name: true, unit: true } }, receipt: { select: { docNo: true, date: true, createdById: true, supplier: { select: { name: true } } } } },
    orderBy: { id: "asc" },
  });
  const prices = new Map<string, number[]>();
  for (const i of items) prices.set(i.materialId, [...(prices.get(i.materialId) ?? []), Number(i.price)]);
  const median = new Map<string, number>();
  for (const [m, list] of prices) {
    if (list.length < PRICE_MIN_DOCS) continue;
    list.sort((a, b) => a - b);
    const h = list.length >> 1;
    median.set(m, list.length % 2 ? list[h] : (list[h - 1] + list[h]) / 2);
  }
  const out = new Map<string, Found>();
  for (const i of items) {
    const med = median.get(i.materialId), p = Number(i.price);
    if (!med || i.receipt.date < from || (p < med * PRICE_FACTOR && p > med / PRICE_FACTOR)) continue;
    const key = `kirim_narx:${i.receiptId}:${i.materialId}`;
    if (out.has(key)) continue;
    out.set(key, {
      key, rule: "kirim_narx", kind: "kirim_narx", severity: "crit", title: `${i.material.name} · ${i.receipt.supplier.name}`, href: `/receipts/${i.receiptId}`,
      diffs: [{ field: "Narx", a: `${money(i.price)} / ${i.material.unit}` }, { field: "Odatda", a: `${money(med)} / ${i.material.unit}` }, { field: "Miqdor", a: `${qty(i.qty)} ${i.material.unit}` }],
      // Mediana yangi kirimlar bilan siljiydi — izga kirmaydi, aks holda «xato emas» javobi bekor bo'lib ketardi
      hash: hashOf([p, String(i.qty)]), docDate: i.receipt.date, people: [i.receipt.createdById], role: "WAREHOUSE",
    });
  }
  return [...out.values()];
}

/** Bir ta'minotchi, bir TTN, bir xil material va miqdor — ikki xil kirimda. */
export async function receiptTwinRule(from: Date): Promise<Found[]> {
  const rs = await db.goodsReceipt.findMany({
    where: { cancelledAt: null, waybillNo: { not: null }, date: { gte: from } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, docNo: true, date: true, waybillNo: true, supplierId: true, createdById: true, supplier: { select: { name: true } }, items: { select: { materialId: true, qty: true, material: { select: { name: true, unit: true } } } } },
  });
  type R = (typeof rs)[number];
  const first = new Map<string, R>();
  const pairs = new Map<string, { a: R; b: R; same: IssueDiff[]; raw: string[] }>();
  for (const r of rs) {
    const no = ttnKey(r.waybillNo);
    if (!no) continue;
    for (const i of r.items) {
      const k = `${r.supplierId}|${no}|${i.materialId}|${i.qty}`;
      const a = first.get(k);
      if (!a) { first.set(k, r); continue; }
      if (a.id === r.id) continue;
      const pk = `${a.id}:${r.id}`;
      const p = pairs.get(pk) ?? { a, b: r, same: [], raw: [] };
      const t = `${qty(i.qty)} ${i.material.unit}`;
      p.same.push({ field: i.material.name, a: t, b: t });
      p.raw.push(`${i.materialId}|${i.qty}`);
      pairs.set(pk, p);
    }
  }
  return [...pairs].map(([pk, { a, b, same, raw }]) => ({
    key: `kirim_takror:${pk}`, rule: "kirim_takror", kind: "kirim_takror", severity: "crit", title: `TTN №${b.waybillNo} · ${b.supplier.name}`,
    href: `/receipts/${a.id}`, hrefB: `/receipts/${b.id}`, diffs: [{ field: "Sana", a: dateRu(a.date), b: dateRu(b.date) }, ...same],
    hash: hashOf(raw.sort()), docDate: a.date, people: [b.createdById, a.createdById], role: "WAREHOUSE",
  }));
}

/**
 * Qo'riqchi: hujjat bilan sklad jurnali bitta tranzaksiyada yoziladi, shuning uchun farq — dastur xatosi belgisi (faqat direktorga).
 * Realizatsiyada chiqimi umuman yo'q qator hisobga olinmaydi: reys chiqargan yoki sklad hisobi boshlangan sanadan oldingi bo'lishi mumkin.
 */
export async function stockGuardRule(from: Date): Promise<Found[]> {
  const [receipts, sales] = await Promise.all([
    db.$queryRaw<{ id: string; docNo: string; date: Date; name: string; unit: string; want: number; have: number }[]>`
      SELECT r.id, r."docNo", r.date, m.name, m.unit, d.want::float8 AS want, COALESCE(s.have, 0)::float8 AS have
      FROM (SELECT "receiptId", "materialId", SUM(qty) AS want FROM "GoodsReceiptItem" GROUP BY 1, 2) d
      JOIN "GoodsReceipt" r ON r.id = d."receiptId" AND r."cancelledAt" IS NULL AND r.date >= ${from}
      JOIN "Material" m ON m.id = d."materialId"
      LEFT JOIN (SELECT "refId", "materialId", SUM(qty) AS have FROM "StockMove" WHERE "refType" = 'GoodsReceipt' AND type = 'RECEIPT' GROUP BY 1, 2) s
        ON s."refId" = r.id AND s."materialId" = d."materialId"
      WHERE ABS(d.want - COALESCE(s.have, 0)) > ${STOCK_EPS}`,
    db.$queryRaw<{ id: string; date: Date; ttn: string | null; name: string; unit: string; want: number; have: number }[]>`
      SELECT e.id, e.date, e.ttn, p.name, p.unit, e.qty::float8 AS want, -s.have::float8 AS have
      FROM "RealizationEntry" e
      JOIN "Product" p ON p.id = e."productId" AND p.unit <> 'm3'
      JOIN (SELECT "refId", SUM(qty) AS have FROM "StockMove" WHERE "refType" = 'RealizationEntry' GROUP BY 1) s ON s."refId" = e.id
      WHERE e."cancelledAt" IS NULL AND e.date >= ${from} AND ABS(s.have) > ${STOCK_EPS} AND ABS(e.qty + s.have) > ${STOCK_EPS}`,
  ]);
  const make = (key: string, title: string, href: string, r: { date: Date; name: string; unit: string; want: number; have: number }): Found => ({
    key, rule: "sklad", kind: "sklad", severity: "crit", title, href, diffs: [{ field: r.name, a: `${qty(r.want)} ${r.unit}`, b: `${qty(r.have)} ${r.unit}` }],
    hash: hashOf([r.want, r.have]), docDate: r.date, people: [], role: "DIRECTOR",
  });
  return [
    ...receipts.map((r) => make(`sklad:k:${r.id}:${r.name}`, `Kirim · ${dateRu(r.date)}`, `/receipts/${r.id}`, r)),
    ...sales.map((r) => { const d = isoDate(r.date); return make(`sklad:r:${r.id}`, `Realizatsiya · TTN ${r.ttn || "—"}`, `/sales/realizatsiya?from=${d}&to=${d}&q=${encodeURIComponent(r.ttn ?? "")}`, r); }),
  ];
}

export const RULES: Record<IssueRule, (from: Date) => Promise<Found[]>> = {
  ttn: ttnRule, tolov: () => paymentRule(), kirim_narx: receiptPriceRule, kirim_takror: receiptTwinRule, sklad: stockGuardRule,
};
