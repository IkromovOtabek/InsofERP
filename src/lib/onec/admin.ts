import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { Prisma } from "@/generated/prisma";
import type { OneCStatus } from "@/generated/prisma";
import { parseInn } from "@/lib/inn";
import { ONEC_ACCOUNT_RE, PAY_KEY, TRANSFER_KEY } from "./labels";

/** 1C bo'limining yozuv amallari. Ruxsat chaqiruvchida (`moliya.onec`), hammasi AuditLog'da. */
export type OneCResult = { ok: true; note?: string } | { error: string };

export async function saveOneCConfig(d: { enabled: boolean; startDate: Date | null }, userId: string): Promise<OneCResult> {
  if (d.enabled && !d.startDate) return { error: "Boshlanish sanasini tanlang" };
  await db.$transaction(async (tx) => {
    const before = await tx.oneCConfig.findUnique({ where: { id: "main" } });
    const after = await tx.oneCConfig.upsert({ where: { id: "main" }, update: d, create: { id: "main", ...d } });
    await audit(tx, userId, before ? "UPDATE" : "CREATE", "OneCConfig", "main", before && { enabled: before.enabled, startDate: before.startDate }, { enabled: after.enabled, startDate: after.startDate });
  });
  return { ok: true };
}

/** `account` va `name` ikkalasi ham bo'sh — moslash olib tashlanadi. */
export async function saveOneCMap(d: { key: string; account: string; name: string | null; needParty: boolean }, userId: string): Promise<OneCResult> {
  const account = d.account.trim(), name = d.name?.replace(/\s+/g, " ").trim() || null;
  const isAcc = d.key.startsWith("acc:");
  const known = d.key === PAY_KEY || d.key === TRANSFER_KEY
    || (isAcc && !!(await db.cashAccount.findFirst({ where: { id: d.key.slice(4), type: "BANK" }, select: { id: true } })))
    || (d.key.startsWith("cat:") && !!(await db.cashCategory.findUnique({ where: { id: d.key.slice(4) }, select: { id: true } })));
  if (!known) return { error: "Hisob yoki manba topilmadi — sahifani yangilang" };
  const before = await db.oneCMap.findUnique({ where: { key: d.key } });
  if (!account && !name) {
    if (!before) return { ok: true, note: "Bo'sh" };
    await db.$transaction(async (tx) => { await tx.oneCMap.deleteMany({ where: { key: d.key } }); await audit(tx, userId, "DELETE", "OneCMap", d.key, before); });
    return { ok: true, note: "Olib tashlandi" };
  }
  if (!ONEC_ACCOUNT_RE.test(account)) return { error: "1C hisobi 4 raqam bo'lsin (masalan 6010 yoki 6410.1)" };
  if (isAcc) {
    if (!name || !/^\d{20}$/.test(name.replace(/\s/g, ""))) return { error: "Bank hisob raqami 20 raqamdan iborat bo'lsin" };
    if (await db.oneCMap.findFirst({ where: { name: name.replace(/\s/g, ""), key: { startsWith: "acc:", not: d.key } } })) return { error: "Bu hisob raqami boshqa bank hisobiga yozilgan" };
  }
  const data = { account, name: isAcc ? name!.replace(/\s/g, "") : name, needParty: isAcc || d.key === TRANSFER_KEY ? false : d.needParty };
  await db.$transaction(async (tx) => {
    const after = await tx.oneCMap.upsert({ where: { key: d.key }, update: data, create: { key: d.key, ...data } });
    await audit(tx, userId, before ? "UPDATE" : "CREATE", "OneCMap", d.key, before ?? undefined, after);
  });
  return { ok: true };
}

const OPEN: OneCStatus[] = ["BLOCKED", "READY", "ERROR"];
const STALE: OneCResult = { error: "Yozuv o'zgargan — sahifani yangilang" };

