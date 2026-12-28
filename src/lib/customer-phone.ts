import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { matchKey } from "@/lib/excel";
import { formatPhone, normalizePhone, phonesInText } from "@/lib/phone";

/**
 * Bitta telefon — bitta mijoz (Sarvar topshirig'i, 2026-12-26): mijoz ochiladigan HAMMA joy (veb karta, zayavka formasi va
 * Excel ko'rinishi, mobil, realizatsiya, importlar, CRM, sayt arizasi, amoCRM) shu yerdan tekshiradi. Raqam kartaning
 * telefonida, qo'shimcha raqamlarida yoki nomi / boshqa nomlari ichida («Yangiyo'l(90 123 45 67)») bo'lishi mumkin.
 *  · odam to'ldiradigan forma — band raqam rad etiladi, mavjud karta ko'rsatiladi; faqat direktor sabab yozib o'tkazadi;
 *  · import va avtomatik yo'llar — yangi karta ochilmaydi, mavjudiga bog'lanadi; bir nechtasida bo'lsa — aniq xato.
 */

type Client = Prisma.TransactionClient | typeof db;

export type PhoneOwner = { id: string; name: string; phone: string; isActive: boolean };

type Row = { name: string; aliases?: string[]; phone: string | null; phoneNorm?: string | null; extraPhones?: { phone: string }[] };
export const PHONE_SELECT = { id: true, name: true, aliases: true, phone: true, phoneNorm: true, isActive: true, extraPhones: { select: { phone: true } } } as const;

/** Kartaga tegishli barcha raqamlar. */
export function phonesOf(c: Row): string[] {
  const out = new Set<string>();
  for (const p of [c.phoneNorm, c.phone, ...(c.extraPhones ?? []).map((e) => e.phone)]) { const n = normalizePhone(p); if (n) out.add(n); }
  for (const t of [c.name, ...(c.aliases ?? [])]) for (const p of phonesInText(t)) out.add(p);
  return [...out];
}

/** Karta telefoni: maydondagisi, bo'sh bo'lsa nom ichidagi yagona to'liq raqam. `phoneNorm` bilan birga yoziladi. */
export function phoneFields(name: string, phone: string | null | undefined): { phone: string | null; phoneNorm: string | null } {
  const raw = phone?.trim() || null;
  if (raw) { const n = normalizePhone(raw); return { phone: n ?? raw, phoneNorm: n }; }
  const inName = phonesInText(name);
  return inName.length === 1 ? { phone: inName[0]!, phoneNorm: inName[0]! } : { phone: null, phoneNorm: null };
}

export const PHONE_FORMAT_ERROR = "Telefon noto'g'ri — +998 va 9 ta raqam, masalan +998 90 123 45 67";

/** Raqam egalari (ichki kartalarsiz; faollari oldin). Bo'sh / yaroqsiz raqam — hech kim. */
export async function phoneOwners(phone: string | null | undefined, exceptId?: string | null, client: Client = db): Promise<PhoneOwner[]> {
  const n = normalizePhone(phone);
  if (!n) return [];
  const list = await client.customer.findMany({
    where: { isInternal: false, ...(exceptId ? { id: { not: exceptId } } : {}) },
    orderBy: [{ isActive: "desc" }, { createdAt: "asc" }], select: PHONE_SELECT,
  });
  return list.filter((c) => phonesOf(c).includes(n)).map((c) => ({ id: c.id, name: c.name, phone: n, isActive: c.isActive }));
}

