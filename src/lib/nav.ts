import type { Role } from "@/generated/prisma";
import type { Perms, Session } from "./auth";
import { isModuleOff, pathOff } from "./platform-modules";
import { buttonMode, buttonsOf, btnKey, windowOpen, type PermButton } from "./perm-buttons";

export type NavChild = { href: string; label: string };
/**
 * `hidden` — menyuda ko'rinmaydi, lekin middleware ruxsatni shu yerdan tekshiradi (havola bo'yicha ochiladi).
 * `menuFor` — menyuda faqat shu rollarga ko'rinadi (direktor ham kirmaydi); boshqalar sahifani bo'lim tablari orqali
 * ochadi (`components/section-tabs.tsx`). Ruxsat (`roles`) o'zgarmaydi.
 * `menuHide` — shu rollarning veb menyusida ko'rinmaydi, lekin ruxsat qoladi: boshqa sahifadagi havolalar,
 * Insof ECO ilovasi va amal huquqlari (`canDo`) o'zgarmaydi. Direktor modulni ruxsat bilan bergan bo'lsa — menyuda chiqadi.
 * Kabinet menyusida faqat o'z bo'limining ishi tursin: boshqa bo'lim sahifasi rolga ilova yoki havola uchun berilgan bo'lsa — shu yerga.
 */
export type NavItem = { href: string; label: string; roles: Role[] | "all"; group: string; children?: NavChild[]; hidden?: boolean; menuFor?: Role[]; menuHide?: Role[] };

const BI_ROLES: Role[] = ["DIRECTOR", "FINANCE", "ACCOUNTING"];
/**
 * Ish boshqaruvchi kabinetidagi «Moliya» — Tahlil'ning shu sahifalari (faqat ko'rish): qarz varaqlari (qatordan akt sverka),
 * to'lov kalendari, tannarx, xom-ashyo, DDS, PNL, BSH. Ruxsat har sahifaga alohida (eng uzun mos yo'l) — Tahlil'ning qolgani yopiq.
 * Kassa / bank (`/payments`) ruxsati asosiy bandda qoldi, lekin uning menyusida chiqmaydi (menuHide).
 * Amallar (yozish, o'chirish) modul ruxsatlari bilan — unga berilmagan.
 */
const SUPERVISOR_FIN: NavChild[] = [
  { href: "/bi-tahlil/mijozlar/xaridorlar", label: "Mijoz debitorka / kreditorka" },
  { href: "/bi-tahlil/mijozlar/taminotchilar", label: "Ta'minotchi kreditorka / debitorka" },
  { href: "/bi-tahlil/moliya/kalendar", label: "To'lov kalendari" },
  { href: "/bi-tahlil/moliya/tannarx", label: "Tannarx hisobi" },
  { href: "/bi-tahlil/ombor/xomashyo", label: "Xom-ashyo balansi" },
  { href: "/bi-tahlil/moliya/dds", label: "Pul oqimi (Cash Flow)" },
  { href: "/bi-tahlil/moliya/pnl", label: "Foyda va zarar (PNL)" },
  { href: "/bi-tahlil/moliya/balans", label: "Balans (BSH)" },
];
const SUPERVISOR_FIN_ROLES: Role[] = [...BI_ROLES, "SUPERVISOR"];
/** Sklad sahifasi (`/stock`) va uning menyudagi bo'limlari — bir xil rollar */
const STOCK_ROLES: Role[] = ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "ACCOUNTING", "SALES", "LOGISTICS", "MECHANIC", "SUPERVISOR"];
/** Logistika rahbari va dispetcher — bizda bitta LOGISTICS roli (TZ 15: Logistics Director + Dispatcher). */
const LOGI: Role[] = ["LOGISTICS"];

