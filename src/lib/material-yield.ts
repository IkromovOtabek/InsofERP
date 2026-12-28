import { db } from "./db";
import { activeRecipes } from "./fin-report/cost";
import { CONSUME_TYPES } from "./material-usage";
import { madeWhere } from "./yard-month";
import { bruBalance } from "./bru-usage";
import { bruResolver } from "./bru-sales";
import { brigadeLabel, isBruName } from "./issue-target";

/**
 * Xomashyo samaradorligi (Ishlab chiqarish → Umumiy ko'rinish → «Xomashyo: sarf va yetishmovchilik xavfi»): davrda hamma joyga
 * chiqim qilingan xomashyodan retsept bo'yicha qancha mahsulot chiqishi mumkin edi va haqiqatda qancha chiqdi.
 *
 *  · Chiqim — `CONSUME_TYPES` (zames + brigadaga berilgan + «Chiqim» − qaytgan). Bekor qilingani (asl + teskarisi) kirmaydi.
 *  · Normasi — chiqarilgan mahsulot × faol retsept: brigada mahsuloti (`madeWhere`), zames va BRU'da sotilgan beton (`bruUsage`).
 *    Retseptdagi mahsulot-ingredient yoyilmaydi — uning xomashyosi o'z zamesida hisoblangan.
 *  · Samaradorlik = norma ÷ chiqim. 100% dan ko'p — oldin berilgani ishlatilgan yoki retsept normasi haqiqiysidan katta.
 *  · Brigada skladdan olganidan ko'p ishlatgan bo'lsa, qolgani BRU'dan tayyor beton bo'lib kelgan: farqi BRU sarfiga yoziladi (`forBrigades`).
 * Faqat ko'rsatish uchun: sklad qoldig'i va tannarx o'zgarmaydi. BRU qoldig'i — `bruBalance` («Qayerda qancha» bilan bir xil son).
 */

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
type Bag = Map<string, number>;
type UnitQty = { unit: string; qty: number };
const add = (b: Bag, k: string, q: number) => void b.set(k, (b.get(k) ?? 0) + q);
const sub = (m: Map<string, Bag>, k: string): Bag => { let b = m.get(k); if (!b) m.set(k, b = new Map()); return b; };

const BRU = "bru", ZAMES = "zames", YARD = "yard";

export type YieldSummary = {
  issued: number;
  /** Chiqarilgan mahsulotga norma bo'yicha ketishi kerak bo'lgani; null — faol retseptlarda bu xomashyo yo'q */
  norm: number | null;
  /** norma ÷ chiqim, %; chiqim yoki norma yo'q — null */
  pct: number | null;
  made: UnitQty[];
  /** Shu tarkibda chiqim qilinganidan chiqishi mumkin bo'lgani; samaradorlik 100% dan oshsa — bo'sh (chiqim to'liq yozilmagan yoki oldingi qoldiq) */
  possible: UnitQty[];
};
export type YieldProduct = {
  id: string; name: string; unit: string; per: number; made: number;
  /** Ochiq topshiriqlarda qolgani */
  open: number;
  /** Davrda berilganidan / hozirgi qoldiqdan nechta chiqadi (faqat shu xomashyo bo'yicha) */
  fromIssued: number | null; fromNow: number | null;
  /** Qoldiqdagi hamma xomashyo bilan nechta chiqadi va qaysi biri cheklaydi */
  full: { qty: number; by: string } | null;
};
export type YieldPlace = {
  key: string; kind: "bru" | "brigade" | "zames" | "yard" | "sklad"; name: string;
  issued: number; norm: number; pct: number | null; now: number | null;
  /** Brigada: skladdan olganidan ortig'i — BRU betonidan; BRU: brigadalarga tayyor beton bo'lib ketgani */
  fromBru: number; forBrigades: number;
  /** Brigada: «qoldiqdan chiqadi» BRU qoldig'idan hisoblangan (o'zining qo'lida bu xomashyo yo'q, betonni BRU'dan oladi) */
  viaBru: boolean;
  /** BRU: qoldig'i sanoqdan hisoblanganmi */
  counted: Date | null;
  products: YieldProduct[]; more: number;
  /** Qaysi BRU: `pct` — faqat o'z nomiga yozilgan sotilgan beton ulushi (brigadalarga ketgani va BRU'si ko'rsatilmagani kirmaydi) */
  members: { name: string; issued: number; concrete: number; norm: number; pct: number | null; possible: number | null }[];
};
export type YieldDetail = YieldSummary & {
  id: string; name: string; unit: string; places: YieldPlace[];
  others: { name: string; issued: number }[];
  /** Retsepti yo'q bo'lgani uchun hisobga kirmagan mahsulot */
  noRecipe: { kinds: number; units: UnitQty[] };
};

