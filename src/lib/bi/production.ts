import { db } from "@/lib/db";
import { madeWhere } from "@/lib/yard-month";
import { unitVolume } from "@/lib/volume";
import { fmtUnitTotals } from "@/lib/unit";
import { workDays } from "@/lib/production-day";
import { brigadeOutput } from "@/lib/brigade-pay";
import { productionMatrix } from "@/lib/production-matrix";
import { stockStatus } from "@/lib/production-report";
import { rowKey, type DailyMatrix } from "@/lib/production-daily";
import { materialPlanFact } from "./material-plan-fact";
import { type Gran, type Range, addDays, kpi, safeDiv, series, startOfDay } from "./core";

/**
 * Tahlil → «Ishlab chiqarish» (2026-12-07 qayta qurildi). Faqat ishlab chiqarish: reys, mikser, haydovchi — «Logistika tahlili»da.
 * Raqamlar boshqa sahifalar o'qiydigan manbalardan, qayta ixtiro qilinmaydi:
 *  · dona mahsulot — `madeWhere` (unit ≠ m3; brigada topshirig'i + «Tayyor mahsulot qo'shish», storno manfiy qator bilan);
 *    turli o'lchovli mahsulot `unitVolume` orqali m³ ekvivalentda jamlanadi;
 *  · beton — `ProductionBatch.qtyM3` (bekor qilinmagan). Avtomatik zames (reys yuklanganda / reyssiz sotuvda) alohida:
 *    u jo'natilgan hajmni takrorlaydi, mustaqil ishlab chiqarish ko'rsatkichi emas;
 *  · reja — `ProductionPlan.monthQty`, davrga ish kunlari ulushida (yakshanbasiz — kunlik hisobot bilan bir qoida);
 *  · brigada bajargani va sdelka fondi — `brigadeOutput` (Brigadalar → «Oylik» va vedomost bilan bir formula);
 *  · brak — `ProductDefect` (summa yozilganda miqdor × sotuv narxi, tannarx emas);
 *  · ishchi soati — `BrigadeHours`; turib qolish — `BrigadeIssue.downtimeMin`; orqada qolish sababi — kunlik hisobot «Sababi»;
 *  · xomashyo — `materialPlanFact` (Xomashyo plan-fakt sahifasi bilan bir hisob).
 * Davr — [from, to), taqqoslash — `range.prevFrom/prevTo`.
 */

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Avtomatik zames izohi: `lib/trips.ts` (reys yuklandi) va `lib/realization-stock.ts` (reyssiz sotuv) */
const isAutoBatch = (note: string | null) => !!note && (note.startsWith("Avtomatik:") || note.startsWith("Reyssiz sotuv:"));

type ProductMeta = { id: string; code: string; name: string; unit: string; m3: number | null; approx: boolean };

/** Davrning har oyi uchun reja ulushi: davrga tushgan ish kunlari ÷ oyning ish kunlari. */
function planShares(from: Date, to: Date) {
  const last = localIso(addDays(to, -1)), first = localIso(from);
  const out: { year: number; month: number; share: number }[] = [];
  for (let d = new Date(from.getFullYear(), from.getMonth(), 1); d < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const wd = workDays(ym);
    const inRange = wd.filter((x) => x.iso >= first && x.iso <= last).length;
    if (wd.length && inRange) out.push({ year: d.getFullYear(), month: d.getMonth() + 1, share: inRange / wd.length });
  }
  return out;
}

