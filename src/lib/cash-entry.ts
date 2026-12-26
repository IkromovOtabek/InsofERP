import type { CashTransaction, Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, money } from "@/lib/format";
import { balanceDropError, cashOutflowError } from "@/lib/payments";
import { lockReceipt, receiptPayState } from "@/lib/receipt-payables";
import { PEREKIT_CATEGORY, SALES_CATEGORY } from "@/lib/cash-categories";
import { MAX_AMOUNT } from "@/lib/action";
import { acceptsType, loadCategoriesFor, makeResolver } from "@/lib/fin-report/categories";
import { autoLink, loadPartyIndex } from "@/lib/counterparty-link";
import { transportCashNames } from "@/lib/logistics-finance";

/**
 * Qo'lda kirim/chiqim yozish — yagona joy: veb "Kirim-Chiqim" formasi ham (`cashflow/actions.ts`),
 * mobil ilovadagi kassa ham (`lib/mobile/create.ts`) shu yerdan.
 *
 * Qoidalar:
 *  · hisob bo'yicha navbat (advisory lock) — qoldiq tekshiruvi parallel so'rovlarda ham to'g'ri;
 *  · kirim hujjatiga (GoodsReceipt) faqat chiqim bog'lanadi, qisman to'lov mumkin, qolgandan ortig'i — yo'q;
 *  · ta'minot zanjiridan kelgan / storno qilingan kirimga to'lov yozilmaydi;
 *  · naqd kassa minusga tushmaydi, bank — faqat direktor overdraft ruxsat bergan bo'lsa (`cashOutflowError`);
 *  · bir xil summa / bir xil kontragent bilan qayta yozuv cheklanmaydi (bir kunda bir odamga bir xil pul bir necha marta
 *    berilishi odatiy); ikki marta bosishdan veb formada tugma `pending` paytida o'chiriladi.
 */
export type CashEntryInput = {
  /** «Mijozi aniqlanmagan» — «Savdo» kirimi mijozsiz (izoh shart, `salesCustomerMissing`) */
  customerUnknown?: boolean;
  type: "INCOME" | "EXPENSE";
  date: Date;
  cashAccountId: string;
  amount: number;
  category: string;
  counterparty?: string | null;
  supplierId?: string | null;
  /** Mijoz qarziga (`lib/receivables.ts`): kirim — qarz to'lovi (qarzdan ayiriladi), chiqim — mijozga qaytarilgan pul. Bo'sh — qarzga tegmaydi */
  customerId?: string | null;
  /** Chiqim qaysi kirim hujjati (yetkazuvchidan olingan mol) uchun. */
  receiptId?: string | null;
  note?: string | null;
  /** Sub manba — `category` manbasining bolasi bo'lishi shart (`lib/fin-report/categories`). */
  subCategory?: string | null;
  /** Kategoriya loyiha so'rasa (Loyihalar) — qaysi loyiha. */
  projectId?: string | null;
  /** Kategoriya kredit so'rasa — qaysi kredit; asosiy qarz / foiz kategoriyadan olinadi. */
  loanId?: string | null;
  /** Veb forma: sub manba shart (`subCategoryMissing`). Mobil, Excel importi va avtomatik yozuvlarda berilmaydi. */
  requireSub?: boolean;
  /** «Hodimlar bilan hisob-kitob»: kimga — xodim, brigada yoki komanda (faqat bittasi, faqat chiqim). */
  employeeId?: string | null;
  brigadeId?: string | null;
  teamId?: string | null;
  /** Transport chiqimi (manba / sub manba — «Transport» va PNL «Avtotransport»): qaysi mashinaga — Hisob varag'ida shu mashina qatoriga. */
  vehicleId?: string | null;
  /** Xodimga chiqim — oylikdan nasiya bilan ushlash: necha oy va qaysi oydan ("YYYY-MM"). `EmployeeDebt` ochiladi. */
  debt?: { months: number; startMonth: string } | null;
  /** To'lov kalendaridagi «To'landi»: doimiy to'lovning bir oyi (`refId` = `<id>:YYYY-MM`) yoki bir martalik reja (`PlannedFlow`). */
  calendarRef?: { refType: "RecurringPayment" | "PlannedFlow"; refId: string } | null;
};

/**
 * To'lov kalendaridan («To'landi») yozilgan oddiy kirim/chiqim — hujjat emas, faqat qaysi rejani yopgani belgisi:
 * bekor qilish, o'chirish, tahrir odatdagidek; bekor / o'chirilsa reja yana kalendarga qaytadi.
 */
export const CALENDAR_REFS = new Set(["RecurringPayment", "PlannedFlow"]);

class CashError extends Error {}