/** Shu raqam bilan karta ochish navbati (tranzaksiya oxirigacha) — ikki oyna bir vaqtda ochmasin. Nom qulfidan KEYIN olinadi. */
export async function lockPhone(tx: Prisma.TransactionClient, phone: string | null | undefined) {
  const n = normalizePhone(phone);
  if (n) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"customer-phone:" + n}))`;
}

export class PhoneTaken extends Error {}

export function phoneTakenError(owners: PhoneOwner[], director = false): string {
  const names = owners.slice(0, 3).map((o) => `«${o.name}»${o.isActive ? "" : " (nofaol)"}`).join(", ");
  return `${formatPhone(owners[0]!.phone)} — ${names} mijozining telefoni. Bitta raqam bilan ikkinchi karta ochilmaydi — ro'yxatdan o'shani tanlang`
    + (director ? " yoki sababini yozib saqlang" : ". Istisnoni faqat direktor mijoz kartasida ochadi");
}

/** Kartadagi YANGI raqamlar (telefon maydoni va nom ichida; tahrirda — oldin bo'lmaganlari), band bo'lsa — egalari. */
export async function takenPhones(next: { name: string; phone: string | null }, cur: { id: string; name: string; phone: string | null } | null, client: Client = db): Promise<PhoneOwner[]> {
  const had = new Set(cur ? phonesOf(cur) : []);
  for (const p of phonesOf(next)) {
    if (had.has(p)) continue;
    const owners = await phoneOwners(p, cur?.id, client);
    if (owners.length) return owners;
  }
  return [];
}
/** `takenPhones` ni tranzaksiyada qayta tekshirishdan oldin — shu raqamlar navbati. */
export async function lockPhones(tx: Prisma.TransactionClient, next: { name: string; phone: string | null }) {
  for (const p of phonesOf(next).sort()) await lockPhone(tx, p);
}

/**
 * Avtomatik yo'llar (realizatsiya, importlar): nomi ro'yxatda yo'q xaridorning raqami kimda bo'lsa — o'sha karta (faoli, eng eskisi),
 * yangi karta ochilmaydi. Raqam yo'q yoki egasiz — null.
 */
export async function phoneOwnerFor(tx: Prisma.TransactionClient, name: string, phone?: string | null): Promise<PhoneOwner | null> {
  const p = phoneFields(name, phone).phoneNorm;
  if (!p) return null;
  await lockPhone(tx, p);
  return (await phoneOwners(p, null, tx))[0] ?? null;
}

// ───────────────────────── O'xshash mijoz (ogohlantirish) ─────────────────────────

/** Nomning so'z qismi: telefon, raqam va belgilarsiz, h = x, o'/u farqsiz («Yangiyul 90 123…» = «Yangiyo'l(…)»). */
export const nameStem = (s: string) => matchKey(s.replace(/\d+/g, " ")).replace(/o/g, "u");

/** Bir harfgacha farq (almashgan, tushib qolgan yoki ortiqcha). */
export function nearlySame(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  let j = 0; while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}

/** Mijoz nomi o'rnida ko'p yoziladigan hududlar: nomning o'zi odamni bildirmaydi — «Yangiyo'l» o'nlab mijozda bor. */
const PLACES = `Toshkent,Chinoz,Bo'ka,Yangiyo'l,Xovos,Keles,Guliston,Sirdaryo,Olmaliq,Angren,Bekobod,Ohangaron,Parkent,Piskent,Qibray,Zangiota,Nurafshon,
To'ytepa,Chirchiq,Bo'stonliq,G'azalkent,Oqqo'rg'on,Quyi Chirchiq,O'rta Chirchiq,Yuqori Chirchiq,Do'stobod,Yangiobod,Yangiyer,Shirin,Boyovut,Sardoba,
Oqoltin,Mirzaobod,Sayxunobod,Samarqand,Jizzax,Buxoro,Navoiy,Andijon,Namangan,Farg'ona,Qo'qon,Qarshi,Termiz,Urganch,Xiva,Nukus,Sergeli,Chilonzor,
Yunusobod,Yakkasaroy,Mirobod,Olmazor,Uchtepa,Shayxontohur,Yashnobod,Bektemir,Mirzo Ulug'bek,Xonobod,Sebzor,Paxta,Soldatskiy`.split(",").map((x) => nameStem(x));

/** Matnda (telefonidan tashqari) faqat hudud nomi bor — kimligi noma'lum, nom bo'yicha bog'lanmaydi va taklif qilinmaydi. */
export const isPlaceName = (s: string) => { const k = nameStem(s); return !!k && PLACES.some((p) => nearlySame(p, k)); };

export type SimilarCustomer = { id: string; name: string; phone: string | null; why: string };

/** O'xshash kartalar: telefonning oxirgi 7 raqami bir xil (operator kodi boshqa) yoki nomi deyarli bir xil. Eng yaqini oldin. */
export function similarIn<T extends Row & { id: string }>(list: T[], input: { name: string; phone?: string | null }, limit = 5): SimilarCustomer[] {
  const mine = new Set([normalizePhone(input.phone), ...phonesInText(input.name)].filter((x): x is string => !!x));
  const stem = nameStem(input.name);
  // Hudud nomi va o'z telefoni yozilgan: nomi bir xil bo'lgani odam bir xil degani emas — faqat telefon mosligi ko'rsatiladi
  const nameOnly = !(mine.size && isPlaceName(input.name));
  // Nomdagi 4 xonali «dum» — telefonning oxiri («Xovos0066», «Boka 3372»)
  const tails = new Set([...input.name.matchAll(/(?<!\d)\d{4}(?!\d)/g)].map((m) => m[0]));
  const out: (SimilarCustomer & { rank: number })[] = [];
  for (const c of list) {
    const ph = phonesOf(c);
    const same = ph.some((p) => mine.has(p));
    const near = !same && ph.some((p) => [...mine].some((m) => m.slice(-7) === p.slice(-7)));
    const nameLike = stem.length >= 3 && [c.name, ...(c.aliases ?? [])].some((n) => nearlySame(nameStem(n), stem));
    const tail = nameLike && ph.some((p) => tails.has(p.slice(-4)));
    const rank = same ? 4 : near ? 3 : tail ? 2 : nameLike && nameOnly ? 1 : 0;
    if (rank) out.push({ id: c.id, name: c.name, phone: c.phone, rank, why: ["", "nomi o'xshash", "nomi va telefon oxiri mos", "telefon oxiri bir xil", "telefon bir xil"][rank]! });
  }
  return out.sort((a, b) => b.rank - a.rank).slice(0, limit).map((x) => ({ id: x.id, name: x.name, phone: x.phone, why: x.why }));
}

export async function similarCustomers(input: { name: string; phone?: string | null; exceptId?: string | null }): Promise<SimilarCustomer[]> {
  const list = await db.customer.findMany({ where: { isInternal: false, ...(input.exceptId ? { id: { not: input.exceptId } } : {}) }, select: PHONE_SELECT });
  return similarIn(list, input);
}
