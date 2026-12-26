import { db } from "./db";
import { matchKey } from "./excel";
import { isStaffSettleCategory, SALES_CATEGORY } from "./cash-categories";
import { isPlaceName, nameStem, PHONE_SELECT, phonesOf } from "./customer-phone";
import { phonesInText } from "./phone";

/**
 * Kontragent matni → mijoz / yetkazuvchi (kassa Excel importi va `scripts/kontragent-boglash.ts`).
 * Kassa yozuvi qarzga faqat `customerId` / `supplierId` bilan tushadi (`lib/receivables.ts`, `fin-report/balance.ts`);
 * «Kontragent» matnining o'zi hisobga kirmaydi — shu modul nomi aniq mos kelganini bog'laydi:
 *  · kirim — mijoz (qarz to'lovi); mijoz topilmasa — yetkazuvchi (undan qaytgan pul);
 *  · chiqim — yetkazuvchi (unga to'lov); manba «Sotib oluvchi pulini qaytarish» (CUSTOMER_REFUND) bo'lsa — mijoz;
 *  · «Savdo» kirimi — faqat mijoz to'lovi, yetkazuvchiga bog'lanmaydi;
 *  · xodim bilan hisob-kitob manbalari bog'lanmaydi.
 * Mijoz (2026-12-26): avval matndagi telefon («Yangiyo'l (90 123 45 67)»), keyin nom. Telefon va nom boshqa-boshqa kartani
 * ko'rsatsa — bog'lanmaydi. Faqat hudud nomi («Chinoz») yoki bir necha mijozda uchraydigan raqamsiz nom — noaniq.
 * Nom yoki boshqa nomi (alias) bo'yicha, kirill/lotin farqsiz (`matchKey`). Bir xil kalitli ikki yozuv — noaniq, bog'lanmaydi.
 */

export type Party = { id: string; name: string };
/** kalit → yozuv; `null` — bir nechta mos keladi (noaniq). */
export type PartyMap = Map<string, Party | null>;
export type PartyIndex = {
  customers: PartyMap; suppliers: PartyMap;
  /** Telefon → egasi; `null` — bir nechta kartada */
  phones: PartyMap;
  /** Nomning so'z qismi (`nameStem`) → nechta mijozda */
  stems: Map<string, number>;
};

function index(list: { id: string; name: string; aliases?: string[] }[]): PartyMap {
  const m: PartyMap = new Map();
  for (const x of list) {
    for (const n of [x.name, ...(x.aliases ?? [])]) {
      const k = matchKey(n);
      if (!k) continue;
      m.set(k, m.has(k) && m.get(k)?.id !== x.id ? null : { id: x.id, name: x.name });
    }
  }
  return m;
}

export async function loadPartyIndex(): Promise<PartyIndex> {
  const [customers, suppliers] = await Promise.all([
    db.customer.findMany({ where: { isInternal: false }, select: PHONE_SELECT }),
    db.supplier.findMany({ select: { id: true, name: true } }),
  ]);
  const phones: PartyMap = new Map();
  const stems = new Map<string, number>();
  for (const c of customers) {
    for (const p of phonesOf(c)) phones.set(p, phones.has(p) ? null : { id: c.id, name: c.name });
    for (const k of new Set([c.name, ...c.aliases].map(nameStem))) if (k) stems.set(k, (stems.get(k) ?? 0) + 1);
  }
  return { customers: index(customers), suppliers: index(suppliers), phones, stems };
}

/** Kontragent matnidan mijoz: telefon, keyin nom (yuqoridagi izoh). `undefined` — topilmadi, `null` — noaniq. */
export function findPayer(idx: PartyIndex, raw: string | null | undefined): Party | null | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  let byName = findParty(idx.customers, text);
  if (byName && !/\d/.test(text) && (isPlaceName(text) || (idx.stems.get(nameStem(text)) ?? 0) > 1)) byName = null;
  const hits = phonesInText(text).map((p) => idx.phones.get(p)).filter((x) => x !== undefined);
  if (!hits.length) return byName;
  if (hits.includes(null)) return byName ?? null;
  const ids = new Set(hits.map((x) => x!.id));
  if (byName) ids.add(byName.id);
  return ids.size === 1 ? hits[0]! : null;
}

/** `undefined` — topilmadi, `null` — noaniq (bir nechta). */
export const findParty = (m: PartyMap, raw: string | null | undefined): Party | null | undefined => {
  const k = raw ? matchKey(raw) : "";
  return k ? m.get(k) : undefined;
};

export type AutoLink = { customerId: string; supplierId?: undefined } | { supplierId: string; customerId?: undefined };

/** Kontragent matnidan avtomatik bog'lash qoidasi (yuqoridagi izoh). Mos kelmasa — null. */
export function autoLink(idx: PartyIndex, t: { type: "INCOME" | "EXPENSE"; counterparty: string | null | undefined; category: string; refund: boolean }): AutoLink | null {
  if (!t.counterparty?.trim() || isStaffSettleCategory(t.category)) return null;
  const cust = findPayer(idx, t.counterparty);
  const sup = findParty(idx.suppliers, t.counterparty);
  if (t.type === "INCOME") {
    if (cust) return { customerId: cust.id };
    if (cust === undefined && sup && t.category !== SALES_CATEGORY) return { supplierId: sup.id };
    return null;
  }
  if (t.refund) return cust ? { customerId: cust.id } : null;
  return sup ? { supplierId: sup.id } : null;
}