export const NAV: NavItem[] = [
  { href: "/dashboard",   label: "Bosh sahifa",        roles: "all", group: "Asosiy" },
  // Umumiy vazifalar — har bir xodim (o'ziga / rahbar beradi), `lib/hr/tasks.ts`
  // Menyuda ko'rinmaydi — sahifa ruxsati qoladi, havola orqali ochiladi
  { href: "/vazifalar",   label: "Vazifalar",          roles: "all", group: "Asosiy", hidden: true },
  // Avans varaqasi (Ish haqi → Avans): jo'natilgan xodim (kassir) ochib «Berildi» belgilaydi — kim ko'rishi sahifaning o'zida
  // (`lib/hr/advance-sheet.ts` → canViewSheet); menyuda yo'q, bildirishnoma / Ish haqi → Avans orqali ochiladi
  { href: "/avans",       label: "Avans varaqalari",   roles: "all", group: "Asosiy", hidden: true },
  // Nazorat agenti: ikki joyda har xil yozilgan yoki shubhali hujjatlar — qisqa savol, javobi tugmada (`lib/data-issues`)
  { href: "/farqlar",     label: "Farqlar",            roles: ["LOGISTICS", "WAREHOUSE", "CASHIER", "ACCOUNTING", "SUPERVISOR", "DISPATCHER"], group: "Asosiy" },
  // Bo'lim yig'ma sahifalari — bo'limning hamma muhim ko'rsatkichi bitta joyda (`lib/overview/*`)
  { href: "/sales/umumiy", label: "Umumiy ko'rinish",  roles: ["SALES", "ACCOUNTING", "FINANCE"], group: "Sotuv" },
  { href: "/orders",      label: "Zayavkalar",         roles: ["SALES", "PRODUCTION", "SUPERVISOR", "LOGISTICS", "ACCOUNTING", "FINANCE"], group: "Sotuv" },
  { href: "/sales",       label: "Sotuv",              roles: ["SALES", "PRODUCTION", "LOGISTICS", "ACCOUNTING", "FINANCE"], group: "Sotuv", menuHide: ["PRODUCTION", "LOGISTICS"] },
  // Realizatsiya (2026-11-14 Logistikadan ko'chdi, eski Sotuv reestri o'rniga): reys (TTN) qatorlari zayavkadan o'zi tushadi,
  // tizimdan tashqari jo'natma qo'lda (`lib/realization-log.ts`); barcha qatorlar mijoz debitorkasiga (`lib/debt-sales.ts`).
  // Dispetcher yuritadi (amallar `logistika.real_*`). Sex menyusida yo'q — Zayavkalar sahifasidagi tugmadan
  { href: "/sales/realizatsiya", label: "Realizatsiya",  roles: ["SALES", "PRODUCTION", "LOGISTICS", "DISPATCHER", "ACCOUNTING", "FINANCE", "SUPERVISOR"], group: "Sotuv", menuHide: ["PRODUCTION"] },
  // Buxgalteriya kabinetida Mijozlar bandi yo'q (veb va ECO) — ruxsat qoladi: schyot, to'lov, qarzdorlar havolalaridan ochiladi
  { href: "/customers",   label: "Mijozlar",           roles: ["SALES", "ACCOUNTING", "FINANCE"], group: "Sotuv", menuHide: ["ACCOUNTING"] },
  // Sotuv CRM (docs/CRM_SPEC.md): operator kunlik qo'ng'iroqlari, aloqalar tarixi, voronka. Mijoz — o'sha `Customer` kartasi
  { href: "/crm",         label: "Sotuv CRM",          roles: ["SALES", "SUPERVISOR", "CALL_CENTER"], group: "Sotuv" },
  // Sotuv agenti — o'z mijozlari, ularning qarzi va o'z mijoziga zayavka. AGENT uchun yagona sahifa
  // (DRIVER/BRIGADIER kabi). DIRECTOR/HR/SALES — mijozni agentga biriktirish uchun shu sahifaga kiradi.
  // Otdel kadr kabinetida Sotuv guruhi yo'q — ruxsat ilova (ECO) va havolalar uchun qoladi.
  { href: "/agent",       label: "Sotuv agentlari",    roles: ["AGENT", "HR", "SALES"], group: "Sotuv", menuHide: ["HR"] },
  // Agentlar (sotuvchilar scorecard) Tahlil'dan Sotuvga ko'chdi (2026-12-07). Yo'l va ruxsat (`bi-tahlil` → @agentlar) o'zgarmadi
  { href: "/bi-tahlil/agentlar", label: "Agentlar",          roles: BI_ROLES, group: "Sotuv" },
  // Saytdagi (`/`) formadan tushgan so'rovlar — mijozga aylantirilgandan keyingina Customer yaratiladi
  { href: "/leads",       label: "Sayt arizalari",     roles: ["SALES"], group: "Sotuv" },
  // amoCRM menyudan olib tashlandi (2026-11-30): o'rnini Sotuv CRM bosdi. Sahifa va kod qoldi (`/amocrm`, `lib/amocrm`) —
  // eski kelishuvlar va CRM importi uchun; menyuda ko'rinmaydi.
  // Tijorat takliflari (KP) — rasmiy narx hujjati, zayavkasiz ham tuziladi; QR → ommaviy /taklif/<№>. Boshqa xodimga direktor «offers» moduli orqali beradi
  { href: "/takliflar",   label: "Tijorat takliflari", roles: ["SALES", "ACCOUNTING"], group: "Sotuv", menuHide: ["ACCOUNTING"] },
  // Insof ECO ilovasidagi do'kon: qaysi mahsulot ko'rinadi, surat/narx, ilovadan tushgan buyurtmalar
  { href: "/e-commerce",  label: "E-commerce",         roles: ["SALES"], group: "Sotuv" },
  // Marketing: statistika va AI tavsiyalar, kontent reja, AI studiya (g'oya → ssenariy, matn, video), media, target, sozlamalar
  // Guruh nomi «Marketing» — bandlar ichma-ich emas, to'g'ridan-to'g'ri (aks holda menyuda «Marketing → Marketing»)
  { href: "/marketing",            label: "Statistika",      roles: ["SALES"], group: "Marketing" },
  { href: "/marketing/kontent",    label: "Kontent reja",    roles: ["SALES"], group: "Marketing" },
  { href: "/marketing/studiya",    label: "AI studiya",      roles: ["SALES"], group: "Marketing" },
  { href: "/marketing/media",      label: "Media kutubxona", roles: ["SALES"], group: "Marketing" },
  { href: "/marketing/target",     label: "Target",          roles: ["SALES"], group: "Marketing" },
  { href: "/marketing/sozlamalar", label: "Sozlamalar",      roles: ["SALES"], group: "Marketing" },
  // Bo'limning hamma muhim ko'rsatkichi bitta joyda (`lib/overview/production.ts`)
  { href: "/production/umumiy", label: "Umumiy ko'rinish", roles: ["PRODUCTION", "SUPERVISOR"], group: "Ishlab chiqarish" },
  { href: "/production",  label: "Ishlab chiqarish",   roles: ["PRODUCTION", "SUPERVISOR"], group: "Ishlab chiqarish" },
  { href: "/recipes",     label: "Retseptlar",         roles: ["PRODUCTION"], group: "Ishlab chiqarish" },
  // Sotuv, Logistika va Otdel kadr kabinetida Ishlab chiqarish guruhi yo'q (ruxsat ECO ilovasi va havolalar uchun)
  { href: "/tasks",       label: "Topshiriqlar",       roles: ["SUPERVISOR", "PRODUCTION", "SALES", "LOGISTICS"], group: "Ishlab chiqarish", menuHide: ["SALES", "LOGISTICS"] },
  { href: "/brigades",    label: "Brigadalar",         roles: ["SUPERVISOR", "PRODUCTION", "HR", "SALES"], group: "Ishlab chiqarish", menuHide: ["HR", "SALES"] },
  // Remont vazifalari: Telegram guruh, hisobot va bosh mexanik tasdig'i (`lib/remont`)
  { href: "/remont",      label: "Remont nazorati",    roles: ["MECHANIC", "SUPERVISOR", "PRODUCTION"], group: "Ishlab chiqarish" },
  // ── Logistika kabineti (Biton Logistika TZ, 2-bo'lim). Bosh sahifa — /dashboard (LOGISTICS uchun logistika paneli) ──
  // Menyudan olindi (2026-12-14): ish TTN orqali. Sahifa havola bilan ochiladi (panel kartasi, qalamcha)
  { href: "/logistika/buyurtmalar", label: "Buyurtmalar",        roles: LOGI, group: "Logistika", hidden: true },
  // Dispetcher — faqat ko'radi va muammoni hal qiladi (reys ochish/yopish logistikada)
  // TTN (transport yuk xati) — reys o'rniga: yozilgach realizatsiyaga o'tadi (`lib/waybill.ts`, 2026-12-01)
  { href: "/logistika/ttn",         label: "TTN (yuk xati)",     roles: [...LOGI, "DISPATCHER", "SALES"], group: "Logistika", menuHide: ["SALES"] },
  // Arxiv (2026-12-23): Reyslar, Dispetcher kalendari, Mexanik so'rovlari, GPS / Monitoring menyudan olindi (`hidden`). Sahifa, ruxsat,
  // ma'lumot va ECO ilovasi o'zgarmagan: havola, bildirishnoma yoki Logistika sozlamalari → «Arxivlangan bo'limlar» dan ochiladi
  { href: "/trips",                 label: "Reyslar",            roles: ["LOGISTICS", "PRODUCTION", "SUPERVISOR", "MECHANIC", "DISPATCHER"], group: "Logistika", hidden: true },
  { href: "/logistika/kalendar",    label: "Dispetcher kalendari", roles: LOGI, group: "Logistika", hidden: true },
  // Dispetcher kabineti — transport (kartochka, holat, texnik xizmat, ECO ilovasi)
  { href: "/logistika/transport",   label: "Transport",          roles: [...LOGI, "MECHANIC", "DISPATCHER"], group: "Logistika" },
  // Texnika holati varag'i (Excel «avtomobillar texnik holati»): soz / nosoz, sabab, chop etish (`lib/tech-sheet.ts`)
  { href: "/logistika/tex-sozlik",  label: "Tex sozlik",         roles: [...LOGI, "MECHANIC", "DISPATCHER"], group: "Logistika" },
  // Mexanik so'rovlari ("Kirim"): mexanik pul so'raydi → ish boshqaruvchi tasdiqlaydi → kassa beradi (`lib/mechanic-requests.ts`)
  { href: "/mexanik-sorovlar",      label: "Mexanik so'rovlari", roles: ["MECHANIC", "SUPERVISOR", "CASHIER"], group: "Logistika", hidden: true },
  // Arxiv (2026-12-24): menyudan olindi. Guvohnoma va login — haydovchi kartasida (Transport ro'yxatidagi ismdan ham ochiladi)
  { href: "/logistika/haydovchilar", label: "Haydovchilar",      roles: [...LOGI, "DISPATCHER"], group: "Logistika", hidden: true },
  // Haydovchilar tabeli: yetkazilgan reyslar o'zi tushadi, dispetcher narx qo'yadi → Ish haqi (`lib/driver-trip-pay.ts`)
  // Ish boshqaruvchi reys haqini tasdiqlaydi, buxgalter oylikka tushadiganini ko'radi
  { href: "/logistika/tabel",       label: "Haydovchilar tabeli", roles: [...LOGI, "DISPATCHER", "SUPERVISOR", "ACCOUNTING"], group: "Logistika" },
  // Sotuvda mijoz obyekti mijoz kartasidan ochiladi; GPS — logistika ishi (sex Reyslar'dagi jonli xaritani ko'radi)
  { href: "/logistika/obyektlar",   label: "Obyektlar",          roles: [...LOGI, "SALES"], group: "Logistika", menuHide: ["SALES"] },
  { href: "/logistika/monitoring",  label: "GPS / Monitoring",   roles: [...LOGI, "PRODUCTION", "SUPERVISOR"], group: "Logistika", hidden: true },
  // FMS GPS-trekerlarini ulash: xodimlarga ochiq havola (`/fms/<kalit>`), qurilma ↔ transport
  { href: "/logistika/gps-fms",     label: "GPS integratsiya",   roles: LOGI, group: "Logistika" },
  // Bir vazifadagi sahifalar menyuda bitta band, qolganlari shu bandning tablarida (SECTION_TABS):
  // TTN ⇢ Nakladnoylar, Yetkazib berish; Transport ⇢ Yoqilg'i, Xarajatlar; Hisobotlar ⇢ Analitika; Haydovchilar ⇢ ECO ilovasi.
  // Buxgalteriya kabinetida Logistika guruhi yo'q (veb va ECO): ruxsat qoladi — sahifalar havola va bo'lim tablari orqali ochiladi.
  { href: "/logistika/nakladnoylar", label: "Nakladnoylar",      roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuFor: [] },
  { href: "/logistika/yetkazish",   label: "Yetkazib berish",    roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuFor: [] },
  // Logistika buxgalteri (TZ 15) — bizda Buxgalteriya roli: yoqilg'i, xarajat, hisobot
  { href: "/logistika/yoqilgi",     label: "Yoqilg'i",           roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuFor: [] },
  { href: "/logistika/xarajatlar",  label: "Transport xarajatlari", roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuFor: [] },
  { href: "/logistika/hisobotlar",  label: "Hisobotlar",         roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuHide: ["ACCOUNTING"] },
  { href: "/logistika/analitika",   label: "Analitika",          roles: [...LOGI, "ACCOUNTING"], group: "Logistika", menuFor: [] },
  { href: "/logistika/sozlamalar",  label: "Logistika sozlamalari", roles: LOGI, group: "Logistika" },
  // Logistika moliyasi alohida hisob: foyda (dastavka − tannarx), kirim-chiqim (zavod va logistika hisobidan), to'lovlar.
  // Summalar faqat direktor, ish boshqaruvchi va mexanikka (`lib/logistics-finance.ts`); logistika va dispetcher ko'rmaydi
  { href: "/logistika/moliya",      label: "Logistika moliya",   roles: ["SUPERVISOR", "MECHANIC", "LOGISTICS"], group: "Logistika" },
  // Sklad: xomashyo qoldig'i + "Ishlab chiqarish imkoni" ichida hovlidagi dona mahsulot va tayyor beton (eski Astatka shu yerga ko'chdi).
  // Ish boshqaruvchi — ko'rish uchun: «Sklad holati — xomashyo» va hovli bosh sahifadan shu yerga ko'chgan; amallar o'z ruxsatlari bilan yopiq
  { href: "/stock/umumiy", label: "Sklad — umumiy", roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "ACCOUNTING", "SUPERVISOR", "MECHANIC"], group: "Sklad" },
  // «Umumiy eski sklad» — kategoriyasiz `/stock`: hamma kategoriya bitta jadvalda (eski «Hammasi» ko'rinishi), ruxsat ham shu yerdan.
  // Uning ostida bo'limlari tekis turadi: kategoriya bo'yicha qoldiqlar va hovli (`?kat=` bandi uzunroq — o'sha sahifada u faol).
  // Mexanik skladda faqat Avto zapchast va Xomashyoni ko'radi (`categoriesFor`), hovli unga yopiq
  { href: "/stock",       label: "Umumiy eski sklad",  roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS"] },
  { href: "/stock?kat=xomashyo", label: "Xomashyo",       roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS"] },
  { href: "/stock?kat=avto",     label: "Avto zapchast",  roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS"] },
  { href: "/stock?kat=zavod",    label: "Zavod zapchast", roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS", "MECHANIC"] },
  { href: "/stock?kat=ofis",     label: "Ofis",           roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS", "MECHANIC"] },
  { href: "/stock?bolim=hovli",  label: "Tayyor mahsulotlar", roles: STOCK_ROLES, group: "Sklad", menuHide: ["LOGISTICS", "MECHANIC"] },
  // Dispetcher ombori: skladdagi avto zapchast va yoqilg'ini ko'radi (qo'sha olmaydi), keraklisini o'ziga oladi va mashinaga beradi —
  // zapravka / transport xarajati bo'lib tushadi (`lib/dispatcher-stock.ts`). Sklad, ish boshqaruvchi va mexanik ko'radi (menyusida yo'q)
  { href: "/stock/dispetcher", label: "Dispetcher ombori", roles: ["DISPATCHER", "WAREHOUSE", "SUPERVISOR", "MECHANIC"], group: "Sklad", menuFor: ["DISPATCHER", "DIRECTOR"] },
  // Oluvchi kartasi (brigada / xodim / erkin oluvchi): skladdan nima olgan, qo'lida nima bor, samaradorlik. Menyuda yo'q —
  // Chiqim jurnalidagi «Kimga» nomidan ochiladi. Ish boshqaruvchi ham ko'radi
  { href: "/oluvchi",     label: "Oluvchi kartasi",    roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "SUPERVISOR", "ACCOUNTING"], group: "Sklad", hidden: true },
  // Snabjeniye oynasi — Sklad bandining ostida: sklad so'roviga narx qo'yiladi, kelgan mol qabul qilinadi.
  // Sklad kabinetida ham menyuda: sklad xodimi ba'zi mollarni o'zi olib keladi (narx qo'yadi, sotib oladi, qabul qiladi)
  { href: "/snabjeniye",  label: "Snabjeniye",         roles: ["WAREHOUSE", "PROCUREMENT"], group: "Sklad", menuFor: ["PROCUREMENT", "WAREHOUSE", "DIRECTOR"] },
  // Jo'natmalar: snabjenets olib kelgan molni nakladnoy qilib skladga jo'natadi, sklad tekshirib qabul qiladi (`lib/shipments.ts`).
  // Menyuda (Snabjeniye ostida) — faqat snabjenetsda; sklad xodimi Sklad oynasidagi «Jo'natmalar» tugmasidan kirib qabul qiladi
  { href: "/jonatma",     label: "Jo'natmalar",        roles: ["WAREHOUSE", "PROCUREMENT", "MECHANIC"], group: "Sklad", menuFor: ["PROCUREMENT", "WAREHOUSE", "MECHANIC", "DIRECTOR"] },
  // Ta'minot zayavkalari — ma'sul (zayavka) xodim tasdiqlaydi; zanjirdagi boshqa bo'limlar holatini ko'radi.
  // Sklad menyusida yo'q — u so'rovni Sklad → «Kerakli mahsulotlar» dan jo'natadi, hujjatga bildirishnoma/havoladan kiradi
  // Mexanik ham texnika ehtiyojini snabjenetsga shu zanjir orqali so'raydi (menyusida — o'z zayavkalari holatini kuzatish uchun)
  { href: "/taminot",     label: "Ta'minot zayavkalari", roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "MECHANIC"], group: "Sklad", menuFor: ["PROCUREMENT", "PRODUCTION", "MECHANIC", "DIRECTOR"] },
  // Hujjatning o'zi zanjirdagi hamma bo'limga ochiq (Zayavkalar va Kirim-Chiqimdagi "To'liq hujjat" havolasi)
  { href: "/taminot/",    label: "Ta'minot hujjati",     roles: ["SALES", "WAREHOUSE", "PROCUREMENT", "PRODUCTION", "FINANCE", "ACCOUNTING", "CASHIER", "MECHANIC"], group: "Sklad", hidden: true },
  // Kirim hujjatlari — Sklad sahifasidagi «Kirim» tugmasi orqali (/stock/prixod → hujjat); menyuda hech kimga band yo'q
  { href: "/receipts",    label: "Kirim",              roles: ["WAREHOUSE", "PROCUREMENT", "SALES"], group: "Sklad", hidden: true }, // SALES — faqat ko'radi (kim, nima, qancha kiritgan)
  { href: "/suppliers",   label: "Yetkazuvchilar",     roles: ["WAREHOUSE", "PROCUREMENT", "ACCOUNTING"], group: "Sklad" },
  // Schyotlar menyudan olib tashlandi — sahifa va eski schyotlar joyida (to'lovlar shularga bog'langan)
  { href: "/invoices",    label: "Schyotlar",          roles: ["ACCOUNTING", "FINANCE", "SALES"], group: "Sotuv", hidden: true },
  // Zayavka bosh to'lovi so'rovlari (PS-…): naqd — kassir, perechisleniye — buxgalter qabul qiladi; Finance faqat ko'radi
  { href: "/moliya/umumiy", label: "Moliya — umumiy",  roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Menyuda yo'q (2026-12-28): kutayotgan so'rovlar bo'lsa Kassa / bank tepasida havola, Bosh sahifa va «Moliya — umumiy» dan ham ochiladi
  { href: "/pul-qabul",   label: "Pul qabul qilish",   roles: ["CASHIER", "ACCOUNTING", "FINANCE"], group: "Moliya", menuFor: [] },
  // Ish boshqaruvchiga ruxsat bor (to'g'ridan-to'g'ri havola), lekin uning menyusida chiqmaydi
  { href: "/payments",    label: "Kassa / bank",       roles: ["CASHIER", "ACCOUNTING", "FINANCE", "SUPERVISOR"], group: "Moliya", menuHide: ["SUPERVISOR"] },
  // Menyuda yo'q (2026-12-28): kirim, chiqim va perekit Kassa / bank sahifasidagi oynalarda yoziladi (`payments/cash-actions.tsx`)
  { href: "/cashflow",    label: "Kirim-Chiqim",       roles: ["CASHIER", "ACCOUNTING", "FINANCE"], group: "Moliya", menuFor: [] },
  // Kirim QQS reyestri (oy va yetkazuvchi kesimida QQS'siz summa, QQS, jami) — buxgalteriya hisobotlari uchun
  // Arenda (do'konlar ijarasi): oylik hisob jadvali + arenda kassasi kirim-chiqimi. Sekretar uchun yagona sahifa (OWN_PAGE_ONLY)
  { href: "/arenda",      label: "Arenda",             roles: ["SECRETARY"], group: "Moliya" },
  { href: "/kirim-qqs",   label: "Kirim QQS",          roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Kreditlar va qarzlar (`/moliya` → `/moliya/kreditlar`). Bo'limning boshqa sahifalari (kalendar, to'lov rejasi, asosiy vositalar,
  // kategoriyalar) menyuda yo'q — bosh sahifa va Nazorat havolalaridan ochiladi; ruxsat shu `/moliya` prefiksidan.
  // Ko'rish — direktor, moliya, buxgalteriya; kiritish — buxgalteriya (FIN_REPORT_WRITERS)
  { href: "/moliya",      label: "Kreditlar va qarzlar", roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Oy yopish: bo'lim × oy jadvali. Yopish — `moliya.period_close` (buxgalteriya), ochish — `moliya.period_reopen` (direktor beradi).
  // Ruxsat berilgan boshqa xodimga ham ochiladi (perms tugma rejimi `@oyyopish`)
  { href: "/moliya/oy-yopish", label: "Oy yopish",     roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Bank (perechisleniye) operatsiyalarining 1C navbati va moslash — `lib/onec`; yozish `moliya.onec` (buxgalteriya)
  { href: "/moliya/1c",   label: "1C",                 roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Tizimga o'tish sanasidagi qoldiqlar (mijoz/yetkazuvchi qarzi, kassa, tayyor mahsulot) — kiritish direktor va buxgalteriya;
  // Finance ko'radi va yetkazuvchining boshlang'ich qarzini to'laydi ("Yetkazuvchiga to'lash" huquqi — shu sahifada).
  // /settings ostida bo'lsa ham alohida band: eng uzun prefiks qoidasi bo'yicha shu rollarga ochiq, qolgan sozlamalar yopiq.
  { href: "/settings/boshlangich-qoldiq", label: "Boshlang'ich qoldiqlar", roles: ["ACCOUNTING", "FINANCE"], group: "Moliya" },
  // Otdel kadr bo'limi: sahifaning tablari bevosita menyuda turadi — ichida yana "Otdel kadr" bandi bo'lmaydi.
  // Birinchisi sahifaning o'zi (`?tab` siz ochilganda xodimlar ro'yxati chiqadi) — middleware ruxsatni shu yo'ldan tekshiradi.
  { href: "/otdel-kadr",                label: "Xodimlar ro'yxati", roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr/umumiy",         label: "Umumiy ko'rinish",  roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=bolimlar",   label: "Bo'limlar",         roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=davomat",    label: "Davomat",           roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=ish-vaqti",  label: "Ish vaqti",         roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=taqvim",     label: "Kadr taqvimi",      roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=jarima-bonus", label: "Jarima va bonuslar", roles: ["HR"], group: "Otdel kadr" },
  { href: "/otdel-kadr?tab=komandalar", label: "Komanda va brigadalar", roles: ["HR"], group: "Otdel kadr" },
  // Ish haqi: kadr hisoblaydi, direktor tasdiqlaydi, kassir to'laydi (`lib/hr/payroll.ts`)
  { href: "/ish-haqi",                  label: "Ish haqi",          roles: ["HR", "ACCOUNTING", "FINANCE", "CASHIER", "SECRETARY"], group: "Moliya" },
  // Davomat sozlamalari (kechikish jarimasi) — /settings ostida, lekin otdel kadrga ham ochiq (eng uzun prefiks qoidasi)
  { href: "/settings/davomat",          label: "Davomat sozlamalari", roles: ["HR"], group: "Otdel kadr" },
  { href: "/settings/ish-tartibi",      label: "Ish tartibi va bayramlar", roles: ["HR"], group: "Otdel kadr" },
  // Logistika haydovchiga kirishni Haydovchilar kartasida beradi (`logistika` → `driver_login`), Xodimlar unga kerak emas
  { href: "/employees",   label: "Xodimlar",           roles: ["HR"], group: "Boshqaruv" },
  // Ishchi lavozimlar: login shabloni (rol + ruxsatlar) va lavozim bosh sahifasi — faqat direktor menyusida
  { href: "/otdel-kadr?tab=lavozimlar", label: "Lavozimlar va bosh sahifa", roles: ["HR"], group: "Boshqaruv", menuFor: ["DIRECTOR"] },
  // Haydovchi ERP'ga kirsa faqat shu sahifani ko'radi — o'zining reyslari (qolgan bo'limlar yopiq)
  { href: "/mening-reyslarim", label: "Mening reyslarim", roles: ["DRIVER"], group: "Logistika", menuFor: ["DRIVER"] },
  // Brigadir ham xuddi shunday: vebda faqat o'z brigadasiga tayinlangan topshiriqlar
  { href: "/mening-topshiriqlarim", label: "Mening topshiriqlarim", roles: ["BRIGADIER"], group: "Ishlab chiqarish", menuFor: ["BRIGADIER"] },
  // Logistika uchun — Haydovchilar tabida. Otdel kadr kabinetida Logistika guruhi yo'q: ruxsat ECO ilovasi uchun qoladi
  { href: "/drivers",     label: "Haydovchi ilovasi (ECO)", roles: ["LOGISTICS", "HR", "DISPATCHER"], group: "Logistika", menuFor: [] },
  // ── Tahlil (Team24 BI tuzilmasi) ──
  // Umumiy BI ko'rinishi Bosh sahifaga ko'chdi (/bi-tahlil → /dashboard), menyuda band yo'q. Ruxsat ichki sahifalar uchun qoladi
  { href: "/bi-tahlil",                  label: "BI tahlil",        roles: BI_ROLES, group: "Tahlil", hidden: true },
  // Kunlik realizatsiya hisoboti Moliyadan shu yerga ko'chdi (2026-11-24; eski /bi-tahlil/moliya/realizatsiya — yo'naltirish)
  { href: "/bi-tahlil/sotuvlar",         label: "Sotuvlar",         roles: BI_ROLES, group: "Tahlil", children: [{ href: "/bi-tahlil/sotuvlar/realizatsiya", label: "Kunlik realizatsiya hisoboti" }, { href: "/bi-tahlil/sotuvlar/qoldiq", label: "Zayavka qoldiqlari" }] },
  // Moliya: tahlil + «Insof 2026» jadvalidagi rasmiy hisobotlar (`bi-tahlil/moliya/report-page.tsx`)
  // Debitorka / kreditorka varaqlari ham shu bandda (2026-12-07, «Kontragentlar» bandi olindi). Yo'l va ruxsat (@debitorka, @kreditorka) o'zgarmadi
  { href: "/bi-tahlil/moliya",           label: "Moliya",           roles: BI_ROLES, group: "Tahlil", children: [{ href: "/bi-tahlil/moliya/pnl", label: "Foyda va zarar (PNL)" }, { href: "/bi-tahlil/moliya/dds", label: "Pul oqimi (DDS)" }, { href: "/bi-tahlil/moliya/balans", label: "Balans (BSH)" }, { href: "/bi-tahlil/mijozlar/xaridorlar", label: "Mijoz debitorka / kreditorka" }, { href: "/bi-tahlil/mijozlar/taminotchilar", label: "Ta'minotchi kreditorka / debitorka" }, { href: "/bi-tahlil/moliya/kalendar", label: "To'lov kalendari" }, { href: "/bi-tahlil/moliya/tolov-rejasi", label: "To'lov rejasi" }, { href: "/bi-tahlil/moliya/mahsulot-foydasi", label: "Mahsulot foydasi" }, { href: "/bi-tahlil/moliya/tannarx", label: "Tannarx hisobi" }] },
  { href: "/bi-tahlil/ombor",            label: "Ombor",            roles: BI_ROLES, group: "Tahlil", children: [{ href: "/bi-tahlil/ombor/xomashyo", label: "Xom-ashyo balansi" }, { href: "/bi-tahlil/ombor/tayyor-mahsulot", label: "Tayyor mahsulot" }] },
  // Logistika (zayavka, jo'natish, transport ehtiyoji) va Mexanik (texnika: ta'mir, ehtiyot qism, texnik xizmat) — direktor menyusida
  // Mexanik Logistika ichida turadi; o'z bandi ruxsat uchun qoladi (oyna alohida berilgan xodim menyusida — alohida band)
  // Logistika va mexanik summalari (xarajat, daromad, foyda) — faqat direktor; ish boshqaruvchi va mexanik «Logistika moliya» da ko'radi
  { href: "/bi-tahlil/logistika",        label: "Logistika",        roles: ["DIRECTOR"], group: "Tahlil", children: [{ href: "/bi-tahlil/logistika/avtotransport", label: "Avtotransport tahlili" }, { href: "/bi-tahlil/mexanik", label: "Mexanik" }] },
  { href: "/bi-tahlil/mexanik",          label: "Mexanik",          roles: ["DIRECTOR"], group: "Tahlil", menuHide: ["DIRECTOR"] },
  // Mahsulotlar, Reja nazorati, ML tahlil — menyudan olindi (2026-11-24); sahifalar havola orqali ochiladi
  { href: "/bi-tahlil/mahsulotlar",      label: "Mahsulotlar",      roles: BI_ROLES, group: "Tahlil", hidden: true },
  { href: "/bi-tahlil/ishlab-chiqarish", label: "Ishlab chiqarish", roles: BI_ROLES, group: "Tahlil", children: [{ href: "/bi-tahlil/ishlab-chiqarish/plan-fakt", label: "Xomashyo plan-fakt" }] },
  { href: "/bi-tahlil/marketing",        label: "Marketing",        roles: BI_ROLES, group: "Tahlil", children: [{ href: "/bi-tahlil/marketing/reja", label: "Marketing reja nazorati" }, { href: "/bi-tahlil/marketing/malumotlar", label: "Marketing ma'lumotlari" }] },
  { href: "/bi-tahlil/reja",             label: "Reja nazorati",    roles: BI_ROLES, group: "Tahlil", hidden: true },
  // Ma'lumot sog'ligi — tungi avto-tekshiruv natijasi (Sarvar rejasi, 2026-11-24): faqat direktor
  // Xodimlar bahosi (AI agent, `lib/bi/staff.ts`) — har soatda avtomatik, faqat direktor
  { href: "/bi-tahlil/xodimlar",         label: "Xodimlar",         roles: ["DIRECTOR"], group: "Tahlil" },
  { href: "/bi-tahlil/sogliq",           label: "Ma'lumot sog'ligi", roles: ["DIRECTOR"], group: "Tahlil" },
  { href: "/bi-tahlil/ml",               label: "ML tahlil",        roles: BI_ROLES, group: "Tahlil", hidden: true, children: [{ href: "/bi-tahlil/ml/anomaliyalar", label: "Anomaliyalar" }, { href: "/bi-tahlil/ml/churn", label: "Churn tahlili" }, { href: "/bi-tahlil/ml/klasterlar", label: "Klasterlar" }] },
  // Direktor menyusida yo'q (tepadagi «Insof AI» tugmasi va havolalar qoladi); moliya va buxgalteriyada — menyuda
  { href: "/bi-tahlil/ai",               label: "Insof AI",         roles: BI_ROLES, group: "Tahlil", menuHide: ["DIRECTOR"], children: [{ href: "/bi-tahlil/ai/chat", label: "AI Chat" }] },
  // Ish boshqaruvchi: «Moliya» guruhida to'g'ridan-to'g'ri shu sahifalar (menyusi faqat unga, ichida yana «Moliya» bandi yo'q) — `SUPERVISOR_FIN`.
  // Har band o'z sahifasiga ruxsat ham beradi (eng uzun yo'l). Direktor menyusida yo'q — Ruxsatlar daraxti tartibiga ta'sir qilmaydi
  ...SUPERVISOR_FIN.map((c): NavItem => ({ href: c.href, label: c.label, roles: SUPERVISOR_FIN_ROLES, group: "Moliya", menuFor: ["SUPERVISOR"] })),
  // Insof ECO ilovasida ro'yxatdan o'tgan hamma (tadbirkor, quruvchi, haydovchi) — faqat direktor
  // Zavod kameralari: sukut — faqat direktor, boshqalarga Ruxsatlar → «Kameralar» (`kamera`) orqali beriladi
  { href: "/kameralar",   label: "Kameralar",          roles: ["DIRECTOR"], group: "Boshqaruv" },
  { href: "/ilova-foydalanuvchilari", label: "Ilova foydalanuvchilari", roles: ["DIRECTOR"], group: "Boshqaruv" },
  { href: "/settings",    label: "Sozlamalar",         roles: ["DIRECTOR"], group: "Boshqaruv" },
  // Telegram bot (ulash kodi, ulangan chatlar, savollar jurnali) — Sozlamalarda tab; direktor menyusida alohida band yo'q.
  // Ruxsat «Tahlil → Insof AI» tugmasidan (perm-buttons `ai`), shuning uchun modul — bi-tahlil
  { href: "/settings/telegram-bot", label: "Telegram bot", roles: BI_ROLES, group: "Boshqaruv", menuHide: ["DIRECTOR"] },
];

/**
 * Vebda faqat bitta sahifasi bor rollar — asosiy ish joyi Insof ECO ilovasi.
 * Middleware shu jadval bo'yicha yo'naltiradi, menyu esa umumiy bandlarni olib tashlaydi.
 */
/**
 * Har qanday rolga (shu jumladan "faqat o'z sahifasi" rollariga) ochiq yo'llar:
 * qo'llanma va "Mening hisobim" (login/parolni o'zi o'zgartirish).
 */
/** Middleware so'rov yo'lini sahifaga shu sarlavha bilan uzatadi (`requirePage` oyna ruxsati uchun). */
export const PATH_HEADER = "x-insof-path";

export const ALWAYS_OPEN = ["/qollanma", "/hisobim"] as const;
export const alwaysOpen = (pathname: string) => ALWAYS_OPEN.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));

export const OWN_PAGE_ONLY: Partial<Record<Role, string>> = {
  DRIVER: "/mening-reyslarim",
  BRIGADIER: "/mening-topshiriqlarim",
  // Sotuv agenti ham ko'chada ishlaydi: vebda faqat o'z kabineti (o'z mijozlari + zayavka ochish)
  AGENT: "/agent",
  // Sekretar vebda faqat arenda bilan ishlaydi: kirgach to'g'ridan-to'g'ri shu sahifa ochiladi
  SECRETARY: "/arenda",
  // Call-markaz operatori vebda faqat Sotuv CRM bilan ishlaydi: kirgach qo'ng'iroqlar navbati ochiladi
  CALL_CENTER: "/crm/callcenter",
};

/** «Faqat o'z sahifasi» rollariga qo'shimcha ochiq yo'llar (Sekretar — «Ish haqi» → Xodim qarzlari) */
export const OWN_PAGE_EXTRA: Partial<Record<Role, string[]>> = {
  SECRETARY: ["/ish-haqi", "/avans"],
  CALL_CENTER: ["/crm"],
};
export const ownPageAllows = (role: Role, pathname: string) => {
  const own = OWN_PAGE_ONLY[role];
  if (!own) return true;
  return [own, ...(OWN_PAGE_EXTRA[role] ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`));
};

export const ROLE_LABELS: Record<Role, string> = {
  DIRECTOR: "Direktor",
  AGENT: "Sotuv agenti",
  SALES: "Sotuv",
  PRODUCTION: "Ishlab chiqarish",
  SUPERVISOR: "Ish boshqaruvchi",
  LOGISTICS: "Logistika",
  WAREHOUSE: "Sklad",
  PROCUREMENT: "Snabjeniye",
  ACCOUNTING: "Buxgalteriya",
  FINANCE: "Finance (eski bo'lim)",
  HR: "Otdel kadr",
  CASHIER: "Kassa / bank",
  MECHANIC: "Mexanik",
  DISPATCHER: "Dispetcher",
  SECRETARY: "Sekretar",
  CALL_CENTER: "Call-markaz operatori",
  DRIVER: "Haydovchi",
  BRIGADIER: "Brigadir",
  SUPERADMIN: "IT superadmin",
};

/**
 * Yo'l darajasidagi ruxsat: yo'l NAV'dagi qaysi bo'limga tegishli bo'lsa, shu rollar kiradi.
 * Middleware (sahifa) ham, fayl beruvchi marshrutlar ham shu qoidadan foydalanadi —
 * ikki joyda ikki xil ro'yxat bo'lib qolmasin.
 *
 * `perms` — direktor bergan modul ruxsati (ixtiyoriy): yo'l modulga tegishli bo'lsa va perms'da shu
 * modul uchun qiymat bo'lsa, u KO'RISH huquqini rol o'rniga aniqlaydi ("none" — yopiq, aks holda ochiq).
 */
export function pathAllowed(pathname: string, role: Role, perms?: Perms) {
  const mod = moduleForPath(pathname);
  // Platforma tarifida o'chirilgan modul (va unga bog'liq BI sahifalari) — hamma uchun yopiq, direktor ham
  if (pathOff(pathname, mod)) return false;
  if (role === "DIRECTOR") return true;
  // Modul ruxsati rol ustiga ishlaydi: direktor berib qo'ygan bo'lsa shu hal qiladi (grant yoki restrict).
  // Tugma rejimida (`@kirim`...) faqat berilgan oynalar ochiq (`lib/perm-buttons.ts`)
  const lvl = mod && perms?.[mod];
  if (lvl) return lvl !== "none" && windowOpen(mod, pathname, lvl);
  return roleOpens(pathname, role);
}

/** Yo'l faqat rol bo'yicha (perms'siz) ochiqmi — NAV'dagi eng uzun mos band. */
function roleOpens(pathname: string, role: Role) {
  const item = NAV.filter((i) => pathname.startsWith(i.href)).sort((a, b) => b.href.length - a.href.length)[0];
  // Default-deny: NAV'da ro'yxatga olinmagan yo'l faqat direktorga ochiq (fail-open emas).
  // Istisno — ALWAYS_OPEN (qo'llanma, o'z hisobi). Yangi sahifa qo'shilganda uni NAV'ga kiritish shart.
  if (!item) return alwaysOpen(pathname);
  return item.roles === "all" || item.roles.includes(role);
}

export function navFor(role: Role, perms?: Perms) {
  // Bo'lim ichidagi bandlar boshqa modulga tegishli bo'lishi mumkin (Tahlil → Kassa jurnali) — o'chirilganlari olib tashlanadi
  // Tugma rejimida berilmagan oyna ichki bandlardan ham olib tashlanadi (Tahlil → Moliya → PNL...)
  const off = (href: string) => {
    const m = moduleForPath(href);
    const l = m && perms?.[m];
    return pathOff(href, m) || (!!l && (l === "none" || !windowOpen(m, href, l)));
  };
  const lifted = new Set<NavItem>();
  const all = NAV.flatMap((i): NavItem[] => {
    if (i.hidden) return [];
    if (pathOff(i.href, moduleForPath(i.href))) return [];
    if (i.menuFor && !i.menuFor.includes(role)) return [];
    if (i.roles === "all") return [i];
    // Modul ruxsati rol o'rniga: granted modul rol ko'rmasa ham menyuda chiqadi, "none" esa yashiriladi
    const mod = moduleForPath(i.href);
    const lvl = mod && perms?.[mod];
    if (lvl) {
      if (lvl === "none") return [];
      if (windowOpen(mod, i.href, lvl)) return [i];
      // Bandning o'z oynasi berilmagan, ichki bandi esa alohida oyna bo'lib berilgan — o'sha ichki band o'zi menyuda
      // (Tahlil → «Mijozlar» yopiq, «Mijoz debitorka / kreditorka» berilgan)
      const kids = (i.children ?? []).filter((c) => !off(c.href)).map((c): NavItem => ({ href: c.href, label: c.label, roles: i.roles, group: i.group }));
      kids.forEach((k) => lifted.add(k));
      return kids;
    }
    if (i.menuHide?.includes(role)) return [];
    return role === "DIRECTOR" || i.roles.includes(role) ? [i] : [];
  });
  // Ko'tarilgan ichki band o'z bandi bilan ham menyuda bo'lsa (Tahlil → Mexanik) — ikki marta chiqmasin
  const own = new Set(all.filter((i) => !lifted.has(i)).map((i) => i.href));
  const items = all.filter((i) => !lifted.has(i) || !own.has(i.href));
  const open = items.map((i) => (i.children?.some((c) => off(c.href)) ? { ...i, children: i.children.filter((c) => !off(c.href)) } : i));
  // Haydovchi, brigadir va sotuv agenti vebda faqat o'z sahifasini ko'radi — umumiy bandlar (Bosh sahifa) menyuda turmaydi
  return OWN_PAGE_ONLY[role] ? open.filter((i) => i.roles !== "all") : open;
}

/* ───────────────────────── Modul bo'yicha ruxsat (User.perms) ─────────────────────────
 *
 * Modul = asosiy bo'lim. Direktor har foydalanuvchiga modul bo'yicha "yo'q / ko'rish / yozish"
 * belgilaydi; bu rol ruxsatining USTIGA ishlaydi. Perms'da modul berilmagan bo'lsa — avvalgidek rol bo'yicha.
 *
 * Modul ichidagi aniq amallar (zayavka ochish, qabul qilish...) — `lib/permissions.ts` (MODULE_ACTIONS, canDo).
 * Masalan "orders" ga ["create"] berilgan Ishlab chiqarish xodimi zayavkani ko'radi va ochadi, lekin qabul qila olmaydi.
 */
export const MODULES: { key: string; label: string; prefixes: string[] }[] = [
  { key: "orders",    label: "Zayavkalar",            prefixes: ["/orders"] },
  { key: "sales",     label: "Sotuv va arizalar",     prefixes: ["/sales", "/leads", "/e-commerce", "/amocrm"] },
  { key: "offers",    label: "Tijorat takliflari",    prefixes: ["/takliflar"] },
  { key: "marketing", label: "Marketing",             prefixes: ["/marketing"] },
  { key: "customers", label: "Mijozlar",              prefixes: ["/customers"] },
  { key: "crm",       label: "Sotuv CRM",             prefixes: ["/crm"] },
  { key: "agent",     label: "Sotuv agentlari",       prefixes: ["/agent"] },
  { key: "production",label: "Ishlab chiqarish",      prefixes: ["/production", "/recipes"] },
  { key: "tasks",     label: "Topshiriq / brigada",   prefixes: ["/tasks", "/brigades"] },
  { key: "trips",     label: "Reyslar / haydovchi",   prefixes: ["/trips", "/drivers"] },
  { key: "logistika", label: "Logistika",             prefixes: ["/logistika"] },
  { key: "stock",     label: "Sklad",                 prefixes: ["/stock", "/snabjeniye", "/receipts", "/suppliers", "/oluvchi", "/jonatma"] },
  { key: "taminot",   label: "Ta'minot zayavkalari",  prefixes: ["/taminot"] },
  { key: "mexanik",   label: "Mexanik so'rovlari",    prefixes: ["/mexanik-sorovlar"] },
  { key: "payments",  label: "Kassa / schyot",        prefixes: ["/payments", "/invoices", "/pul-qabul"] },
  { key: "cashflow",  label: "Kirim-chiqim",          prefixes: ["/cashflow"] },
  { key: "arenda",    label: "Arenda",                prefixes: ["/arenda"] },
  { key: "kirim-qqs", label: "Kirim QQS reyestri",    prefixes: ["/kirim-qqs"] },
  { key: "moliya",    label: "Kreditlar va qarzlar",  prefixes: ["/moliya"] },
  { key: "employees", label: "Xodimlar / kadr",       prefixes: ["/employees", "/otdel-kadr", "/settings/davomat", "/settings/ish-tartibi"] },
  { key: "payroll",   label: "Ish haqi",              prefixes: ["/ish-haqi"] },
  { key: "kamera",    label: "Kameralar",             prefixes: ["/kameralar"] },
  { key: "remont",    label: "Remont nazorati",       prefixes: ["/remont"] },
  { key: "vazifalar", label: "Vazifalar",             prefixes: ["/vazifalar"] },
  { key: "farqlar",   label: "Farqlar",               prefixes: ["/farqlar"] },
  { key: "bi-tahlil", label: "BI tahlil",             prefixes: ["/bi-tahlil", "/settings/telegram-bot"] },
  // Sozlamalar ostidagi yagona modul: boshlang'ich qoldiqlar pulga ta'sir qiladi — direktor yopa/ocha olsin
  { key: "opening",   label: "Boshlang'ich qoldiqlar", prefixes: ["/settings/boshlangich-qoldiq"] },
];

/** Yo'l qaysi modulga tegishli (eng uzun mos prefiks). Modulga kirmagan yo'l (dashboard, settings, agent) — null. */
export function moduleForPath(pathname: string): string | null {
  let best: { key: string; len: number } | null = null;
  for (const m of MODULES) {
    for (const p of m.prefixes) {
      if ((pathname === p || pathname.startsWith(p + "/") || pathname.startsWith(p + "?")) && (!best || p.length > best.len)) {
        best = { key: m.key, len: p.length };
      }
    }
  }
  return best?.key ?? null;
}

/** Rol modulni odatda ko'radimi (perms yo'q holat uchun asos) — NAV ro'yxatidan hisoblanadi. */
function roleHasModule(role: Role, module: string): boolean {
  if (role === "DIRECTOR") return true;
  const prefixes = MODULES.find((m) => m.key === module)?.prefixes ?? [];
  return NAV.some((i) => prefixes.some((p) => i.href.startsWith(p)) && i.roles !== "all" && (i.roles as Role[]).includes(role));
}

/** Modulni KO'RISH huquqi: perms bergan bo'lsa shu, aks holda rol bo'yicha. */
export function canView(session: Pick<Session, "role" | "perms">, module: string): boolean {
  if (isModuleOff(module)) return false;
  if (session.role === "DIRECTOR") return true;
  const lvl = session.perms?.[module];
  if (lvl) return lvl !== "none";
  return roleHasModule(session.role, module);
}

/**
 * Modulga YOZISH huquqi (zayavka ochish/qabul qilish, to'lov kiritish, sklad harakati...).
 * perms bergan bo'lsa — faqat "write" yozdiradi; aks holda rol moduli bo'yicha avvalgidek
 * (ya'ni modulni ko'rsa yoza ham olardi — perms kiritilmaguncha xulq o'zgarmaydi).
 */
export function canWrite(session: Pick<Session, "role" | "perms">, module: string): boolean {
  if (isModuleOff(module)) return false;
  if (session.role === "DIRECTOR") return true;
  const lvl = session.perms?.[module];
  // Tanlangan amallar — aniq amal `canDo` bilan tekshiriladi; faqat oynalar (`@tugma`) berilgan bo'lsa — ko'rish
  if (Array.isArray(lvl)) return lvl.some((a) => !a.startsWith("@"));
  if (lvl) return lvl === "write";
  return roleHasModule(session.role, module);
}

/** Rol bo'yicha (perms'siz) oynani ko'radimi: oyna yo'li NAV bo'yicha ochiq yoki ostidagi biror band rolga berilgan. */
export function roleSeesButton(role: Role, module: string, b: PermButton): boolean {
  if (role === "DIRECTOR") return true;
  if (b.notRoles?.includes(role)) return false;
  if (!b.paths?.length) return roleHasModule(role, module);
  return b.paths.some((p) => roleOpens(p, role) || NAV.some((i) => (i.href === p || i.href.startsWith(p + "/") || i.href.startsWith(p + "?"))
    && i.roles !== "all" && (i.roles as Role[]).includes(role)));
}

/**
 * Modul ichidagi oynani (tugmani) KO'RISH huquqi — sahifa ichidagi oynalar (`inPage`) uchun sahifaning o'zi chaqiradi.
 * Tugma rejimida — `@tugma` berilganmi; boshqa daraja — modul ochiq bo'lsa; perms yo'q — rol bo'yicha.
 */
export function canSee(session: Pick<Session, "role" | "perms">, module: string, button: string): boolean {
  if (isModuleOff(module)) return false;
  if (session.role === "DIRECTOR") return true;
  const lvl = session.perms?.[module];
  if (lvl === "none") return false;
  if (buttonMode(lvl)) return lvl.includes(btnKey(button));
  if (lvl) return true;
  const b = buttonsOf(module).find((x) => x.key === button);
  return b ? roleSeesButton(session.role, module, b) : roleHasModule(session.role, module);
}
