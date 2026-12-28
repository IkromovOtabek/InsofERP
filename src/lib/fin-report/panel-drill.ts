import { own, sortDrill, DRILL_LIMIT, type Drill } from "@/lib/drill";
import { date } from "@/lib/format";
import { debtItems } from "./balance";
import type { Panel } from "./panel";
import { r2 } from "./rows";

/**
 * Bosh sahifadagi «Bizning qarzimiz» kartasining manbasi (`?drill=payable`): ta'minotchilarga qarz, bank kreditlari, olingan qarzlar
 * va mijozlar avansi; har biri bosilsa (`?drill=liab:…`) — kimga qancha. Qiymatlar kartaning o'zidagi hisobdan (`panel.ts`) olinadi.
 * `page` — shu ro'yxatni ko'rsatadigan sahifa: u yopiq bo'lgan foydalanuvchiga ro'yxat ham ochilmaydi, faqat jami summa ko'rinadi.
 */
const PARTS: Record<string, { label: string; page: string; value: (p: Panel) => number }> = {
  "liab:sup": { label: "Ta'minotchilarga qarz", page: "/bi-tahlil/mijozlar/taminotchilar", value: (p) => p.debts.supplierDebt },
  "liab:bank": { label: "Bank kreditlari", page: "/moliya/kreditlar", value: (p) => p.debts.bankLoans },
  "liab:borrow": { label: "Olingan qarzlar", page: "/moliya/kreditlar", value: (p) => p.debts.borrowed },
  "liab:adv": { label: "Mijozlar avansi (pul olingan, mahsulot berilmagan)", page: "/bi-tahlil/mijozlar/xaridorlar", value: (p) => r2(p.debts.cashCustomers[1] + p.debts.bankCustomers[1]) },
};
const TOTAL = "payable";

/** Tarkibdagi qator bosiladimi: ro'yxati bor va sahifasi foydalanuvchiga ochiq. */
export const payablePartOpen = (key: string, allow?: (href: string) => boolean) => { const x = own(PARTS, key); return !!x && (!allow || allow(x.page)); };

export async function payableDrill(p: Panel, key: string | undefined, allow?: (href: string) => boolean): Promise<Drill | null> {
  if (!key) return null;
  const period = `${date(p.day)} holatiga`;
  if (key === TOTAL) {
    return {
      title: "Bizning qarzimiz", period, value: p.kpi.payable, items: [],
      parts: Object.entries(PARTS).map(([k, x]) => ({ key: k, label: x.label, value: x.value(p) })),
      note: "Quyidagi qatorlar yig'indisi. Har birini bosib, kimga qancha qarz ekanini ko'ring.",
    };
  }
  if (!payablePartOpen(key, allow)) return null;
  const x = PARTS[key]!;
  const next = new Date(p.day); next.setDate(next.getDate() + 1);
  const all = sortDrill((await debtItems(key, next, true)).filter((i) => Math.abs(i.amount) >= 0.005).map((i) => (i.href && allow && !allow(i.href) ? { ...i, href: undefined } : i)));
  return { title: x.label, period, value: x.value(p), parts: [], items: all.slice(0, DRILL_LIMIT), note: all.length > DRILL_LIMIT ? `${all.length} tadan ${DRILL_LIMIT} tasi ko'rsatildi — jami summaga hammasi kirgan.` : undefined };
}