/** `sig` — ekrandagi holat: orada ERP'da o'zgargan yozuv ko'r-ko'rona belgilanmasin. */
async function move(id: string, sig: string, from: OneCStatus[], userId: string, change: (d: { op: string; factHash: string; sentHash: string | null; manual: boolean; remoteRef: string | null }) => Prisma.OneCDocUpdateManyMutationInput | string, info?: object): Promise<OneCResult> {
  return db.$transaction(async (tx) => {
    const d = await tx.oneCDoc.findUnique({ where: { id } });
    if (!d || d.stateSig !== sig || !from.includes(d.status)) return STALE;
    const data = change(d);
    if (typeof data === "string") return { error: data };
    const n = await tx.oneCDoc.updateMany({ where: { id, stateSig: sig, status: d.status }, data: { ...data, stateSig: `qol:${Date.now()}` } });
    if (!n.count) return STALE;
    await audit(tx, userId, "STATUS_CHANGE", "OneCDoc", id, { status: d.status, op: d.op }, { status: data.status, source: d.source, sourceId: d.sourceId, amount: d.amount, ...info });
    return { ok: true };
  });
}

/** 1C ga yuborilmasin (masalan, 1C da boshqa hujjat bilan yopilgan). Faqat hali 1C ga bormagan yozuv. */
export const skipOneC = (id: string, sig: string, reason: string, userId: string) => {
  const why = reason.trim().slice(0, 300);
  if (why.length < 3) return Promise.resolve<OneCResult>({ error: "Sababini yozing" });
  return move(id, sig, OPEN, userId, (d) => (d.sentHash ? "1C da bor hujjat chetga qo'yilmaydi" : { status: "SKIPPED", skipReason: why }), { reason: why });
};

export const unskipOneC = (id: string, sig: string, userId: string) => move(id, sig, ["SKIPPED"], userId, () => ({ status: "READY", skipReason: null }));

/** Buxgalter 1C da o'zi kiritgan / tuzatgan / bekor qilgan. */
export const markOneCDone = (id: string, sig: string, userId: string) =>
  move(id, sig, OPEN, userId, (d) => ({ status: "SENT", manual: true, sentAt: new Date(), problems: [], lastError: null, sentHash: d.op === "CANCEL" ? d.sentHash : d.factHash }), { manual: true });

/** Qo'lda qo'yilgan belgini qaytarish (adashib bosilgan). Tizim o'zi yuborgan hujjatga tegmaydi. */
export const unmarkOneC = (id: string, sig: string, userId: string) =>
  move(id, sig, ["SENT"], userId, (d) => {
    if (!d.manual || d.remoteRef) return "Tizim yuborgan hujjat navbatga qaytarilmaydi";
    // CANCEL va UPDATE da hujjat 1C da baribir bor — faqat shu o'zgarish qayta navbatga tushadi
    return { status: "READY", manual: false, sentAt: null, sentHash: d.op === "CREATE" ? null : d.op === "UPDATE" ? "qayta" : d.sentHash };
  });

/** INN'siz kontragentga INN yozish (bor INN bu yerdan o'zgartirilmaydi — kartasidan). */
export async function setPartyInn(type: "customer" | "supplier", id: string, raw: string, userId: string): Promise<OneCResult> {
  const p = parseInn(raw);
  if (p.error !== undefined) return { error: p.error };
  if (!p.inn) return { error: "INN kiriting" };
  const inn = p.inn;
  const other = type === "customer"
    ? await db.customer.findUnique({ where: { inn }, select: { id: true, name: true } })
    : await db.supplier.findUnique({ where: { inn }, select: { id: true, name: true } });
  if (other && other.id !== id) return { error: `Bu INN «${other.name}» kartasida bor` };
  try {
    return await db.$transaction(async (tx) => {
      const where = { id, inn: null }, data = { inn };
      const n = type === "customer" ? await tx.customer.updateMany({ where, data }) : await tx.supplier.updateMany({ where, data });
      if (!n.count) return { error: "INN allaqachon yozilgan — sahifani yangilang" };
      await audit(tx, userId, "UPDATE", type === "customer" ? "Customer" : "Supplier", id, { inn: null }, { inn, by: "1c" });
      return { ok: true as const };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { error: "Bu INN boshqa kartada bor" };
    throw e;
  }
}