export async function productionTab(r: Range, gran: Gran) {
  const today = startOfDay(new Date());
  const shares = planShares(r.from, r.to);
  const [products, brigades, outCur, outPrev, batches, batchesPrev, defects, defectsPrev, plans, hours, tasksDue, openTasks, issues, reports, pools, matrix, stock, pf] = await Promise.all([
    db.product.findMany({ select: { id: true, code: true, name: true, unit: true, volumeM3: true, weightKg: true } }),
    db.brigade.findMany({ where: { isBru: false }, orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true, leader: { select: { fullName: true } } } }),
    db.stockMove.findMany({ where: { AND: [madeWhere()], productId: { not: null }, date: { gte: r.from, lt: r.to } }, select: { productId: true, qty: true, date: true, brigadeId: true, ownerBrigadeId: true } }),
    db.stockMove.groupBy({ by: ["productId"], where: { AND: [madeWhere()], productId: { not: null }, date: { gte: r.prevFrom, lt: r.prevTo } }, _sum: { qty: true } }),
    db.productionBatch.findMany({ where: { cancelledAt: null, date: { gte: r.from, lt: r.to } }, select: { qtyM3: true, date: true, note: true } }),
    db.productionBatch.findMany({ where: { cancelledAt: null, date: { gte: r.prevFrom, lt: r.prevTo } }, select: { qtyM3: true, note: true } }),
    db.productDefect.findMany({ where: { date: { gte: r.from, lt: r.to } }, select: { productId: true, brigadeId: true, qty: true, amount: true, reason: true, date: true } }),
    db.productDefect.aggregate({ where: { date: { gte: r.prevFrom, lt: r.prevTo } }, _sum: { amount: true } }),
    shares.length ? db.productionPlan.findMany({ where: { OR: shares.map((s) => ({ year: s.year, month: s.month })) }, select: { year: true, month: true, productId: true, monthQty: true } }) : Promise.resolve([]),
    db.brigadeHours.groupBy({ by: ["brigadeId"], where: { date: { gte: r.from, lt: r.to } }, _sum: { hours: true } }),
    db.brigadeTask.findMany({
      where: { status: { not: "CANCELLED" }, dueDate: { gte: r.from, lt: r.to } },
      select: { brigadeId: true, qty: true, doneQty: true, dueDate: true, progress: { orderBy: { date: "desc" }, take: 1, select: { date: true } } },
    }),
    db.brigadeTask.findMany({
      where: { status: { in: ["NEW", "IN_PROGRESS"] } }, orderBy: { dueDate: "asc" },
      select: { id: true, taskNo: true, brigadeId: true, qty: true, doneQty: true, dueDate: true, brigade: { select: { name: true } }, order: { select: { id: true, orderNo: true, customer: { select: { name: true } } } }, orderItem: { select: { product: { select: { name: true, unit: true } } } } },
    }),
    db.brigadeIssue.findMany({ where: { createdAt: { gte: r.from, lt: r.to } }, select: { brigadeId: true, kind: true, downtimeMin: true } }),
    db.productionReport.findMany({ where: { date: { gte: r.from, lt: r.to } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], select: { date: true, data: true } }),
    brigadeOutput(r.from, r.to),
    productionMatrix(),
    stockStatus(),
    materialPlanFact(r.from, r.to),
  ]);

  const meta = new Map<string, ProductMeta>(products.map((p) => { const v = unitVolume(p); return [p.id, { id: p.id, code: p.code, name: p.name, unit: p.unit, m3: v?.m3 ?? null, approx: !!v?.approx }]; }));
  const isPiece = (pid: string | null | undefined) => !!pid && meta.get(pid)?.unit !== "m3";
  /** m³ ekvivalenti: hajmi noma'lum mahsulot — null (jamga kirmaydi, «hajmsiz» deb ko'rsatiladi) */
  const m3Of = (pid: string, q: number) => { const v = meta.get(pid)?.m3; return v ? q * v : null; };

  // ── 1. Dona mahsulot: mahsulot bo'yicha fakt, oldingi davr, reja, brak ──
  const cur = new Map<string, number>(), prev = new Map<string, number>();
  for (const m of outCur) if (isPiece(m.productId)) cur.set(m.productId!, (cur.get(m.productId!) ?? 0) + Number(m.qty));
  for (const g of outPrev) if (isPiece(g.productId)) prev.set(g.productId!, Number(g._sum.qty ?? 0));
  const shareOf = new Map(shares.map((s) => [`${s.year}-${s.month}`, s.share]));
  const plan = new Map<string, number>();
  for (const p of plans) if (isPiece(p.productId)) plan.set(p.productId, (plan.get(p.productId) ?? 0) + Number(p.monthQty) * (shareOf.get(`${p.year}-${p.month}`) ?? 0));
  const defQty = new Map<string, number>(), defSum = new Map<string, number>();
  for (const d of defects) { defQty.set(d.productId, (defQty.get(d.productId) ?? 0) + Number(d.qty)); defSum.set(d.productId, (defSum.get(d.productId) ?? 0) + Number(d.amount)); }

  const productRows = [...new Set([...cur.keys(), ...prev.keys(), ...plan.keys(), ...[...defQty.keys()].filter(isPiece)])]
    .map((id) => {
      const p = meta.get(id)!;
      const q = r3(cur.get(id) ?? 0), pq = r3(prev.get(id) ?? 0), pl = plan.has(id) ? r3(plan.get(id)!) : null, dq = r3(defQty.get(id) ?? 0);
      return {
        id, code: p.code, name: p.name, unit: p.unit, qty: q, prev: pq, delta: kpi(q, pq).delta, m3: m3Of(id, q), approx: p.approx,
        plan: pl, planPct: pl ? (q / pl) * 100 : null, defect: dq, defectPct: q + dq > EPS ? (dq / (q + dq)) * 100 : null, defectSum: Math.round(defSum.get(id) ?? 0),
      };
    })
    .filter((x) => Math.abs(x.qty) > EPS || Math.abs(x.prev) > EPS || x.plan || x.defect > EPS)
    .sort((a, b) => (b.m3 ?? 0) - (a.m3 ?? 0) || b.qty - a.qty);

  const sumM3 = (m: Map<string, number>) => [...m].reduce((s, [id, q]) => s + (m3Of(id, q) ?? 0), 0);
  const noVolume = productRows.filter((x) => x.qty > EPS && x.m3 === null).length;
  // Reja bajarilishi: rejasi bor mahsulotlar bo'yicha m³ da (hajmi noma'lum bo'lsa — miqdorda)
  const planned = productRows.filter((x) => x.plan && x.plan > EPS);
  const allVol = planned.every((x) => meta.get(x.id)?.m3);
  const planFact = planned.reduce((s, x) => s + (allVol ? m3Of(x.id, x.qty)! : x.qty), 0);
  const planTotal = planned.reduce((s, x) => s + (allVol ? m3Of(x.id, x.plan!)! : x.plan!), 0);
  const pieceDefM3 = [...defQty].filter(([id]) => isPiece(id)).reduce((s, [id, q]) => s + (m3Of(id, q) ?? 0), 0);
  const outM3 = sumM3(cur);

  // ── 2. Beton zameslari: qo'lda (haqiqiy ishlab chiqarish qaydi) va avtomatik (jo'natish bilan) ──
  const manual = batches.filter((b) => !isAutoBatch(b.note)), auto = batches.filter((b) => isAutoBatch(b.note));
  const bsum = (a: { qtyM3: unknown }[]) => a.reduce((s, b) => s + Number(b.qtyM3), 0);

  // ── 3. Dinamika ──
  const outRows = outCur.filter((m) => isPiece(m.productId)).map((m) => ({ date: m.date, v: m3Of(m.productId!, Number(m.qty)) ?? 0 }));
  const dyn = {
    pieces: series(outRows, r.from, r.to, gran, (x) => x.date, (x) => x.v),
    defects: series(defects.filter((d) => isPiece(d.productId)), r.from, r.to, gran, (d) => d.date, (d) => m3Of(d.productId, Number(d.qty)) ?? 0),
    concrete: series(batches, r.from, r.to, gran, (b) => b.date, (b) => Number(b.qtyM3)),
  };

  // ── 4. Brigadalar ──
  const hoursOf = new Map(hours.map((h) => [h.brigadeId, Number(h._sum.hours ?? 0)]));
  const downOf = new Map<string, number>(), issuesOf = new Map<string, number>();
  for (const i of issues) { issuesOf.set(i.brigadeId, (issuesOf.get(i.brigadeId) ?? 0) + 1); if (i.downtimeMin) downOf.set(i.brigadeId, (downOf.get(i.brigadeId) ?? 0) + i.downtimeMin); }
  const due = new Map<string, { total: number; onTime: number; done: number }>();
  for (const t of tasksDue) {
    const x = due.get(t.brigadeId) ?? { total: 0, onTime: 0, done: 0 };
    x.total++;
    if (Number(t.doneQty) + EPS >= Number(t.qty)) { x.done++; const last = t.progress[0]?.date; if (last && last < addDays(startOfDay(t.dueDate), 1)) x.onTime++; }
    due.set(t.brigadeId, x);
  }
  const brigDef = new Map<string, { qty: number; m3: number; sum: number }>();
  for (const d of defects) {
    const k = d.brigadeId ?? "-";
    const x = brigDef.get(k) ?? { qty: 0, m3: 0, sum: 0 };
    x.qty += Number(d.qty); x.m3 += m3Of(d.productId, Number(d.qty)) ?? 0; x.sum += Number(d.amount);
    brigDef.set(k, x);
  }
  const openOf = new Map<string, number>(), lateOf = new Map<string, number>();
  for (const t of openTasks) { openOf.set(t.brigadeId, (openOf.get(t.brigadeId) ?? 0) + 1); if (t.dueDate < today) lateOf.set(t.brigadeId, (lateOf.get(t.brigadeId) ?? 0) + 1); }

  // Bajargani — jami bilan bir manba (qo'lda kiritilganida brigada — ombor egasi). Sdelka fondi topshiriqdan hisoblanadi,
  // shuning uchun 1 m³ narxi fond hisoblangan hajmga bo'linadi (aks holda qo'lda kiritilgani uni sun'iy arzonlashtirardi)
  const madeBy = new Map<string, Map<string, number>>();
  for (const m of outCur) {
    const bid = m.brigadeId ?? m.ownerBrigadeId;
    if (!bid || !isPiece(m.productId)) continue;
    const x = madeBy.get(bid) ?? new Map<string, number>();
    x.set(m.productId!, (x.get(m.productId!) ?? 0) + Number(m.qty)); madeBy.set(bid, x);
  }
  const poolM3 = (id: string) => (pools.get(id)?.units ?? []).filter((u) => u.unit !== "m3").reduce((s, u) => s + (m3Of(u.productId, u.qty) ?? 0), 0);
  const brigadeRows = brigades.map((b) => {
    const pool = pools.get(b.id), paidM3 = poolM3(b.id);
    const pieces = [...(madeBy.get(b.id) ?? [])].filter(([, q]) => Math.abs(q) > EPS).map(([productId, qty]) => ({ productId, qty: r3(qty), unit: meta.get(productId)!.unit }));
    const m3 = pieces.reduce((s, u) => s + (m3Of(u.productId, u.qty) ?? 0), 0);
    const h = hoursOf.get(b.id) ?? 0, d = brigDef.get(b.id), dd = due.get(b.id);
    return {
      id: b.id, name: b.name, leader: b.leader?.fullName ?? null, isActive: b.isActive,
      output: fmtUnitTotals(pieces.map((u) => ({ unit: u.unit, qty: u.qty }))) || "—", m3: r3(m3),
      fund: pool?.sum ?? 0, perM3: paidM3 > EPS ? Math.round((pool?.sum ?? 0) / paidM3) : null,
      hours: h, m3PerHour: h > 0 ? m3 / h : null,
      defectM3: r3(d?.m3 ?? 0), defectSum: Math.round(d?.sum ?? 0), defectPct: m3 + (d?.m3 ?? 0) > EPS ? ((d?.m3 ?? 0) / (m3 + (d?.m3 ?? 0))) * 100 : null,
      due: dd?.total ?? 0, onTimePct: dd?.total ? (dd.onTime / dd.total) * 100 : null,
      downtime: downOf.get(b.id) ?? 0, issues: issuesOf.get(b.id) ?? 0, open: openOf.get(b.id) ?? 0, late: lateOf.get(b.id) ?? 0,
    };
  })
    .filter((b) => b.isActive || b.m3 > EPS || b.defectM3 > EPS || b.open)
    .sort((a, b) => b.m3 - a.m3);

  // ── 5. Brak: sabablar va brigadasiz ulush ──
  const reasonMap = new Map<string, { qty: number; sum: number; count: number }>();
  for (const d of defects) { const x = reasonMap.get(d.reason) ?? { qty: 0, sum: 0, count: 0 }; x.qty += m3Of(d.productId, Number(d.qty)) ?? 0; x.sum += Number(d.amount); x.count++; reasonMap.set(d.reason, x); }
  const defectTotal = defects.reduce((s, d) => s + Number(d.amount), 0);
  const brak = {
    sum: kpi(Math.round(defectTotal), Math.round(Number(defectsPrev._sum.amount ?? 0))),
    count: defects.length,
    m3: r3(pieceDefM3),
    pct: outM3 + pieceDefM3 > EPS ? (pieceDefM3 / (outM3 + pieceDefM3)) * 100 : null,
    reasons: [...reasonMap].map(([reason, x]) => ({ reason, m3: r3(x.qty), sum: Math.round(x.sum), count: x.count })).sort((a, b) => b.sum - a.sum),
    noBrigade: Math.round(brigDef.get("-")?.sum ?? 0),
  };

  // ── 6. Orqada qolish sabablari (kunlik hisobot «Sababi», har kunning oxirgi nusxasi) ──
  const brigName = new Map(brigades.map((b) => [rowKey(b.id), b.name]));
  const seen = new Set<string>();
  const reasons: { date: Date; brigade: string; text: string }[] = [];
  for (const rep of reports) {
    const iso = rep.date.toISOString().slice(0, 10);
    if (seen.has(iso)) continue;
    seen.add(iso);
    const daily = (rep.data as { daily?: DailyMatrix }).daily;
    for (const [k, text] of Object.entries(daily?.reasons ?? {})) if (text?.trim()) reasons.push({ date: rep.date, brigade: brigName.get(k) ?? (k === "-" ? "Brigadasiz" : "?"), text: text.trim() });
  }

  // ── 7. Topshiriqlar va zayavkalar (hozirgi holat) ──
  const late = openTasks.filter((t) => t.dueDate < today);
  const lateList = late.slice(0, 10).map((t) => ({
    id: t.id, taskNo: t.taskNo, brigade: t.brigade.name, orderId: t.order.id, orderNo: t.order.orderNo, customer: t.order.customer?.name ?? "Sklad",
    product: t.orderItem.product.name, unit: t.orderItem.product.unit, left: r3(Math.max(0, Number(t.qty) - Number(t.doneQty))),
    days: Math.round((today.getTime() - startOfDay(t.dueDate).getTime()) / 86400000),
  }));
  const unassigned = new Set(matrix.orders.filter((o) => o.assign !== "full").map((o) => o.id)).size;

  // ── 8. Pul: sdelka fondi va 1 m³ ga ish haqi ──
  const fund = brigadeRows.reduce((s, b) => s + b.fund, 0);
  const fundM3 = brigadeRows.reduce((s, b) => s + poolM3(b.id), 0);
  const totalHours = brigadeRows.reduce((s, b) => s + b.hours, 0);
  const hoursM3 = brigadeRows.filter((b) => b.hours > 0).reduce((s, b) => s + b.m3, 0);
  const materialRisk = stock.filter((m) => m.level !== "ok" && (m.planned > 0 || m.perDay > 0));

  // ── Signallar ──
  type Sig = { level: "danger" | "warning" | "info"; title: string; text: string; href?: string };
  const signals: Sig[] = [];
  const pp = planTotal > EPS ? (planFact / planTotal) * 100 : null;
  if (pp !== null && pp < 90) signals.push({ level: pp < 70 ? "danger" : "warning", title: `Reja ${Math.round(pp)}% bajarildi`, text: `Davrga tushgan reja ulushidan orqada: ${planned.filter((x) => (x.planPct ?? 100) < 90).map((x) => x.name).slice(0, 4).join(", ")}.`, href: "/dashboard/hisobot" });
  if (brak.pct !== null && brak.pct >= 3) signals.push({ level: brak.pct >= 5 ? "danger" : "warning", title: `Brak ${brak.pct.toFixed(1)}%`, text: `Eng ko'p sabab: ${brak.reasons[0]?.reason ?? "—"}.`, href: "/dashboard/brak" });
  if (late.length) signals.push({ level: "danger", title: `${late.length} ta topshiriq muddati o'tgan`, text: `${[...new Set(late.map((t) => t.brigade.name))].slice(0, 4).join(", ")}`, href: "/tasks" });
  if (unassigned) signals.push({ level: "warning", title: `${unassigned} ta zayavka brigadaga to'liq berilmagan`, text: "Ishlab chiqarish matritsasida taqsimlang.", href: "/production" });
  if (materialRisk.length) signals.push({ level: materialRisk.some((m) => m.level === "short") ? "danger" : "warning", title: `${materialRisk.length} ta xomashyo kam`, text: materialRisk.slice(0, 4).map((m) => m.name).join(", "), href: "/stock" });
  if (pf.diffPct !== null && pf.diffPct > 5) signals.push({ level: "warning", title: `Xomashyo normadan ${pf.diffPct}% ortiq sarflandi`, text: "Plan-fakt sahifasida xomashyo va brigada bo'yicha.", href: "/bi-tahlil/ishlab-chiqarish/plan-fakt" });
  const noHours = brigadeRows.filter((b) => b.m3 > EPS && !b.hours).length;
  if (noHours) signals.push({ level: "info", title: `${noHours} ta brigadada ishchi soati kiritilmagan`, text: "Unumdorlik (m³/soat) hisoblanmaydi — Ish haqi → brigada varag'ida soat kiritilsin.", href: "/ish-haqi" });

  return {
    kpis: {
      outM3: kpi(r3(outM3), r3(sumM3(prev))),
      outText: fmtUnitTotals(productRows.filter((x) => x.qty > EPS).map((x) => ({ unit: x.unit, qty: x.qty }))) || "0",
      perDay: safeDiv(outM3, r.days),
      planPct: pp, planUnit: allVol ? "m³" : "birlik", planFact: r3(planFact), planTotal: r3(planTotal), hasPlan: planned.length > 0,
      concrete: kpi(r3(bsum(batches)), r3(bsum(batchesPrev))), concreteManual: r3(bsum(manual)), concreteAuto: r3(bsum(auto)),
      fund, fundPerM3: fundM3 > EPS ? Math.round(fund / fundM3) : null,
      m3PerHour: totalHours > 0 ? hoursM3 / totalHours : null, hours: totalHours,
      material: { plan: pf.planSum, fact: pf.factSum, diff: pf.diffSum, pct: pf.diffPct },
      noVolume,
    },
    products: productRows, dyn, brigades: brigadeRows, brak, reasons: reasons.slice(0, 15),
    tasks: { open: openTasks.length, late: late.length, lateList, unassigned, need: matrix.summary.need, orders: matrix.summary.orders },
    materialRisk: materialRisk.slice(0, 8).map((m) => ({ id: m.id, name: m.name, unit: m.unit, balance: m.balance, days: m.days, level: m.level })),
    signals,
  };
}

export type ProductionTab = Awaited<ReturnType<typeof productionTab>>;