const share = (norm: number, issued: number) => (issued > EPS && norm > EPS ? Math.round((norm / issued) * 1000) / 10 : null);
/** Dona — butun son, m³ — 0,1 aniqlikda (pastga) */
const floorQty = (unit: string, q: number) => (unit === "m3" ? Math.floor(q * 10 + 1e-6) / 10 : Math.floor(q + 1e-6));
const SHOW = 15;

/** Davr hisobi: hamma xomashyo bo'yicha jamlanma, `detail(id)` — bittasi joylar bo'yicha. */
export async function materialYield(from: Date, to: Date) {
  const date = { gte: from, lt: to };
  const [recipes, materials, products, brigades, recipients, output, moves, storno, balance] = await Promise.all([
    activeRecipes(),
    db.material.findMany({ select: { id: true, name: true, unit: true, category: true } }),
    db.product.findMany({ select: { id: true, name: true, unit: true } }),
    db.brigade.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isBru: true, isActive: true, aliases: true, leader: { select: { fullName: true } } } }),
    db.stockRecipient.findMany({ select: { id: true, name: true } }),
    db.stockMove.groupBy({ by: ["productId", "type", "brigadeId", "ownerBrigadeId"], where: { AND: [madeWhere()], productId: { not: null }, date }, _sum: { qty: true } }),
    db.stockMove.findMany({
      where: { materialId: { not: null }, type: { in: [...CONSUME_TYPES] }, date },
      select: { type: true, materialId: true, brigadeId: true, recipientId: true, employeeId: true, vehicleId: true, qty: true, refType: true, refId: true },
    }),
    db.stockMove.findMany({ where: { refType: "IssueStorno", refId: { not: null } }, distinct: ["refId"], select: { refId: true } }),
    bruBalance(),
  ]);
  const receiptIds = [...new Set(moves.flatMap((m) => (m.refType === "GoodsReceipt" && m.refId ? [m.refId] : [])))];
  const dead = new Set([
    ...storno.map((s) => s.refId!),
    ...(receiptIds.length ? await db.goodsReceipt.findMany({ where: { id: { in: receiptIds }, cancelledAt: { not: null } }, select: { id: true } }) : []).map((r) => r.id),
  ]);

  const prod = new Map(products.map((p) => [p.id, p]));
  const brig = new Map(brigades.map((b) => [b.id, b]));
  const recip = new Map(recipients.map((r) => [r.id, r.name]));
  const inRecipe = new Set([...recipes.values()].flat().flatMap((l) => (l.materialId ? [l.materialId] : [])));
  const raw = new Set(materials.filter((m) => m.category === "XOMASHYO" || inRecipe.has(m.id)).map((m) => m.id));
  const perOf = (pid: string, mid: string) => (recipes.get(pid) ?? []).reduce((s, l) => s + (l.materialId === mid ? l.qty : 0), 0);

  // ── Chiqim: joy → xomashyo. BRU'lar birga (`BRU`), ichida qaysi biriga yozilgani alohida ──
  const issued = new Map<string, Bag>(), bruIssued = new Map<string, Bag>();
  for (const m of moves) {
    const mid = m.materialId!, q = -Number(m.qty);
    if (!raw.has(mid) || (m.refId && dead.has(m.refId))) continue;
    const b = m.brigadeId ? brig.get(m.brigadeId) : undefined;
    const bruKey = b?.isBru ? b.id : !b && m.recipientId && !m.vehicleId && !m.employeeId && isBruName(recip.get(m.recipientId) ?? "") ? `r:${m.recipientId}` : null;
    if (bruKey) { add(sub(bruIssued, bruKey), mid, q); add(sub(issued, BRU), mid, q); continue; }
    const key = b ? `b:${b.id}` : m.type === "PRODUCTION_CONSUME" ? ZAMES : m.vehicleId ? `v:${m.vehicleId}` : m.employeeId ? `e:${m.employeeId}` : m.recipientId ? `r:${m.recipientId}` : "x:";
    add(sub(issued, key), mid, q);
  }

  // ── Chiqarilgani: joy → mahsulot. BRU betoni sotuvdan olinadi (BRU nomiga yozilgan m³ ikki marta sanalmasin) ──
  const made = new Map<string, Bag>(), none: Bag = new Map(), noneUnit = new Map<string, string>();
  const noRecipe = (key: string, unit: string, q: number) => { add(none, key, q); noneUnit.set(key, unit); };
  for (const o of output) {
    const p = prod.get(o.productId!), q = Number(o._sum.qty ?? 0);
    if (!p || Math.abs(q) < EPS) continue;
    const bid = o.brigadeId ?? o.ownerBrigadeId;
    if (bid && brig.get(bid)?.isBru && p.unit === "m3") continue;
    if (!recipes.get(p.id)?.length) { noRecipe(p.id, p.unit, q); continue; }
    add(sub(made, bid ? `b:${bid}` : o.type === "PRODUCTION_OUTPUT" ? ZAMES : YARD), p.id, q);
  }
  const resolve = bruResolver(brigades.filter((b) => b.isBru));
  const concrete = balance.usage.rows(from, to);
  const bruMade = new Map<string, Bag>(), bruNorm: Bag = new Map(), memberNorm = new Map<string, Bag>(), memberQty = new Map<string, Bag>();
  for (const c of concrete) {
    if (!c.hasRecipe || !c.productId) { noRecipe(c.productId ?? `n:${c.name}`, "m3", c.qty); continue; }
    const who = resolve(c.place) ?? "";
    for (const i of c.recipe) {
      add(sub(bruMade, i.id), c.productId, c.qty);
      add(bruNorm, i.id, c.qty * i.per);
      add(sub(memberNorm, i.id), who, c.qty * i.per);
      add(sub(memberQty, i.id), who, c.qty);
    }
  }

  const places = new Set([...issued.keys(), ...made.keys()]);
  const madeAt = (key: string, mid: string): Bag => {
    if (key === BRU) return bruMade.get(mid) ?? new Map();
    return new Map([...(made.get(key) ?? [])].filter(([pid]) => perOf(pid, mid) > 0));
  };
  const normAt = (key: string, mid: string) => (key === BRU ? bruNorm.get(mid) ?? 0 : [...madeAt(key, mid)].reduce((s, [pid, q]) => s + q * perOf(pid, mid), 0));

  const summary = (mid: string): YieldSummary => {
    let out = 0, norm = 0;
    const units: Bag = new Map();
    for (const key of new Set([...places, BRU])) {
      out += issued.get(key)?.get(mid) ?? 0;
      norm += normAt(key, mid);
      for (const [pid, q] of madeAt(key, mid)) add(units, prod.get(pid)!.unit, q);
    }
    const rows = [...units].map(([unit, qty]) => ({ unit, qty: r3(qty) })).filter((r) => Math.abs(r.qty) > EPS);
    const k = norm > EPS && out > EPS ? out / norm : null;
    return {
      issued: r3(out), norm: inRecipe.has(mid) ? r3(norm) : null, pct: share(norm, out), made: rows,
      possible: k === null || k < 1 ? [] : rows.map((r) => ({ unit: r.unit, qty: floorQty(r.unit, r.qty * k) })),
    };
  };

  /** Bitta xomashyo: qaysi joyda nima chiqdi va yana nechta chiqishi mumkin. */
  const detail = async (mid: string): Promise<YieldDetail | null> => {
    const mat = materials.find((m) => m.id === mid);
    if (!mat || !raw.has(mid)) return null;
    const [hand, sklad, tasks, ever, employees, vehicles] = await Promise.all([
      db.brigadeMove.groupBy({ by: ["brigadeId", "materialId"], _sum: { qty: true } }),
      db.stockMove.groupBy({ by: ["materialId"], where: { materialId: { not: null } }, _sum: { qty: true } }),
      db.brigadeTask.findMany({ where: { status: { in: ["NEW", "IN_PROGRESS"] } }, select: { brigadeId: true, qty: true, doneQty: true, orderItem: { select: { productId: true } } } }),
      db.stockMove.groupBy({ by: ["productId", "brigadeId", "ownerBrigadeId"], where: { AND: [madeWhere()], productId: { not: null } }, _sum: { qty: true } }),
      db.employee.findMany({ where: { id: { in: [...places].filter((k) => k.startsWith("e:")).map((k) => k.slice(2)) } }, select: { id: true, fullName: true } }),
      db.vehicle.findMany({ where: { id: { in: [...places].filter((k) => k.startsWith("v:")).map((k) => k.slice(2)) } }, select: { id: true, plate: true } }),
    ]);
    const matName = new Map(materials.map((m) => [m.id, m.name]));
    const handOf = new Map<string, Bag>(), openOf = new Map<string, Bag>(), everOf = new Map<string, Set<string>>();
    for (const h of hand) add(sub(handOf, `b:${h.brigadeId}`), h.materialId, Number(h._sum.qty ?? 0));
    for (const t of tasks) add(sub(openOf, `b:${t.brigadeId}`), t.orderItem.productId, Math.max(0, Number(t.qty) - Number(t.doneQty)));
    for (const e of ever) { const b = e.brigadeId ?? e.ownerBrigadeId; if (b) everOf.set(`b:${b}`, (everOf.get(`b:${b}`) ?? new Set()).add(e.productId!)); }
    const stock: Bag = new Map(sklad.map((s) => [s.materialId!, Number(s._sum.qty ?? 0)]));
    const bruNow: Bag = new Map(balance.ids.map((id) => [id, balance.of(id).now]));

    const list = (madeBag: Bag, open: Bag, extra: Iterable<string>, given: number, now: Bag | null): { rows: YieldProduct[]; more: number } => {
      const have = Math.max(0, now?.get(mid) ?? 0);
      let ids = new Set([...madeBag.keys(), ...open.keys()].filter((pid) => perOf(pid, mid) > 0));
      if (!ids.size) ids = new Set([...extra].filter((pid) => perOf(pid, mid) > 0));
      const rows = [...ids].flatMap((pid): YieldProduct[] => {
        const p = prod.get(pid);
        if (!p) return [];
        const per = perOf(pid, mid);
        // Joyda umuman bo'lmagan xomashyo cheklamaydi: brigada betonni BRU'dan tayyor oladi
        const limits = !now || have <= EPS ? [] : (recipes.get(pid) ?? []).flatMap((l) => (l.materialId && l.qty > 0 && now.has(l.materialId) ? [{ by: matName.get(l.materialId) ?? "?", qty: Math.max(0, now.get(l.materialId)!) / l.qty }] : []));
        const lim = limits.reduce<(typeof limits)[number] | null>((m, x) => (!m || x.qty < m.qty ? x : m), null);
        return [{
          id: pid, name: p.name, unit: p.unit, per, made: r3(madeBag.get(pid) ?? 0), open: r3(open.get(pid) ?? 0),
          fromIssued: given > EPS ? floorQty(p.unit, given / per) : null, fromNow: have > EPS ? floorQty(p.unit, have / per) : null,
          full: lim ? { qty: floorQty(p.unit, lim.qty), by: lim.by } : null,
        }];
      }).sort((a, b) => b.made - a.made || b.open - a.open || a.name.localeCompare(b.name, "ru", { numeric: true }));
      return { rows: rows.slice(0, SHOW), more: Math.max(0, rows.length - SHOW) };
    };
    const empty: Bag = new Map();
    const place = (key: string, kind: YieldPlace["kind"], name: string, now: Bag | null, extra: Iterable<string> = [], open: Bag = empty, viaBru = false): YieldPlace => {
      const given = issued.get(key)?.get(mid) ?? 0, norm = normAt(key, mid);
      const p = list(madeAt(key, mid), open, extra, given, viaBru ? bruNow : now);
      return { key, kind, name, issued: r3(given), norm: r3(norm), pct: share(norm, given), now: now ? r3(now.get(mid) ?? 0) : null, fromBru: 0, forBrigades: 0, viaBru, counted: null, products: p.rows, more: p.more, members: [] };
    };

    const rows: YieldPlace[] = [];
    const isBruMade = balance.usage.normed.has(mid);
    for (const b of brigades) {
      const key = `b:${b.id}`;
      if (b.isBru && !made.has(key)) continue;
      const x = place(key, "brigade", brigadeLabel({ name: b.name, leader: b.leader?.fullName ?? null }), handOf.get(key) ?? empty, everOf.get(key) ?? [], openOf.get(key) ?? empty, isBruMade && (handOf.get(key)?.get(mid) ?? 0) <= EPS);
      if (isBruMade && x.norm - x.issued > EPS) { x.fromBru = r3(x.norm - Math.max(0, x.issued)); x.pct = x.issued > EPS ? 100 : null; }
      // Qo'lidagi manfiy — skladdan olganidan ko'p ishlatgan (BRU betoni), qoldig'i yo'q
      x.now = Math.max(0, x.now ?? 0);
      if (Math.abs(x.issued) > EPS || x.norm > EPS || x.now > EPS || (b.isActive && x.products.some((p) => p.open > 0))) rows.push(x);
    }
    rows.sort((a, b) => b.norm - a.norm || b.issued - a.issued);

    const beton = products.filter((p) => p.unit === "m3").map((p) => p.id);
    const bru = place(BRU, "bru", "BRU", bruNow, beton);
    bru.forBrigades = r3(rows.reduce((s, x) => s + x.fromBru, 0));
    bru.pct = share(bru.norm + bru.forBrigades, bru.issued);
    bru.counted = balance.of(mid).count?.asOf ?? null;
    const mNorm = memberNorm.get(mid) ?? empty, mQty = memberQty.get(mid) ?? empty;
    const avgPer = [...mQty.values()].reduce((s, q) => s + q, 0) > EPS ? bru.norm / [...mQty.values()].reduce((s, q) => s + q, 0) : null;
    bru.members = [...new Set([...bruIssued.keys(), ...mQty.keys()])].map((k) => {
      const given = bruIssued.get(k)?.get(mid) ?? 0, norm = mNorm.get(k) ?? 0, q = mQty.get(k) ?? 0;
      const per = q > EPS ? norm / q : avgPer;
      return { name: k === "" ? "BRU ko'rsatilmagan" : k.startsWith("r:") ? recip.get(k.slice(2)) ?? "?" : brig.get(k)?.name ?? "?", issued: r3(given), concrete: r3(q), norm: r3(norm), pct: share(norm, given), possible: given > EPS && per ? floorQty("m3", given / per) : null };
    }).filter((x) => Math.abs(x.issued) > EPS || x.concrete > EPS).sort((a, b) => b.issued - a.issued || b.concrete - a.concrete);
    if (Math.abs(bru.issued) > EPS || bru.norm > EPS || bru.forBrigades > EPS || Math.abs(bru.now ?? 0) > EPS) rows.unshift(bru);

    for (const [key, name] of [[ZAMES, "Zames (skladdan)"], [YARD, "Umumiy hovli (brigadasiz)"]] as const) {
      const x = place(key, key, name, null);
      if (Math.abs(x.issued) > EPS || x.norm > EPS) rows.push(x);
    }
    if ((stock.get(mid) ?? 0) > EPS) {
      const all: Bag = new Map();
      for (const key of new Set([...places, BRU])) for (const [pid, q] of madeAt(key, mid)) add(all, pid, q);
      const p = list(all, empty, [...recipes.keys()], 0, stock);
      rows.push({ key: "sklad", kind: "sklad", name: "Sklad", issued: 0, norm: 0, pct: null, now: r3(stock.get(mid)!), fromBru: 0, forBrigades: 0, viaBru: false, counted: null, products: p.rows, more: p.more, members: [] });
    }

    const names = new Map<string, string>([...employees.map((e) => [`e:${e.id}`, e.fullName] as const), ...vehicles.map((v) => [`v:${v.id}`, v.plate] as const), ...recipients.map((r) => [`r:${r.id}`, r.name] as const)]);
    const noneUnits: Bag = new Map();
    for (const [k, q] of none) add(noneUnits, noneUnit.get(k)!, q);
    return {
      id: mid, name: mat.name, unit: mat.unit, ...summary(mid), places: rows,
      others: [...issued].filter(([k]) => /^[ervx]:/.test(k)).map(([k, b]) => ({ name: names.get(k) ?? "Joyi ko'rsatilmagan", issued: r3(b.get(mid) ?? 0) })).filter((x) => Math.abs(x.issued) > EPS).sort((a, b) => b.issued - a.issued),
      noRecipe: { kinds: none.size, units: [...noneUnits].map(([unit, qty]) => ({ unit, qty: r3(qty) })) },
    };
  };

  return { isRaw: (id: string) => raw.has(id), summary, detail };
}
