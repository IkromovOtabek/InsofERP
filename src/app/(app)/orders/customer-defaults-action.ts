"use server";

import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { noteInfo } from "@/lib/order-day-sheet";
import { withoutNds } from "@/lib/nds";

/**
 * Mijoz tanlanganda zayavka qatoriga tushadigan ma'lumot («Excel ko'rinish» varag'i): qabul qiluvchi, telefon, obyekt
 * (oxirgi zayavkadagi) va har mahsulotning shu mijozga oxirgi narxi (QQS'siz). Manba tartibi: oxirgi zayavka izohidagi
 * «Qabul qiluvchi» → obyekt kontakti → mijoz kartasi (mas'ul shaxs, telefon).
 */
export type CustomerDefaults = {
  receiver: string | null; phone: string | null;
  /** Oxirgi zayavka obyekti (faol bo'lsa) — mijoz obyektlari ro'yxatidagi id */
  siteId: string | null;
  /** Oxirgi zayavka: raqami va sanasi (ISO) — katak ostidagi izoh uchun */
  last: { orderNo: string; date: string } | null;
  /** mahsulot id → shu mijozga oxirgi narx (QQS'siz) */
  prices: Record<string, number>;
  /** mahsulot id → oxirgi narx qaysi zayavkadan (raqami, yetkazish sanasi ISO) — katak ostidagi izoh uchun */
  priceFrom: Record<string, { orderNo: string; date: string }>;
  /**
   * Oxirgi zayavka mazmuni — «Yangi zayavka» formasi bo'sh bo'lsa qatorlar shu bilan to'ldiriladi (sotuvchi har safar qaytadan
   * yozib o'tirmasin). Narx QQS'siz; bir xil mahsulot+blok+BRU qatorlari qo'shiladi. Brigada ombori ko'chirilmaydi —
   * u qoldiqqa bog'liq, har zayavkada yangidan tanlanadi.
   */
  lastOrder: { items: { productId: string; qty: number; price: number; nds: boolean; block: string; bruId: string; loadBrigadeId: string }[]; needsPump: boolean; needsDelivery: boolean } | null;
};

export async function customerDefaults(customerId: string): Promise<CustomerDefaults | null> {
  const s = await requirePage("/orders");
  if (!canDo(s, "orders", "excel") && !canDo(s, "orders", "create")) return null;
  if (typeof customerId !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(customerId)) return null;
  const [c, orders] = await Promise.all([
    db.customer.findUnique({ where: { id: customerId }, select: { phone: true, contactPerson: true } }),
    db.order.findMany({
      where: { customerId, kind: "SALE", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 30,
      select: {
        orderNo: true, deliveryDate: true, note: true, needsPump: true, needsDelivery: true,
        site: { select: { id: true, isActive: true, contactName: true, contactPhone: true } },
        items: { select: { productId: true, price: true, nds: true, qtyM3: true, bruId: true, loadBrigadeId: true, block: { select: { name: true } } }, orderBy: { id: "asc" } },
      },
    }),
  ]);
  if (!c) return null;
  const last = orders[0] ?? null;
  const ni = noteInfo(last?.note ?? null);
  const prices: Record<string, number> = {};
  const priceFrom: CustomerDefaults["priceFrom"] = {};
  for (const o of orders) for (const i of o.items) {
    if (i.productId in prices) continue; // eng yangi zayavkadagisi
    prices[i.productId] = i.nds ? withoutNds(Number(i.price)) : Number(i.price);
    priceFrom[i.productId] = { orderNo: o.orderNo, date: o.deliveryDate.toISOString() };
  }
  const merged = new Map<string, NonNullable<CustomerDefaults["lastOrder"]>["items"][number]>();
  for (const i of last?.items ?? []) {
    const k = `${i.productId}|${i.block?.name ?? ""}|${i.bruId ?? ""}`;
    const prev = merged.get(k);
    if (prev) { prev.qty = Math.round((prev.qty + Number(i.qtyM3)) * 1000) / 1000; continue; }
    merged.set(k, { productId: i.productId, qty: Number(i.qtyM3), price: i.nds ? withoutNds(Number(i.price)) : Number(i.price), nds: i.nds, block: i.block?.name ?? "", bruId: i.bruId ?? "", loadBrigadeId: i.loadBrigadeId ?? "" });
  }
  return {
    lastOrder: last ? { items: [...merged.values()], needsPump: last.needsPump, needsDelivery: last.needsDelivery } : null,
    receiver: ni.receiver || last?.site?.contactName || c.contactPerson || null,
    phone: ni.phone || last?.site?.contactPhone || c.phone || null,
    siteId: last?.site?.isActive ? last.site.id : null,
    last: last ? { orderNo: last.orderNo, date: last.deliveryDate.toISOString() } : null,
    prices,
    priceFrom,
  };
}