/** Kalendar yozuvi bekor qilinsa / o'chsa — bir martalik reja yana «kutilmoqda» (doimiy to'lov o'zi qaytadi: yozuvi yo'q). */
async function reopenPlanned(tx: Prisma.TransactionClient, t: { refType: string | null; refId: string | null }, userId: string) {
  if (t.refType !== "PlannedFlow" || !t.refId) return;
  const u = await tx.plannedFlow.updateMany({ where: { id: t.refId, status: "DONE" }, data: { status: "PLANNED", closedAt: null, closedById: null } });
  if (u.count) await audit(tx, userId, "STATUS_CHANGE", "PlannedFlow", t.refId, { status: "DONE" }, { status: "PLANNED", reason: "kassa yozuvi bekor qilindi" });
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Kategoriya daraxti bo'yicha tekshiruv (`CashCategory`): manba yozuv turiga mos, sub manba shu manbaniki,
 * loyiha / kredit kategoriya so'raganda faol bo'lsin. Kategoriya daraxtda bo'lmasa — eski erkin nom, o'tkaziladi
 * (avtomatik yozuvlar va eski mobil ilova); hisobotda «Manbasi aniqlanmagan» bo'lib ko'rinadi.
 */
async function categoryLinks(d: { type: "INCOME" | "EXPENSE"; category: string; subCategory?: string | null; projectId?: string | null; loanId?: string | null }) {
  const resolve = makeResolver(await loadCategoriesFor([d.category, d.subCategory]));
  const base = resolve(d.category);
  if (!base) return { dividend: false, data: { subCategory: null, projectId: null, loanId: null, loanPart: null } };
  if (!acceptsType(base.top, d.type)) return { error: `«${base.top.name}» — ${base.top.type === "INCOME" ? "kirim" : "chiqim"} kategoriyasi` };
  // Sub manba aynan shu manbaniki bo'lsin (boshqa manbaning bolasi yozuvni jimgina boshqa manbaga o'tkazib yubormasin)
  const r = d.subCategory ? resolve(d.category, d.subCategory) : base;
  if (d.subCategory && (!r?.sub || r.top.id !== base.top.id)) return { error: `«${d.subCategory}» — «${base.top.name}» ichida bunday sub manba yo'q` };
  if (!r) return { dividend: false, data: { subCategory: null, projectId: null, loanId: null, loanPart: null } };
  let projectId: string | null = null, loanId: string | null = null;
  if (r.top.needs === "PROJECT" && d.projectId) {
    const p = await db.project.findFirst({ where: { id: d.projectId, isActive: true }, select: { id: true } });
    if (!p) return { error: "Loyiha topilmadi yoki yopilgan" };
    projectId = p.id;
  }
  if (r.top.needs === "LOAN" && d.loanId) {
    const l = await db.loan.findFirst({ where: { id: d.loanId, cancelledAt: null, closedAt: null }, select: { id: true } });
    if (!l) return { error: "Kredit topilmadi yoki yopilgan" };
    loanId = l.id;
  }
  return { dividend: r.top.pnlLine === "DIVIDEND", data: { category: r.top.name, subCategory: r.sub?.name ?? null, projectId, loanId, loanPart: loanId ? r.top.loanPart ?? "PRINCIPAL" : null } };
}

/**
 * Veb formalar (Kirim-Chiqim, Kassa / bank tahriri): har bir kirim/chiqimda sub manba shart — barcha manbalarda
 * (kredit va loyiha manbalarida ham). Sub manbasi hali yo'q manbada avval «+» bilan qo'shiladi. Tekshirilmaydi faqat
 * daraxtda yo'q eski erkin nom (unga sub manba qo'shib bo'lmaydi). Forma ham shu qoidada (`tx-form.tsx`, `cash-edit.tsx`).
 */
async function subCategoryMissing(category: string): Promise<string | null> {
  const nodes = await loadCategoriesFor([category]);
  const r = makeResolver(nodes)(category);
  if (!r || r.sub) return null;
  const top = r.top;
  return nodes.some((n) => n.parentId === top.id && n.isActive)
    ? `Sub manba tanlanmagan — «${top.name}» ichidan tanlang`
    : `«${top.name}» manbasida sub manba yo'q — avval «+» bilan sub manba qo'shing (yoki Moliya → Kategoriyalar)`;
}

/** «Kimga / Kimdan» va izoh qoidasi — `dividendMissing` va kassa importi (`lib/cash-import.ts`) uchun. */
export function dividendTextMissing(d: { type: string; counterparty?: string | null; note?: string | null }): string | null {
  const back = d.type === "INCOME";
  if ((d.counterparty?.trim().length ?? 0) < 2) return `«${back ? "Kimdan" : "Kimga"}» to'ldirilmagan — ${back ? "pulni kim qaytardi" : "pul kimga berildi"}`;
  if ((d.note?.trim().length ?? 0) < 3) return `izoh yozilmagan — pul nima uchun ${back ? "qaytdi" : "berildi"}`;
  return null;
}

/**
 * «Divident» yozuvi (berilgan ham, qaytgan ham): kimniki (sub manba), «Kimga / Kimdan» va izoh to'ldirilmasdan saqlanmaydi —
 * izohsiz yozuvni keyin kassa jurnali bilan solishtirib bo'lmaydi (2026-12). Kassa importi ham shu qoidada.
 */
async function dividendMissing(d: { type: string; category: string; subCategory?: string | null; counterparty?: string | null; note?: string | null }): Promise<string | null> {
  if (!d.subCategory) {
    const miss = await subCategoryMissing(d.category);
    if (miss) return miss;
  }
  const text = dividendTextMissing(d);
  return text && `«${d.category}»: ${text}`;
}

/** Mijoz qarziga yoziladigan yozuv: mijoz bor va ichki «Sklad» emas; yetkazuvchi bilan birga bo'lmaydi. Kontragent bo'sh bo'lsa — mijoz nomi. */
async function customerLink(customerId: string | null | undefined, supplierId: string | null | undefined, counterparty: string | null | undefined): Promise<{ error: string } | { customerId: string | null; counterparty: string | null }> {
  const who = counterparty?.trim() || null;
  if (!customerId) return { customerId: null, counterparty: who };
  if (supplierId) return { error: "Yozuv yo ta'minotchiga, yo mijoz qarziga — ikkalasiga birdan emas" };
  const c = await db.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, isInternal: true } });
  if (!c || c.isInternal) return { error: "Mijoz topilmadi" };
  return { customerId: c.id, counterparty: who ?? c.name };
}

/**
 * «Hodimlar bilan hisob-kitob»: xodim / brigada / komanda (bittasi) — faqat chiqimda, yetkazuvchi va mijoz bilan birga emas.
 * Kontragent bo'sh bo'lsa — ularning nomi. Nasiya faqat xodimga.
 */
async function staffLink(d: Pick<CashEntryInput, "type" | "employeeId" | "brigadeId" | "teamId" | "supplierId" | "customerId" | "debt">):
  Promise<{ error: string } | { employeeId: string | null; brigadeId: string | null; teamId: string | null; name: string | null }> {
  const n = [d.employeeId, d.brigadeId, d.teamId].filter(Boolean).length;
  if (!n) return d.debt ? { error: "Nasiya faqat xodimga — xodimni tanlang" } : { employeeId: null, brigadeId: null, teamId: null, name: null };
  if (n > 1) return { error: "Kimga: yo xodim, yo brigada, yo komanda — bittasi" };
  // Kirimda faqat xodim — u qaytargan pul (`lib/hr/deductions.ts` → staffCashFor shu oy berilganidan ayiradi)
  if (d.type !== "EXPENSE" && (d.type !== "INCOME" || !d.employeeId || d.debt)) return { error: "Kirimda faqat xodim tanlanadi (qaytargan pul); brigada / komanda va nasiya — chiqimda" };
  if (d.supplierId || d.customerId) return { error: "Yozuv yo xodimga, yo yetkazuvchi / mijozga — birdan emas" };
  if (d.debt && !d.employeeId) return { error: "Nasiya faqat xodimga (brigada / komandaga emas)" };
  if (d.employeeId) {
    const e = await db.employee.findUnique({ where: { id: d.employeeId }, select: { id: true, fullName: true } });
    return e ? { employeeId: e.id, brigadeId: null, teamId: null, name: e.fullName } : { error: "Xodim topilmadi" };
  }
  if (d.brigadeId) {
    const b = await db.brigade.findFirst({ where: { id: d.brigadeId, isActive: true }, select: { id: true, name: true } });
    return b ? { employeeId: null, brigadeId: b.id, teamId: null, name: b.name } : { error: "Brigada topilmadi yoki yopilgan" };
  }
  const t = await db.team.findFirst({ where: { id: d.teamId!, isActive: true }, select: { id: true, name: true } });
  return t ? { employeeId: null, brigadeId: null, teamId: t.id, name: t.name } : { error: "Komanda topilmadi yoki yopilgan" };
}

