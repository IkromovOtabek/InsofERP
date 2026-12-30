/**
 * Tashqi API ruxsatlari katalogi (Sozlamalar → API ulanishlar). Bitta manba: sahifadagi belgilar, tekshiruv (`gate.ts`)
 * va hamkorga beriladigan qo'llanma shundan yasaladi. Brauzerda ham ishlatiladi — baza importi bo'lmasin.
 *
 * `field` ruxsat o'zi manzil ochmaydi: boshqa bo'lim javobiga qo'shimcha maydon qo'shadi (telefon, narx, suhbat matni).
 * Bu yerda yo'q narsa API orqali umuman berilmaydi: kassa, ish haqi, tannarx va foyda, parollar, qo'ng'iroq audiosi.
 */
export type ScopeDef = { key: string; label: string; hint: string; sensitive?: boolean; field?: boolean };
export type ScopeGroup = { label: string; scopes: ScopeDef[] };

export const SCOPE_GROUPS: ScopeGroup[] = [
  { label: "Sotuv CRM", scopes: [
    { key: "crm.deals", label: "Sdelkalar va voronka", hint: "Bosqich, summa, mas'ul, manba, rad etish sababi" },
    { key: "crm.calls", label: "Qo'ng'iroqlar", hint: "Kim, qachon, necha soniya, javob berildimi; operatorlar statistikasi" },
    { key: "crm.contacts", label: "Aloqalar natijasi", hint: "Menejer yozgan natija, taklif narxi, keyingi aloqa sanasi" },
    { key: "crm.tasks", label: "Vazifalar", hint: "Muddat, mas'ul, bajarildimi" },
    { key: "crm.call_text", label: "Suhbat matni va AI xulosasi", hint: "Qo'ng'iroqlar javobiga qo'shiladi. Mijoz bilan gaplashilgan so'zlarning o'zi", sensitive: true, field: true },
  ] },
  { label: "Mijozlar", scopes: [
    { key: "customers", label: "Mijozlar ro'yxati", hint: "Nomi, holati, hududi, manbasi, mas'ul xodimi" },
    { key: "customers.phone", label: "Telefon, STIR va manzil", hint: "Yopiq bo'lsa raqamlar hamma javobda yashiriladi, izoh va nomlar ichida ham", sensitive: true, field: true },
  ] },
  { label: "Sotuv va yetkazish", scopes: [
    { key: "orders", label: "Zayavkalar", hint: "Holat, sana, mijoz, mahsulot va miqdor" },
    { key: "orders.price", label: "Zayavka narxlari", hint: "Zayavkalar javobiga narx va summa qo'shiladi", sensitive: true, field: true },
    { key: "trips", label: "Reyslar (yetkazish)", hint: "Holat, miqdor, yuklangan va yetkazilgan vaqt" },
    { key: "products", label: "Mahsulotlar", hint: "Nomi, birligi, sotuv narxi" },
    { key: "sales", label: "Realizatsiya", hint: "Sotilgan mahsulot, miqdor va tushum. Tannarx va foyda berilmaydi", sensitive: true },
  ] },
  { label: "Moliya va sklad", scopes: [
    { key: "payments", label: "Mijoz to'lovlari", hint: "Sana, mijoz, summa. Kassa qoldig'i berilmaydi", sensitive: true },
    { key: "debts", label: "Debitorka", hint: "Kim qancha qarz, muddati o'tgan qismi", sensitive: true },
    { key: "stock", label: "Tayyor mahsulot qoldig'i", hint: "Jami, band va erkin qoldiq" },
  ] },
  { label: "Ishlab chiqarish", scopes: [
    { key: "brigades", label: "Brigadalar", hint: "Brigada nomi va boshlig'ining ismi. A'zolar, telefon va ish haqi berilmaydi" },
  ] },
  { label: "Xodimlar", scopes: [
    { key: "staff", label: "Sotuv xodimlari ro'yxati", hint: "Ismi va lavozimi. Ish haqi, telefon va davomat berilmaydi" },
  ] },
];

