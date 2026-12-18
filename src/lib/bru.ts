import { db } from "@/lib/db";
import { activeBrus } from "@/lib/brigades";

/**
 * Zayavkaning beton (m³) qatori qaysi BRU dan (Brigade.isBru) — `OrderItem.bruId`. Qator ro'yxatini joyida to'g'rilaydi:
 *   · dona mahsulot qatorida BRU bo'lmaydi (null);
 *   · beton qatorida tanlangan BRU faol BRU bo'lsin (`keep` — tahrirda shu qatorda avval saqlangan, nofaol bo'lib qolgan BRU);
 *   · tanlanmagan: yagona faol BRU bo'lsa — o'sha; bir nechta bo'lsa `required` (veb formalar) — xato, aks holda (mobil, import) bo'sh.
 * `bruId: undefined` tahrirda — forma yubormagan, qator BRU si o'zgarmaydi. Xato matni o'zbekcha, aks holda null.
 */
export async function applyBru(
  items: { id?: string | null; productId: string; bruId?: string | null }[],
  opts: { required: boolean; editing?: boolean; keep?: ReadonlyMap<string, { productId: string; bruId: string | null }> },
): Promise<string | null> {
  if (!items.length) return null;
  const [products, brus] = await Promise.all([
    db.product.findMany({ where: { id: { in: [...new Set(items.map((i) => i.productId))] } }, select: { id: true, unit: true, name: true } }),
    activeBrus(),
  ]);
  const prod = new Map(products.map((p) => [p.id, p]));
  const active = new Set(brus.map((b) => b.id));
  for (const i of items) {
    const p = prod.get(i.productId);
    if (!p) continue; // mahsulot tekshiruvi chaqiruvchida
    if (p.unit !== "m3") { if (i.bruId !== undefined || !opts.editing) i.bruId = null; continue; }
    if (opts.editing && i.bruId === undefined) continue;
    if (i.bruId) {
      const prev = i.id ? opts.keep?.get(i.id) : undefined;
      if (!active.has(i.bruId) && !(prev?.bruId === i.bruId && prev.productId === i.productId)) return `${p.name}: tanlangan BRU topilmadi yoki nofaol — qayta tanlang`;
      continue;
    }
    if (opts.required && active.size > 1) return `${p.name}: beton qaysi BRU dan olinishini tanlang`;
    i.bruId = active.size === 1 ? [...active][0]! : null;
  }
  return null;
}

/**
 * Dona qatorining ortish joyi — brigada (`OrderItem.loadBrigadeId`; beton uchun ortish joyi — BRU, `applyBru`). Joyida to'g'rilaydi:
 *   · beton (m³) qatorida — null;
 *   · tanlangan brigada faol, BRU bo'lmagan brigada bo'lsin;
 *   · `required` (Yangi zayavka formasi) — tanlanmagan dona qator saqlanmaydi; boshqa yo'llarda (mobil, import, Excel ko'rinish) ixtiyoriy.
 */
export async function applyLoadBrigade(
  items: { productId: string; loadBrigadeId?: string | null }[],
  opts: { required: boolean },
): Promise<string | null> {
  if (!items.length) return null;
  const ids = [...new Set(items.map((i) => i.loadBrigadeId).filter((x): x is string => !!x))];
  const [products, brigades] = await Promise.all([
    db.product.findMany({ where: { id: { in: [...new Set(items.map((i) => i.productId))] } }, select: { id: true, unit: true, name: true } }),
    ids.length ? db.brigade.findMany({ where: { id: { in: ids }, isActive: true, isBru: false }, select: { id: true } }) : [],
  ]);
  const prod = new Map(products.map((p) => [p.id, p]));
  const ok = new Set(brigades.map((b) => b.id));
  for (const i of items) {
    const p = prod.get(i.productId);
    if (!p) continue;
    if (p.unit === "m3") { i.loadBrigadeId = null; continue; }
    if (i.loadBrigadeId) {
      if (!ok.has(i.loadBrigadeId)) return `${p.name}: tanlangan ortish joyi (brigada) topilmadi yoki nofaol — qayta tanlang`;
      continue;
    }
    i.loadBrigadeId = null;
    if (opts.required) return `${p.name}: ortish joyini (brigadani) tanlang — usiz zayavka saqlanmaydi`;
  }
  return null;
}