/**
 * Kassa yozuvining mashinasi: faqat chiqimda va transport manbasi / sub manbasida (`transportCashNames`). Boshqa yozuvda
 * mashina tanlangan bo'lsa — xato (jimgina tashlab yuborilmaydi). Bo'sh — «Mashina yo'q» (Hisob varag'i).
 */
export async function cashVehicleLink(d: { type: string; category: string; subCategory?: string | null; vehicleId?: string | null }): Promise<{ error: string } | { vehicleId: string | null }> {
  if (!d.vehicleId) return { vehicleId: null };
  const names = await transportCashNames();
  if (d.type !== "EXPENSE" || !(names.includes(d.category) || (!!d.subCategory && names.includes(d.subCategory)))) return { error: "Mashina faqat transport chiqimiga yoziladi" };
  const v = await db.vehicle.findUnique({ where: { id: d.vehicleId }, select: { id: true } });
  return v ? { vehicleId: v.id } : { error: "Mashina topilmadi" };
}

/**
 * Fayl / izohdagi davlat raqami → mashina: avval to'liq raqam (belgilarsiz, katta harf), keyin qisqasi — faqat bitta
 * mashinaga mos kelsa. 3 raqam («648») — raqamning asosiy qismi bilan solishtiriladi (viloyat kodidan keyingi 3 raqam:
 * «10 648 LBA» → 648), aks holda «100 ming» dagi 100 «10098WCA» ga tushib qolardi. 4+ belgi — raqam ichida qidiriladi.
 * `undefined` — topilmadi, `null` — bir nechtasiga mos.
 */
export function vehicleMatcher(vehicles: { id: string; plate: string }[]) {
  const key = (s: string) => s.toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/g, "");
  const list = vehicles.map((v) => { const k = key(v.plate); return { id: v.id, k, num: /^\d{2}(\d{3})[A-ZА-ЯЁ]{2,3}$/.exec(k)?.[1] ?? null }; }).filter((v) => v.k);
  const one = (xs: { id: string }[]) => (xs.length === 1 ? xs[0]!.id : xs.length ? null : undefined);
  return (raw: string | null | undefined): string | null | undefined => {
    const k = key(raw ?? "");
    if (!k) return undefined;
    const exact = list.filter((v) => v.k === k);
    if (exact.length) return one(exact);
    if (/^\d{3}$/.test(k)) return one(list.filter((v) => (v.num ? v.num === k : v.k.includes(k))));
    if (k.length < 4) return undefined;
    return one(list.filter((v) => v.k.includes(k)));
  };
}