export const SCOPES: ScopeDef[] = SCOPE_GROUPS.flatMap((g) => g.scopes);
export const SCOPE_KEYS = new Set(SCOPES.map((s) => s.key));
export const scopeLabel = (k: string) => SCOPES.find((s) => s.key === k)?.label ?? k;

export type ResourceKey = "deals" | "pipelines" | "calls" | "call-stats" | "contacts" | "tasks" | "customers" | "orders" | "trips" | "products" | "sales" | "payments" | "debts" | "stock" | "brigades" | "staff";
export type ResourceDef = {
  key: ResourceKey; label: string; scope: string;
  /** Davr filtri qaysi sana bo'yicha; yo'q — davrsiz ro'yxat */
  period?: string;
  /** `updated_since` qabul qiladi */
  updated?: boolean;
  /** Og'ir hisob: daqiqasiga kamroq so'rov, davr qisqaroq */
  heavy?: boolean;
};

export const RESOURCES: ResourceDef[] = [
  { key: "deals", label: "Sdelkalar", scope: "crm.deals", period: "ochilgan sana", updated: true },
  { key: "pipelines", label: "Voronka va bosqichlar", scope: "crm.deals" },
  { key: "calls", label: "Qo'ng'iroqlar", scope: "crm.calls", period: "qo'ng'iroq vaqti" },
  { key: "call-stats", label: "Qo'ng'iroqlar statistikasi", scope: "crm.calls", period: "qo'ng'iroq vaqti", heavy: true },
  { key: "contacts", label: "Aloqalar natijasi", scope: "crm.contacts", period: "aloqa sanasi" },
  { key: "tasks", label: "Vazifalar", scope: "crm.tasks", period: "muddati" },
  { key: "customers", label: "Mijozlar", scope: "customers", updated: true },
  { key: "orders", label: "Zayavkalar", scope: "orders", period: "zayavka sanasi", updated: true },
  { key: "trips", label: "Reyslar", scope: "trips", period: "ochilgan vaqt" },
  { key: "products", label: "Mahsulotlar", scope: "products" },
  { key: "sales", label: "Realizatsiya", scope: "sales", period: "sotuv sanasi", heavy: true },
  { key: "payments", label: "Mijoz to'lovlari", scope: "payments", period: "to'lov sanasi" },
  { key: "debts", label: "Debitorka", scope: "debts", heavy: true },
  { key: "stock", label: "Tayyor mahsulot qoldig'i", scope: "stock", heavy: true },
  { key: "brigades", label: "Brigadalar", scope: "brigades" },
  { key: "staff", label: "Sotuv xodimlari", scope: "staff" },
];
export const resourceLabel = (k: string | null) => (k === null ? "Noma'lum manzil" : k === "index" ? "Ulanishni tekshirish" : RESOURCES.find((r) => r.key === k)?.label ?? k);

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 200;
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 366;
export const HEAVY_MAX_DAYS = 31;
export const HEAVY_PER_MIN = 6;
export const LOG_KEEP_DAYS = 90;

export const API_ERROR: Record<string, string> = {
  NO_KEY: "Kalit yuborilmagan yoki noto'g'ri",
  REVOKED: "Ulanish uzilgan",
  PAUSED: "Ulanish vaqtincha to'xtatilgan",
  EXPIRED: "Kalit muddati tugagan",
  BAD_IP: "Bu IP manzilga ruxsat yo'q",
  RATE: "So'rovlar juda ko'p, bir daqiqadan keyin qayta urining",
  NOT_FOUND: "Bunday manzil yo'q",
  NO_SCOPE: "Bu bo'limga ruxsat berilmagan",
  BAD_PARAM: "Filtr noto'g'ri",
  INTERNAL: "Ichki xato",
};