/** Kassa formalaridagi «Mashina» tanlovi: faol mashinalar va transport manbalari (tanlov shu manbalarda chiqadi). */
export async function cashVehicleOptions(): Promise<{ vehicles: { id: string; name: string }[]; transportCats: string[] }> {
  const [vehicles, transportCats] = await Promise.all([
    db.vehicle.findMany({ where: { isActive: true }, orderBy: { plate: "asc" }, select: { id: true, plate: true, brand: true, model: true } }),
    transportCashNames(),
  ]);
  return { vehicles: vehicles.map((v) => ({ id: v.id, name: [v.plate, [v.brand, v.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") })), transportCats };
}

/**
 * «Savdo» kirimi — mijoz to'lovi: mijozsiz yozilsa qarz kamaymay qoladi (Sarvar topshirig'i, 2026-12-26). Kimligi hali noma'lum
 * bo'lsa — «Mijozi aniqlanmagan» belgisi va izoh bilan: yozuv Kassa / bank → «Bog'lanmagan to'lovlar»da turadi (`lib/unlinked-payments.ts`).
 */
export const SALES_CUSTOMER_ERROR = "«Savdo» kirimi mijozsiz saqlanmaydi: mijozni tanlang yoki «Mijozi aniqlanmagan» ni belgilang";
function salesCustomerMissing(d: { type: string; category: string; customerId: string | null; unknown?: boolean; note?: string | null }): string | null {
  if (d.type !== "INCOME" || d.category !== SALES_CATEGORY || d.customerId) return null;
  if (!d.unknown) return SALES_CUSTOMER_ERROR;
  return (d.note?.trim().length ?? 0) < 3 ? "Mijozi aniqlanmagan to'lov: izohga kimdan va nima uchun kelganini yozing" : null;
}

export async function createCashEntry(input: CashEntryInput, userId: string): Promise<{ id?: string; error?: string }> {
  const { receiptId, subCategory, projectId, loanId, customerId, employeeId, brigadeId, teamId, vehicleId, debt, calendarRef, customerUnknown, ...d } = { ...input, amount: r2(input.amount) };
  if (calendarRef && receiptId) return { error: "Kalendar to'lovi kirim hujjatiga bog'lanmaydi" };
  if (!(d.amount > 0)) return { error: "Summa 0 dan katta bo'lsin" };
  const staff = await staffLink({ type: d.type, employeeId, brigadeId, teamId, supplierId: d.supplierId, customerId, debt });
  if ("error" in staff) return { error: staff.error };
  if (staff.name && receiptId) return { error: "Kirim hujjati to'lovi xodimga yozilmaydi" };
  if (debt && (!Number.isInteger(debt.months) || debt.months < 1 || debt.months > 36)) return { error: "Nasiya muddati 1 dan 36 oygacha" };
  if (debt && !/^\d{4}-(0[1-9]|1[0-2])$/.test(debt.startMonth)) return { error: "Nasiya boshlanadigan oy noto'g'ri" };
  const cust = await customerLink(customerId, d.supplierId, d.counterparty);
  if ("error" in cust) return { error: cust.error };
  if (cust.customerId && receiptId) return { error: "Kirim hujjati to'lovi mijoz qarziga yozilmaydi" };
  // Mijoz / yetkazuvchi tanlanmagan, lekin «Kimdan/Kimga» nomi ro'yxatdagiga aniq mos — o'zi bog'lanadi (kassa importidagi
  // qoida, `lib/counterparty-link.ts`): kirim mijoz qarzidan ayiriladi, chiqim yetkazuvchi haqidan (Otabek, 2026-11-17)
  if (!cust.customerId && !d.supplierId && !staff.name && !receiptId && !loanId && !projectId && cust.counterparty) {
    const cat = await db.cashCategory.findFirst({ where: { name: d.category }, select: { pnlLine: true } });
    // Divident — egasining puli: ismi mijoz yoki yetkazuvchinikiga o'xshasa ham qarzga bog'lanmaydi
    const a = cat?.pnlLine === "DIVIDEND" ? null : autoLink(await loadPartyIndex(), { type: d.type, counterparty: cust.counterparty, category: d.category, refund: cat?.pnlLine === "CUSTOMER_REFUND" });
    if (a?.customerId) cust.customerId = a.customerId;
    else if (a?.supplierId) d.supplierId = a.supplierId;
  }
  d.counterparty = cust.counterparty ?? staff.name;
  if (receiptId && d.type !== "EXPENSE") return { error: "Kirim hujjatiga faqat chiqim (to'lov) bog'lanadi" };
  // Perekit — o'tkazma hujjati (`lib/cash-transfer.ts`), oddiy chiqim bo'lib yozilmaydi
  if (d.category === PEREKIT_CATEGORY) return { error: "Perekit — hisoblararo o'tkazma: «Kassa ⇄ bank» orqali yozing" };
  const acc = await db.cashAccount.findFirst({ where: { id: d.cashAccountId, isActive: true }, select: { id: true } });
  if (!acc) return { error: "Kassa/hisob topilmadi yoki yopilgan" };
  const links = await categoryLinks({ type: d.type, category: d.category, subCategory, projectId, loanId });
  if ("error" in links) return { error: links.error };
  if (d.requireSub && !links.data.subCategory) {
    const miss = await subCategoryMissing(d.category);
    if (miss) return { error: miss };
  }
  if (links.dividend) {
    const miss = await dividendMissing({ type: d.type, category: links.data.category ?? d.category, subCategory: links.data.subCategory, counterparty: d.counterparty, note: d.note });
    if (miss) return { error: miss };
  }
  const noCust = d.supplierId || staff.name || receiptId ? null : salesCustomerMissing({ type: d.type, category: links.data.category ?? d.category, customerId: cust.customerId, unknown: customerUnknown, note: d.note });
  if (noCust) return { error: noCust };
  const veh = await cashVehicleLink({ type: d.type, category: links.data.category ?? d.category, subCategory: links.data.subCategory, vehicleId });
  if ("error" in veh) return { error: veh.error };
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"cashtx:" + d.cashAccountId}))`;
    // Kirim hujjatiga bog'langan to'lov: kirim qulfi ostida qolgan summa tekshiriladi — "To'lash" tugmasi
    // va qo'lda chiqim bir kirimni ikki marta to'lab yubormasin (qisman to'lov mumkin, ortiqchasi yo'q)
    let link: { refType: string; refId: string; supplierId: string; counterparty: string } | null = null;
    if (receiptId) {
      await lockReceipt(tx, receiptId);
      const st = await receiptPayState(tx, receiptId);
      if (!st) throw new CashError("Kirim hujjati topilmadi");
      if (st.cancelled) throw new CashError(`${st.docNo} bekor qilingan — unga to'lov yozilmaydi`);
      if (st.fromSupply) throw new CashError(`${st.docNo} ta'minot zayavkasidan — uning puli ta'minot zanjirida to'langan`);
      if (d.supplierId && d.supplierId !== st.supplierId) throw new CashError(`${st.docNo} boshqa yetkazuvchiniki (${st.supplierName})`);
      if (st.left <= 0.005) throw new CashError(`${st.docNo} to'liq to'langan (${money(st.paid)})`);
      if (d.amount > st.left + 0.005) throw new CashError(`${st.docNo} bo'yicha qolgan to'lov ${money(st.left)} — ${money(d.amount)} ortiqcha`);
      link = { refType: "GoodsReceipt", refId: st.id, supplierId: st.supplierId, counterparty: d.counterparty ?? st.supplierName };
    }
    // Kalendar rejasini yopish — shu tranzaksiyada (ikki marta bosilsa ikkinchisi rad etiladi)
    if (calendarRef) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"calref:" + calendarRef.refId}))`;
      if (calendarRef.refType === "PlannedFlow") {
        const u = await tx.plannedFlow.updateMany({ where: { id: calendarRef.refId, status: "PLANNED" }, data: { status: "DONE", closedAt: new Date(), closedById: userId } });
        if (!u.count) throw new CashError("Bu reja allaqachon yopilgan (to'langan yoki bekor qilingan)");
        await audit(tx, userId, "STATUS_CHANGE", "PlannedFlow", calendarRef.refId, { status: "PLANNED" }, { status: "DONE" });
      } else if (await tx.cashTransaction.count({ where: { refType: calendarRef.refType, refId: calendarRef.refId, cancelledAt: null } })) {
        throw new CashError("Bu oyning to'lovi allaqachon yozilgan");
      }
    }
    // Naqd kassa minusga tushmasin (bank — overdraft ruxsati bo'lmasa)
    if (d.type === "EXPENSE") {
      const err = await cashOutflowError(tx, d.cashAccountId, d.amount);
      if (err) throw new CashError(err);
    }
    const t = await tx.cashTransaction.create({
      data: {
        type: d.type, date: d.date, cashAccountId: d.cashAccountId, amount: d.amount, category: d.category,
        counterparty: d.counterparty ?? null, supplierId: d.supplierId ?? null, customerId: cust.customerId, note: d.note ?? null,
        employeeId: staff.employeeId, brigadeId: staff.brigadeId, teamId: staff.teamId, vehicleId: veh.vehicleId,
        ...links.data, ...(link ?? {}), ...(calendarRef ?? {}), createdById: userId,
      },
    });
    await audit(tx, userId, "CREATE", "CashTransaction", t.id, undefined, t);
    // Xodimga berilgan pul — oylikdan nasiya bilan ushlanadi (`lib/hr/employee-debt.ts`)
    if (debt && staff.employeeId) {
      const de = await tx.employeeDebt.create({ data: { employeeId: staff.employeeId, amount: d.amount, months: debt.months, startMonth: debt.startMonth, note: d.note ?? null, cashTxId: t.id, createdById: userId } });
      await audit(tx, userId, "CREATE", "EmployeeDebt", de.id, undefined, de);
    }
    return { id: t.id };
  }).catch((e: Error) => { if (e instanceof CashError) return { error: e.message }; throw e; });
}

/**
 * Qo'lda yozilgan kirim/chiqimni bekor qilish — veb Kirim-Chiqim jadvalidagi «Bekor qilish» tugmasi (`cashflow/actions.ts`)
 * va mobil ilovadagi kassa yozuvi kartochkasi shu yerdan. Yozuv o'chirilmaydi: `cancelledAt` + sabab bilan qoladi,
 * jurnalda «Bekor qilingan» bo'lib ko'rinadi, qoldiq, jami, hisobot va dashbordlarga kirmaydi; auditga STATUS_CHANGE.
 *
 * Hujjatga bog'langan yozuv (sklad kirimi, ta'minot to'lovi) qo'lda bekor qilinmaydi — u hujjat orqali boshqariladi.
 * Istisno — kirim hujjatiga (GoodsReceipt) to'lov: uni bekor qilish to'lovni qaytarish, kirim yana "to'lanmagan"
 * ro'yxatiga qaytadi (kirimni bekor qilishdan oldin shu kerak). Ta'minot zanjirining chiqimi zanjirda (moliya) boshqariladi.
 */
export async function cancelCashEntry(id: string, reason: string, userId: string): Promise<{ error?: string }> {
  const why = String(reason ?? "").trim();
  if (why.length < 3) return { error: "Bekor qilish sababini yozing (kamida 3 belgi)" };
  const t = await db.cashTransaction.findUnique({ where: { id } });
  if (!t) return { error: "Yozuv topilmadi" };
  if (t.cancelledAt) return { error: "Bu yozuv allaqachon bekor qilingan" };
  const locked = await cashEntryLocked(t);
  if (locked) return { error: locked };
  return db.$transaction(async (tx) => {
    const err = await cancelCashTxIn(tx, t, why, userId);
    if (err) throw new CashError(err);
    return {};
  }).catch((e: Error) => { if (e instanceof CashError) return { error: e.message }; throw e; });
}

/**
 * Bekor qilishning o'zi — chaqiruvchining tranzaksiyasi ichida: hisob navbati, kirim bo'lsa qoldiq tekshiruvi, shartli
 * yozish, AuditLog STATUS_CHANGE. `cancelCashEntry` ham, hujjat o'z chiqimini qaytarganda ham (ish haqi to'lovini bekor
 * qilish — `lib/hr/payroll.ts` → `unpayRun`) shu bilan. Qo'lda bekor qilish qulfi (`cashEntryLocked`) bu yerda
 * tekshirilmaydi — uni chaqiruvchi (hujjat egasi) hal qiladi. Qaytaradi: xato matni yoki null (xato bo'lsa — rollback qiling).
 */
export async function cancelCashTxIn(tx: Prisma.TransactionClient, t: CashTransaction, reason: string, userId: string): Promise<string | null> {
  const why = reason.trim().slice(0, 300);
  // Hisob bo'yicha navbat (yozish bilan bir xil) — qoldiq tekshiruvi parallel chiqim bilan to'qnashmasin
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"cashtx:" + t.cashAccountId}))`;
  if (t.refType === "GoodsReceipt" && t.refId) await lockReceipt(tx, t.refId);
  // Kirimni bekor qilish ham naqd kassani minusga tushirishi mumkin
  if (t.type === "INCOME") {
    const err = await cashOutflowError(tx, t.cashAccountId, Number(t.amount));
    if (err) return `Bu kirim bekor qilinsa kassa minusga tushadi. ${err}`;
  }
  const cancelledAt = new Date();
  const r = await tx.cashTransaction.updateMany({ where: { id: t.id, cancelledAt: null }, data: { cancelledAt, cancelledById: userId, cancelReason: why } });
  if (r.count === 0) return "Bu yozuv allaqachon bekor qilingan";
  await audit(tx, userId, "STATUS_CHANGE", "CashTransaction", t.id, { cancelledAt: null, record: t }, { cancelledAt, reason: why });
  await cancelDebtOf(tx, t.id, `Kassa yozuvi bekor qilindi: ${why}`, userId);
  await reopenPlanned(tx, t, userId);
  return null;
}

/** Kassa chiqimiga bog'langan xodim qarzi (nasiya) — chiqim bekor qilinsa / o'chsa / kirimga aylansa qarz ham bekor. */
async function cancelDebtOf(tx: Prisma.TransactionClient, cashTxId: string, reason: string, userId: string) {
  const d = await tx.employeeDebt.findFirst({ where: { cashTxId, cancelledAt: null }, select: { id: true } });
  if (!d) return;
  await tx.employeeDebt.update({ where: { id: d.id }, data: { cancelledAt: new Date(), cancelledById: userId, cancelReason: reason.slice(0, 300) } });
  await audit(tx, userId, "STATUS_CHANGE", "EmployeeDebt", d.id, { cancelledAt: null }, { reason });
}

/**
 * Yozuvni butunlay o'chirib bo'lmasa — sababi (Kassa / bank qator tafsilotidagi «O'chirish» tugmasi shu bilan o'chadi).
 * Bekor qilishdagi qoida (hujjatga bog'langan yozuv — hujjat orqali) + yozuvga bog'langan kartochka (asosiy vosita).
 * Bekor qilingan yozuv ham o'chiriladi.
 */
export async function cashEntryDeleteBlock(t: { id: string; type: string; refType: string | null }): Promise<string | null> {
  if (t.type === "OPENING") return "Boshlang'ich qoldiq — Oy oxiri qoldiqlari / Boshlang'ich qoldiq sahifasida o'zgaradi";
  if (t.type !== "INCOME" && t.type !== "EXPENSE") return "O'tkazma (perekit) — o'tkazma hujjati bo'yicha o'chiriladi";
  const locked = await cashEntryLocked({ id: t.id, refType: t.refType });
  if (locked) return locked;
  if (await db.fixedAsset.count({ where: { cashTxId: t.id } })) return "Bu chiqimga asosiy vosita kartochkasi bog'langan — avval Moliya → Asosiy vositalarda kartochkani o'chiring";
  return null;
}

/**
 * Kirim/chiqimni butunlay o'chirish (Kassa / bank → qator tafsiloti → «O'chirish»): yozuv jurnaldan olinadi, to'liq
 * holati va sabab AuditLog'ga DELETE bo'lib yoziladi. Bekor qilishdan farqi — jurnalda kulrang qator ham qolmaydi.
 * Bekor qilinmagan kirim o'chsa hisobdan pul chiqqandek bo'ladi — naqd kassa minusga tushmasin (`cashOutflowError`).
 */
export async function deleteCashEntry(id: string, reason: string, userId: string): Promise<{ error?: string }> {
  const why = String(reason ?? "").trim();
  if (why.length < 3) return { error: "O'chirish sababini yozing (kamida 3 belgi)" };
  const t = await db.cashTransaction.findUnique({ where: { id } });
  if (!t) return { error: "Yozuv topilmadi — allaqachon o'chirilgan bo'lishi mumkin" };
  const block = await cashEntryDeleteBlock(t);
  if (block) return { error: block };
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"cashtx:" + t.cashAccountId}))`;
    if (t.refType === "GoodsReceipt" && t.refId) await lockReceipt(tx, t.refId);
    const cur = await tx.cashTransaction.findUnique({ where: { id } });
    if (!cur) throw new CashError("Yozuv allaqachon o'chirilgan");
    if (!cur.cancelledAt && cur.type === "INCOME") {
      const err = await cashOutflowError(tx, cur.cashAccountId, Number(cur.amount));
      if (err) throw new CashError(`Bu kirim o'chirilsa kassa minusga tushadi. ${err}`);
    }
    await cancelDebtOf(tx, id, `Kassa yozuvi o'chirildi: ${why}`, userId);
    if (!cur.cancelledAt) await reopenPlanned(tx, cur, userId);
    await tx.cashTransaction.delete({ where: { id } });
    await audit(tx, userId, "DELETE", "CashTransaction", id, cur, { deleted: true, reason: why.slice(0, 300) });
    return {};
  }).catch((e: Error) => { if (e instanceof CashError) return { error: e.message }; throw e; });
}

// ───────────────────────── Tahrirlash (Kassa / bank → Kassa jurnali) ─────────────────────────

/**
 * Kirim/chiqim yozuvi umuman tahrirlanmasa — sababi (jurnaldagi qalam shu bilan o'chadi): bekor qilingan yozuv va
 * perekit oyog'i (u o'tkazma hujjati bo'yicha — `updateTransfer`) — boshqa hamma yozuvda qalam bor.
 */
export function cashEntryEditBlock(t: { type: string; cancelledAt: Date | null }): string | null {
  if (t.cancelledAt) return "Bekor qilingan yozuv tahrirlanmaydi";
  if (t.type !== "INCOME" && t.type !== "EXPENSE") return "O'tkazma (perekit) — o'tkazma hujjati bo'yicha tahrirlanadi";
  return null;
}

/**
 * Qaysi ustun qulf va nega. Qo'lda yozilgan yozuvda hammasi ochiq (turi ham: chiqim ⇄ kirim). Hujjatdan yozilgan
 * (kirim to'lovi, ta'minot, mexanik so'rov, o'tkazma komissiyasi) — summa, tur va hisob hujjat bilan bog'liq;
 * kredit / loyiha yozuvi — manba va tur (bog'lanish shu manbaga tegishli).
 */
export function cashEntryLocks(t: { refType: string | null; loanId: string | null; projectId: string | null }) {
  if (t.refType && !CALENDAR_REFS.has(t.refType)) return { type: true, amount: true, account: true, category: false, why: "Hujjatga bog'langan yozuv — summa, tur va hisob hujjatning o'zida o'zgaradi" };
  if (t.loanId || t.projectId) return { type: true, amount: false, account: false, category: true, why: "Kredit / loyiha yozuvi — manba va tur o'zgarmaydi (kerak bo'lsa bekor qilib, Kirim-Chiqimda qayta kiriting)" };
  return { type: false, amount: false, account: false, category: false, why: null };
}

/** Tahrir oynasi ochilgandagi holat: saqlashda bazadagisi boshqacha bo'lsa — boshqa joyda o'zgartirilgan (ustma-ust yozilmasin). */
export const cashEntrySig = (t: { type: string; amount: unknown; date: Date; cashAccountId: string; category: string; subCategory: string | null; counterparty: string | null; note: string | null; customerId?: string | null }) =>
  [t.type, Number(t.amount).toFixed(2), isoDate(t.date), t.cashAccountId, t.category, t.subCategory ?? "", t.counterparty ?? "", t.note ?? "", t.customerId ?? ""].join("|");

export type CashEntryEdit = {
  /** Berilmasa — turi o'zgarmaydi */
  type?: "INCOME" | "EXPENSE" | null;
  date: Date; cashAccountId: string; amount: number; category: string; subCategory?: string | null;
  counterparty?: string | null; note?: string | null; sig: string;
  /** Mijoz qarziga (`CashEntryInput.customerId`); berilmasa (undefined) — o'zgarmaydi, null — qarzdan olinadi */
  customerId?: string | null;
  /**
   * Kredit / loyiha manbasida — qaysi qarz / loyiha (`categoryLinks`). Boshqa manbadan shunday manbaga o'tilsa shart; o'z
   * manbasida bog'lanmagan yozuvga ixtiyoriy. Allaqachon bog'langan yozuvda e'tiborsiz — bog'lanish o'zgarmaydi.
   */
  loanId?: string | null;
  projectId?: string | null;
  /** «Mijozi aniqlanmagan» — «Savdo» kirimi mijozsiz (izoh shart) */
  customerUnknown?: boolean;
  /** Kassa / bank tahriri: sub manba majburiy (`subCategoryMissing`) */
  requireSub?: boolean;
  /** Transport chiqimining mashinasi (`cashVehicleLink`); berilmasa (undefined) — o'zgarmaydi, null — olinadi */
  vehicleId?: string | null;
};

const effect = (type: string, amount: number) => (type === "INCOME" ? amount : -amount);
const sameDay = (a: Date, b: Date) => isoDate(a) === isoDate(b);

/**
 * Kirim/chiqimni tuzatish: turi (chiqim ⇄ kirim), sana, hisob, summa, manba, sub manba, kontragent, izoh.
 * Kategoriya qoidasi yozishdagi bilan bir xil (manba yangi turga mos bo'lsin); kredit / loyiha manbasiga o'tkazilsa —
 * qaysi qarz / loyiha ekani shart (masalan, oddiy chiqim → «Qarz berildi»). Bog'langan yozuvning bog'lanishi o'zgarmaydi.
 * Qulflangan ustunlar — `cashEntryLocks`. Hisob bo'yicha navbat ostida: tahrirdan keyin qaysi hisob kamaysa (chiqim
 * ko'paydi, kirim kamaydi, kirim chiqimga aylandi, boshqa hisobga ko'chdi) — minusga tushmasin. AuditLog'ga UPDATE.
 */
export async function updateCashEntry(id: string, d: CashEntryEdit, userId: string): Promise<{ error?: string }> {
  const amount = r2(d.amount);
  if (!(amount > 0)) return { error: "Summa 0 dan katta bo'lsin" };
  if (amount > MAX_AMOUNT) return { error: "Summa juda katta" };
  if (!Number.isFinite(d.date.getTime())) return { error: "Sana noto'g'ri" };
  if (d.date.getTime() > Date.now() + 86_400_000) return { error: "Sana kelajakda bo'lmasin" };
  const t = await db.cashTransaction.findUnique({ where: { id } });
  if (!t) return { error: "Yozuv topilmadi" };
  const block = cashEntryEditBlock(t);
  if (block) return { error: block };
  const lock = cashEntryLocks(t);
  const type = d.type ?? (t.type as "INCOME" | "EXPENSE");
  if (lock.type && type !== t.type) return { error: lock.why! };
  if (lock.amount && Math.abs(amount - Number(t.amount)) > 0.005) return { error: lock.why! };
  if (lock.account && d.cashAccountId !== t.cashAccountId) return { error: lock.why! };
  if (lock.category && d.category !== t.category) return { error: lock.why! };
  if (d.category === PEREKIT_CATEGORY) return { error: "Perekit — hisoblararo o'tkazma: «Kassa ⇄ bank» orqali yozing" };
  if (d.cashAccountId !== t.cashAccountId) {
    const acc = await db.cashAccount.findFirst({ where: { id: d.cashAccountId, isActive: true }, select: { id: true } });
    if (!acc) return { error: "Kassa/hisob topilmadi yoki yopilgan" };
  }
  const top = makeResolver(await loadCategoriesFor([d.category]))(d.category)?.top;
  // Bog'lanmagan yozuvni kredit / loyihaga bog'lash mumkin; bog'langanining bog'lanishi o'zgarmaydi (manbasi ham qulf)
  const linkable = !t.loanId && !t.projectId;
  // Kredit / loyiha manbasiga boshqa manbadan o'tilsa — qaysi qarz / loyiha ekani shart (Kirim-Chiqim formasidagi kabi)
  if (linkable && d.category !== t.category && top?.needs === "LOAN" && !d.loanId) return { error: `«${top.name}» — qaysi kredit / qarz ekanini tanlang` };
  if (linkable && d.category !== t.category && top?.needs === "PROJECT" && !d.projectId) return { error: `«${top.name}» — loyihani tanlang` };
  const links = await categoryLinks({ type, category: d.category, subCategory: d.subCategory || null, loanId: linkable ? d.loanId : null, projectId: linkable ? d.projectId : null });
  if ("error" in links) return { error: links.error };
  const link = linkable ? { loanId: links.data.loanId, projectId: links.data.projectId, loanPart: links.data.loanPart } : {};
  if (d.requireSub && !links.data.subCategory) {
    const miss = await subCategoryMissing(d.category);
    if (miss) return { error: miss };
  }
  const cust = await customerLink(d.customerId === undefined ? t.customerId : d.customerId, t.supplierId, d.counterparty);
  if ("error" in cust) return { error: cust.error };
  if (cust.customerId && t.refType && !CALENDAR_REFS.has(t.refType)) return { error: "Hujjatga bog'langan yozuv mijoz qarziga yozilmaydi" };
  // Bir pul ikki qarzda turmasin: kredit / loyiha yozuvi mijoz qarziga bog'lanmaydi
  if (cust.customerId && (link.loanId || link.projectId)) return { error: "Kredit / loyiha yozuvi mijoz qarziga bog'lanmaydi — «Mijoz qarziga» maydonini tozalang" };
  if (links.dividend) {
    const miss = await dividendMissing({ type, category: links.data.category ?? d.category, subCategory: links.data.subCategory, counterparty: cust.counterparty, note: d.note });
    if (miss) return { error: miss };
  }
  // Mashina: manba / tur transport chiqimidan boshqaga o'zgarsa — o'zi olinadi (eski mashina noto'g'ri qatorda qolmasin)
  const newCat = links.data.category ?? d.category;
  // Avval ham mijozsiz «Savdo» bo'lgan yozuvning boshqa maydonini tuzatish mumkin; yangi mijozsiz «Savdo» paydo bo'lmasin
  const wasUnlinked = t.type === "INCOME" && t.category === SALES_CATEGORY && !t.customerId;
  const noCust = wasUnlinked || t.supplierId ? null : salesCustomerMissing({ type, category: newCat, customerId: cust.customerId, unknown: d.customerUnknown, note: d.note });
  if (noCust) return { error: noCust };
  if (d.vehicleId && t.refType) return { error: "Hujjatga bog'langan yozuvga mashina yozilmaydi — mashina hujjatning o'zida" };
  const wantVeh = d.vehicleId === undefined ? t.vehicleId : d.vehicleId;
  let veh = await cashVehicleLink({ type, category: newCat, subCategory: links.data.subCategory, vehicleId: wantVeh });
  if ("error" in veh) {
    if (d.vehicleId) return { error: veh.error };
    veh = { vehicleId: null };
  }
  const data = {
    type, date: d.date, cashAccountId: d.cashAccountId, amount, category: newCat, subCategory: links.data.subCategory,
    counterparty: cust.counterparty, customerId: cust.customerId, note: d.note?.trim() || null, vehicleId: veh.vehicleId, ...link,
  };
  return db.$transaction(async (tx) => {
    for (const a of [...new Set([t.cashAccountId, d.cashAccountId])].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"cashtx:" + a}))`;
    const cur = await tx.cashTransaction.findUniqueOrThrow({ where: { id } });
    if (cur.cancelledAt || cashEntrySig(cur) !== d.sig || (linkable && (cur.loanId || cur.projectId))) throw new CashError("Yozuv boshqa joyda o'zgartirildi yoki bekor qilindi — sahifani yangilang");
    const err = await balanceDropError(tx, [{ accountId: cur.cashAccountId, delta: -effect(cur.type, Number(cur.amount)) }, { accountId: d.cashAccountId, delta: effect(type, amount) }]);
    if (err) throw new CashError(type !== cur.type && type === "EXPENSE" ? `Kirim chiqimga aylansa hisob minusga tushadi. ${err}` : err);
    // Sana o'zgarmagan bo'lsa — asl vaqt (soat) qoladi: jurnal tartibi tahrirdan keyin buzilmasin
    await tx.cashTransaction.update({ where: { id }, data: { ...data, date: sameDay(d.date, cur.date) ? cur.date : d.date } });
    // Nasiyali chiqim: summa o'zgarsa qarz ham; kirimga aylansa qarz bekor
    if (type !== "EXPENSE") await cancelDebtOf(tx, id, "Kassa yozuvi kirimga aylantirildi", userId);
    else if (Math.abs(amount - Number(cur.amount)) > 0.005) await tx.employeeDebt.updateMany({ where: { cashTxId: id, cancelledAt: null }, data: { amount } });
    const before = { type: cur.type, date: cur.date, cashAccountId: cur.cashAccountId, amount: cur.amount, category: cur.category, subCategory: cur.subCategory, counterparty: cur.counterparty, customerId: cur.customerId, note: cur.note, vehicleId: cur.vehicleId, ...(linkable ? { loanId: cur.loanId, projectId: cur.projectId, loanPart: cur.loanPart } : {}) };
    await audit(tx, userId, "UPDATE", "CashTransaction", id, before, data);
    return {};
  }).catch((e: Error) => { if (e instanceof CashError) return { error: e.message }; throw e; });
}

/** Yozuvni qo'lda bekor qilib bo'lmasa — sababi (veb jadvalidagi va mobil kartochkadagi tugma shu bilan ko'rinadi). */
export async function cashEntryLocked(t: { id: string; refType: string | null; cancelledAt?: Date | null }): Promise<string | null> {
  if (t.cancelledAt) return "Bu yozuv allaqachon bekor qilingan";
  if (t.refType && t.refType !== "GoodsReceipt" && !CALENDAR_REFS.has(t.refType)) return "Hujjatga bog'langan yozuvni bekor qilib bo'lmaydi — hujjatning o'zi orqali";
  // `count` bekor qilingan zayavkani ham ko'radi: zanjir puli zanjirda boshqariladi (xavfsiz tomon)
  if (t.refType === "GoodsReceipt" && (await db.supplyRequest.count({ where: { cashTxId: t.id } }))) return "Bu chiqim ta'minot zayavkasining puli — Ta'minot bo'limida boshqariladi";
  return null;
}

/**
 * To'lanmagan kirimni to'lash: moliya hisobni tanlaydi, kirimning QOLGAN summasi (yoki kiritilgan qismi)
 * chiqim bo'lib yoziladi. To'langan = kirimga bog'langan barcha chiqimlar (qo'lda bog'langan qisman to'lov ham).
 * Kirim bo'yicha qulf — ikki marta bosilsa ikkinchisi qolgan summani 0 ko'radi (`paid: 0`); ortiqcha to'lov rad etiladi.
 * Veb Kirim-Chiqim → «To'lanmagan kirimlar» (`cashflow/actions.ts` → `payReceipt`) va mobil kirim kartochkasi shu yerdan.
 */
export async function payReceiptEntry(receiptId: string, input: { cashAccountId: string; amount: number | null }, userId: string): Promise<{ error?: string; paid?: number; left?: number }> {
  const acc = await db.cashAccount.findFirst({ where: { id: input.cashAccountId, isActive: true } });
  if (!acc) return { error: "Kassa/hisob tanlanmagan" };
  // Bo'sh — qolgan summaning hammasi; kiritilsa — qisman to'lov
  const part = input.amount;
  if (part != null && !(Number.isFinite(part) && part > 0 && part <= MAX_AMOUNT)) return { error: "To'lov summasi noto'g'ri" };
  return db.$transaction(async (tx) => {
    await lockReceipt(tx, receiptId);
    const st = await receiptPayState(tx, receiptId);
    if (!st) throw new CashError("Kirim hujjati topilmadi");
    if (st.cancelled) throw new CashError(`${st.docNo} bekor qilingan — to'lanmaydi`);
    if (st.left <= 0.005) return { paid: 0, left: 0 }; // allaqachon to'liq to'langan (ikki marta bosilgan)
    if (part != null && part > st.left + 0.005) throw new CashError(`${st.docNo} bo'yicha qolgan to'lov ${money(st.left)} — ${money(part)} ortiqcha`);
    const amount = part ?? st.left;
    // Naqd kassadan to'lov qoldiqdan oshmasin — bankdan to'lash yoki avval kassani to'ldirish kerak
    const err = await cashOutflowError(tx, acc.id, amount);
    if (err) throw new CashError(err);
    const t = await tx.cashTransaction.create({
      data: {
        type: "EXPENSE", date: new Date(), cashAccountId: acc.id, amount, category: "Xomashyo",
        supplierId: st.supplierId, counterparty: st.supplierName,
        note: `Kirim ${st.docNo} · ${st.lines} qator (moliya to'ladi${amount < st.left - 0.005 ? `, qisman: ${money(amount)} / ${money(st.left)}` : ""})`,
        refType: "GoodsReceipt", refId: st.id, createdById: userId,
      },
    });
    await audit(tx, userId, "CREATE", "CashTransaction", t.id, undefined, t);
    return { paid: amount, left: r2(st.left - amount) };
  }).catch((e: Error) => { if (e instanceof CashError) return { error: e.message }; throw e; });
}
