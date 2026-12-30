import type { Role } from "@/generated/prisma";
import type { Perms } from "./auth";
import { actionOff } from "./platform-modules";

/* ───────────────────────── Amal darajasidagi ruxsat (direktor taqsimlaydi) ─────────────────────────
 *
 * Har bir modul (lib/nav.ts → MODULES) ichida aniq amallar bor: masalan "Zayavkalar" → ochish,
 * qabul qilish, bekor qilish, shartnoma... Direktor xodimga modul bo'yicha daraja beradi:
 *
 *   (yo'q)      — rol bo'yicha: amalni rol odatda bajara olsa bajaradi (`roles` ro'yxati)
 *   "none"      — modul yopiq: menyuda ham yo'q, sahifa ham ochilmaydi
 *   "view"      — faqat ko'radi, hech bir amal yo'q
 *   string[]    — ko'radi + faqat belgilangan amallar (masalan ["create","confirm"])
 *   "write"     — ko'radi + moduldagi barcha topshiriladigan amallar
 *
 * Direktor bergan ruxsat rol cheklovidan USTUN: Ishlab chiqarish xodimiga Zayavkalarda "create"
 * berilsa, u mijoz zayavkasini ocha oladi — rol ro'yxatida SALES bo'lmasa ham.
 *
 * `delegable: false` — faqat direktor bajaradi, hech kimga berib bo'lmaydi.
 * Bu fayl klientda ham ishlatiladi (Sozlamalar → Ruxsatlar formasi) — baza importi bo'lmasin.
 */

export type ActionDef = {
  key: string;
  label: string;
  /** Rol bo'yicha (direktor ruxsat bermagan holatda) shu amalni bajaradigan rollar. Direktor — doim. */
  roles: readonly Role[];
  /** Izoh — formada kichik matn bilan */
  hint?: string;
  /** false — faqat direktor (boshqaga berib bo'lmaydi) */
  delegable?: boolean;
  /** true — modulga «write» berilgani yetmaydi, amal aniq belgilanishi kerak (pul sarfi, kompaniya nomidan nashr) */
  explicit?: boolean;
};

const STOCK_ORDER: readonly Role[] = ["SALES", "PRODUCTION", "SUPERVISOR", "WAREHOUSE"];
const BI: readonly Role[] = ["FINANCE", "ACCOUNTING"];

export const MODULE_ACTIONS: Record<string, ActionDef[]> = {
  orders: [
    { key: "create",   label: "Mijoz zayavkasini ochish",           roles: ["SALES"] },
    { key: "confirm",  label: "Zayavkani qabul qilish (tasdiqlash)", roles: ["SALES"], hint: "Kredit limiti va kunlik limit baribir tekshiriladi" },
    { key: "cancel",   label: "Zayavkani bekor qilish",             roles: ["SALES"] },
    { key: "cancel_started", label: "Zames yoki reysi bor zayavkani bekor qilish", roles: [], explicit: true, hint: "Hali hech narsa jo'natilmagan bo'lsa: rejadagi reyslar bekor bo'ladi, zames qilingan beton skladda qoladi. Yuklangan yoki yo'ldagi reys va brigada qaydi bo'lsa baribir mumkin emas. TTN → «Qoldiqni bekor qilib yopish» uchun ham kerak; odatda direktor" },
    { key: "edit",     label: "Zayavkani tahrirlash",               roles: ["SALES", "SUPERVISOR"], hint: "Ishlab chiqarish boshlanguncha: mahsulot, soni, narx, sana, manzil, dastavka, to'lov. Summa oshsa limit qayta tekshiriladi" },
    { key: "contract", label: "Shartnoma va kafolat xati",          roles: ["SALES", "ACCOUNTING"] },
    { key: "import",   label: "Excel'dan zayavka import",           roles: ["SALES"] },
    { key: "excel",    label: "Yangi zayavka: Excel ko'rinish",      roles: ["LOGISTICS"], hint: "Perechisleniye va naqd bo'limli varaq: bir varaqda ko'p zayavka. «Mijoz zayavkasini ochish» ham berilgan bo'lsin" },
    { key: "stock",    label: "Sklad (zaxira) zayavkasi",           roles: STOCK_ORDER, hint: "Ochish (Ishlab chiqarish → «Skladga zayavka»), tahrirlash, qabul qilish, yopish, bekor qilish" },
    { key: "unblock",  label: "Limitdan oshgan zayavka blokini ochish", roles: [], hint: "Odatda faqat direktor — ehtiyot bo'lib bering" },
    { key: "capacity", label: "Kunlik limit (taqvimdagi m³ / dona quvvati)", roles: [], hint: "Zayavkani bloklamaydi, taqvim rangini belgilaydi — odatda direktor" },
    // Qoldiq markazi (`lib/order-rest.ts`): TTN yozilmagan qism bilan amallar
    { key: "rest_shift",  label: "Zayavka qoldig'ini boshqa kunga ko'chirish", roles: ["SALES", "LOGISTICS"], hint: "Yangi kunning kunlik limiti tekshiriladi" },
    { key: "rest_move",   label: "Qoldiqni boshqa zayavkaga o'tkazish", roles: ["SALES", "LOGISTICS"], hint: "Manba zayavka summasi kamayadi, nishonniki oshadi; «Qarzga» zayavkada limit tekshiriladi" },
    { key: "rest_cancel", label: "Qoldiqni bekor qilish (qaytarish)", roles: ["SALES", "LOGISTICS"], hint: "Mijoz qolganini olmaydi: summa kamayadi, bron bo'shaydi, tayyor mahsulot erkin qoldiq bo'ladi" },
    { key: "rest_auto",   label: "Mijozga «qoldiq avtomatik ko'chsin» belgisi", roles: ["SALES"], hint: "Doimiy mijoz: kun oxirida qoldiq keyingi ish kuniga o'zi ko'chadi" },
  ],
  sales: [
    { key: "leads",     label: "Sayt arizalari bilan ishlash",  roles: ["SALES"], hint: "Holat, izoh, mijozga aylantirish" },
    { key: "ecommerce", label: "E-commerce do'konini boshqarish", roles: ["SALES"] },
    { key: "invoice",   label: "Schyot yozish",                  roles: ["ACCOUNTING", "SALES"] },
    { key: "invoice_cancel", label: "Schyotni bekor qilish",     roles: ["ACCOUNTING"] },
    { key: "amocrm",    label: "amoCRM kelishuvlari bilan ishlash", roles: ["SALES"], hint: "Kelishuvdan zayavka ochish yoki «kerak emas» deb yopish" },
    { key: "amocrm_settings", label: "amoCRM'ni ulash va voronka sozlamasi", roles: [], explicit: true, hint: "Kompaniya amoCRM hisobiga kalit beradi; odatda direktor" },
  ],
  // Tijorat taklifi (KP): zayavkadan mustaqil rasmiy narx hujjati — direktor istalgan xodimga «create» beradi
  offers: [
    { key: "create",   label: "Tijorat taklifi tuzish va chop etish", roles: ["SALES"], hint: "Zayavka bo'lishi shart emas; hujjat QR bilan chiqadi" },
    { key: "cancel",   label: "Taklifni bekor qilish / qabul qilindi deb belgilash", roles: ["SALES"] },
    { key: "settings", label: "Taklif matni, shartlari va rekvizitlari", roles: [], hint: "Hujjat boshidagi matn, shartlar, OKED, QQS raqami — odatda direktor" },
  ],
  marketing: [
    { key: "content", label: "Kontent reja (Reels, post)",        roles: ["SALES"] },
    { key: "ads",     label: "Reklama kampaniyalari va xarajat",  roles: ["SALES"] },
    { key: "seo",     label: "SEO kalit so'zlar va pozitsiyalar", roles: ["SALES"] },
    { key: "agent",   label: "AI marketing agenti",               roles: ["SALES"], hint: "Agent kontent rejaga yozishi uchun «Kontent reja» ruxsati ham kerak" },
    { key: "publish", label: "Postni tasdiqlash va tarmoqqa chiqarish", roles: [], explicit: true, hint: "Instagram, Telegram, Facebook — kompaniya nomidan chiqadi; odatda direktor" },
    { key: "boost",   label: "Target (reklama) so'rovi yuborish",  roles: ["SALES"], hint: "Faqat so'rov — pul tasdiqlangandan keyin sarflanadi" },
    { key: "boost_approve", label: "Targetni tasdiqlash va ishga tushirish", roles: [], explicit: true, hint: "Real pul sarflanadi — limitlar Sozlamalar sahifasida" },
    { key: "settings", label: "Ijtimoiy tarmoq profillarini ulash", roles: [], explicit: true, hint: "Instagram, Facebook, Telegram va reklama kabineti — kompaniya nomidan ishlaydi; odatda direktor" },
  ],
  customers: [
    { key: "edit",     label: "Mijoz qo'shish / tahrirlash",  roles: ["SALES", "ACCOUNTING", "FINANCE"] },
    { key: "sites",    label: "Mijoz obyektlari",             roles: ["SALES", "ACCOUNTING", "FINANCE"] },
    { key: "app_link", label: "ECO ilova hisobini bog'lash",  roles: ["SALES"] },
    { key: "agent",    label: "Mijozni agentga biriktirish",  roles: ["HR", "SALES"] },
  ],
  // Sotuv CRM (`/crm`, docs/CRM_SPEC.md 4.5): operator — mijoz va aloqa; menejer — qolgani
  crm: [
    { key: "client",  label: "Lid / CRM mijozini qo'shish va tahrirlash", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"] },
    { key: "task",    label: "Mijozga vazifa va izoh yozish, vazifani bajarish", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"], hint: "Qo'ng'iroq, uchrashuv, eslatma — muddat va mas'ul bilan; boshqa xodimga vazifa qo'yish — faqat menejer" },
    { key: "tags",    label: "Mijoz belgilarini qo'yish (Doimiy, Prays berilgan…)", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"] },
    { key: "tag_settings", label: "Belgilar ro'yxatini sozlash (lid bosqichlari)", roles: ["SUPERVISOR"], hint: "CRM → Sozlamalar → Belgilar: yangi belgi qo'shish, nomini o'zgartirish, nofaol qilish" },
    { key: "block",   label: "Mijozni blokka qo'yish / blokdan chiqarish", roles: ["SUPERVISOR"], hint: "Bloklangan raqamdan qo'ng'iroqda ogohlantirish, avtomatik lid ochilmaydi" },
    { key: "contact", label: "Aloqa (qo'ng'iroq natijasi) yozish", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"] },
    { key: "deal",    label: "Sdelka ochish, bosqichini o'zgartirish va yopish", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"], hint: "Voronka doskasida sdelkani surish, summa va mahsulotni yozish, «Muvaffaqiyatli» yoki rad sababi bilan yopish" },
    { key: "deal_delete", label: "Sdelkani o'chirish", roles: ["SUPERVISOR"], hint: "Xato yoki takror ochilgan sdelkani butunlay o'chirish (vazifa va izohlari mijozda qoladi), auditga yoziladi" },
    { key: "calls",   label: "Call-markaz: qo'ng'iroqlar navbati, jurnal va raqam terish", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"], hint: "O'tkazib yuborilgan qo'ng'iroqni «Men olaman» / «Hal qilindi», istalgan raqamga onlinePBX orqali qo'ng'iroq" },
    { key: "records", label: "Qo'ng'iroq yozuvlarini (audiozapis) tinglash va yuklab olish", roles: ["SUPERVISOR"], hint: "Jurnal, qo'ng'iroq sahifasi va mijoz kartasidagi yozuvlar; huquqi yo'q xodimga pleer ko'rinmaydi" },
    { key: "all_clients", label: "Boshqa xodimlarning mijozlari va qo'ng'iroqlarini ko'rish", roles: ["SALES", "SUPERVISOR", "CALL_CENTER"], hint: "Belgi olinsa — xodim faqat o'zi mas'ul mijozlarni, o'z qo'ng'iroq va aloqalarini ko'radi (bitta telefon raqami bir nechta xodimda bo'lganda)" },
    { key: "manage",  label: "CRM menejeri: mas'ul xodim, holat, aloqani bekor qilish, ro'yxatlar", roles: ["SUPERVISOR"], hint: "Barcha xodimlar mijozlari va aloqalari, ma'lumotnomalarni tahrirlash" },
    { key: "import",  label: "CRM importi (Google Sheets, amoCRM)", roles: ["SUPERVISOR"], hint: "Avval quruq ishga tushirish hisoboti, keyin tasdiq bilan yoziladi" },
  ],
  // Sotuv agentlari sahifasi (`/agent`): ko'rish darajasi; mijozni agentga biriktirish — «customers» → «agent»
  agent: [],
  production: [
    { key: "batch",   label: "Zames (partiya) yozish",           roles: ["PRODUCTION"] },
    { key: "assign",  label: "Brigadalarga taqsimlash",          roles: ["PRODUCTION"] },
    { key: "reschedule", label: "Zayavkani boshqa kunga ko'chirish (doska)", roles: ["PRODUCTION", "SUPERVISOR"], hint: "Qabul qilingan zayavka ham — yangi kunning kunlik limiti tekshiriladi" },
    { key: "recipe",  label: "Retsept versiyasi / import",       roles: ["PRODUCTION", "WAREHOUSE", "PROCUREMENT"] },
    { key: "report",  label: "Brak, smena hisoboti",    roles: ["PRODUCTION", "SUPERVISOR"], hint: "Davomatni qo'lda faqat direktor belgilaydi" },
    { key: "batch_storno", label: "Zamesni bekor qilish",       roles: [], hint: "Xomashyo skladga qaytadi, mahsulot chiqariladi — odatda faqat direktor" },
    { key: "plan",    label: "Oylik va kunlik ishlab chiqarish plani", roles: [], hint: "Bosh sahifadagi mahsulot bo'yicha plan — odatda direktor" },
    { key: "staff",   label: "Sex xodimlarini brigadalarga taqsimlash", roles: ["SUPERVISOR"], hint: "Brigadalar → «Xodimlar» tabi va bosh sahifadagi «Xodimlarni taqsimlash»" },
  ],
  tasks: [
    { key: "progress", label: "Bajarilgan hajmni qayd qilish",   roles: ["PRODUCTION", "SUPERVISOR"] },
    { key: "cancel",   label: "Topshiriqni bekor qilish",        roles: ["PRODUCTION", "SUPERVISOR"] },
    { key: "brigade",  label: "Brigada ochish / tahrirlash",     roles: ["PRODUCTION", "SUPERVISOR", "HR"] },
    { key: "pay",      label: "Brigada oyligi: brak summasini tahrirlash", roles: ["SUPERVISOR"], hint: "Brak summasi brigadadagi sdelka xodimlarining oyligidan ushlanadi" },
  ],
  trips: [
    { key: "create",  label: "Reys ochish",                       roles: ["LOGISTICS", "PRODUCTION"] },
    { key: "load",    label: "Yuklandi deb belgilash",            roles: ["PRODUCTION"] },
    { key: "move",    label: "Yo'lga chiqdi / yetkazildi / yopish", roles: ["LOGISTICS"] },
    { key: "driver",  label: "Reysni yakunlash", roles: ["LOGISTICS", "DISPATCHER"], hint: "Ochiq reysni reys kartasidan yopadi: skladdan chiqim, yetkazildi, yopildi" },
    { key: "cancel",  label: "Reysni bekor qilish",               roles: ["LOGISTICS"] },
    { key: "unpaid",  label: "Bosh to'lov kelmasdan reys chiqarish", roles: ["LOGISTICS", "DISPATCHER"], hint: "Naqd zayavkada avans kassaga tushmagan bo'lsa ham reys ochiladi va yuklanadi — sabab yoziladi, direktorga xabar boradi" },
    { key: "issue",   label: "Muammo yozish",                     roles: ["LOGISTICS", "PRODUCTION"] },
    { key: "resolve", label: "Reys muammosini hal qilish",        roles: ["LOGISTICS", "DISPATCHER"], hint: "Dispetcher — buzilish, avariya va boshqa transport muammolari" },
    { key: "cost",    label: "Reys xarajati",                     roles: ["LOGISTICS", "ACCOUNTING"] },
    { key: "drivers", label: "Haydovchi ilovasi (ECO) boshqaruvi", roles: ["LOGISTICS", "HR", "DISPATCHER"] },
  ],
  logistika: [
    { key: "ttn",      label: "TTN (yuk xati) yozish va realizatsiyaga o'tkazish", roles: ["LOGISTICS", "DISPATCHER", "SALES"], hint: "Logistika → TTN. Yozilgan yuk xati realizatsiyaga tushadi: mijoz debitorkasi, sklad chiqimi va Hisob varag'i (mashina, haydovchi). Bekor qilish/tahrirga qaytarish realizatsiya qatorlarini o'chiradi" },
    { key: "vehicle",  label: "Transport kartochkasi",           roles: ["LOGISTICS", "DISPATCHER"] },
    { key: "service",  label: "Texnik xizmat va transport holati", roles: ["LOGISTICS", "MECHANIC", "DISPATCHER"], hint: "Transport va Tex sozlik oynalarida: soz / nosoz, sababi, qo'shimcha texnika ro'yxati" },
    { key: "fuel",     label: "Yoqilg'i yozuvlari, xarajat o'chirish", roles: ["LOGISTICS", "ACCOUNTING"] },
    { key: "expense",  label: "Transport xarajati kiritish",     roles: ["LOGISTICS", "ACCOUNTING", "MECHANIC", "DISPATCHER"], hint: "Dispetcher — Haydovchilar tabeli → «Qo'lda yozuvlar» dan" },
    { key: "sites",    label: "Obyektlar",                       roles: ["LOGISTICS", "SALES"] },
    { key: "order_edit", label: "Buyurtmalar: yetkazish ma'lumotlarini tahrirlash (sana, soat, manzil, nasos, izoh)", roles: ["LOGISTICS"], hint: "Mahsulot, miqdor va narx o'zgarmaydi — ular sotuvning to'liq tahririda (Zayavkalar → edit)" },
    { key: "drivers",  label: "Haydovchi kartochkasi",           roles: ["LOGISTICS", "DISPATCHER"] },
    { key: "driver_login", label: "Haydovchiga kirish berish (vaqtinchalik parol)", roles: ["LOGISTICS", "DISPATCHER"], hint: "Faqat haydovchi roli; parol 72 soat amal qiladi, haydovchi kirishda o'z parolini qo'yadi" },
    { key: "pay",      label: "Reys narxi, to'lov turi va usta puli (tabel)", roles: ["DISPATCHER"], hint: "Narx va usta puli ish boshqaruvchi tasdig'iga boradi" },
    { key: "pay_approve", label: "Reys haqini tasdiqlash (naqd → kassa, oylik → vedomost)", roles: ["SUPERVISOR"] },
    { key: "ledger_add", label: "Hisob varag'i: «Qator qo'shish» tugmasi (qo'lda qator)", roles: ["LOGISTICS", "DISPATCHER"], hint: "ECO'ga tushmagan reys: yo'nalish, km, zapravka, xarajat, haydovchi haqi, kirim. Qatorni keyin tuzatish — «qatorlarni tahrirlash» ruxsati bilan" },
    { key: "ledger",   label: "Hisob varag'i: qatorlarni tahrirlash (hamma ustun)", roles: ["LOGISTICS", "DISPATCHER"], hint: "Km, zapravka, xarajat va boshqa ustunlar, qo'lda qatorni bekor qilish; reys haqi — «Reys narxi» ruxsati bilan, haq ish boshqaruvchi tasdig'iga boradi" },
    { key: "real_add", label: "Realizatsiya: «Qo'lda qator» tugmasi (qo'lda qator qo'shish)", roles: ["LOGISTICS", "DISPATCHER"], hint: "Tizimga reys bo'lib tushmagan jo'natma (Sotuv → Realizatsiya). Mijoz debitorkasiga «Sotib olgan» bo'lib tushadi. Realizatsiya oynasi ham ochiq bo'lsin" },
    { key: "real_auto", label: "Realizatsiya: reysdan tushgan qatorni to'ldirish (ortilgan joy, manzil, izoh)", roles: ["LOGISTICS", "DISPATCHER"], hint: "Sotuv → Realizatsiya. Qatorlar reyslardan (TTN) o'zi tushadi; miqdor, narx va mijoz zayavkadan" },
    { key: "real_source", label: "Realizatsiya: tahrir zayavka va reysga yoziladi (xaridor, sana, to'lov turi, mashina, mahsulot, miqdor, narx, dastavka)", roles: ["LOGISTICS", "DISPATCHER"], hint: "Reysdan tushgan qatordagi tahrir zayavka, reys, sklad jo'natmasi, Tahlil va debitorkada ham o'zgaradi. Bu huquqsiz «to'ldirish» huquqi bilan tahrir faqat reestrda qoladi" },
    { key: "real_manual", label: "Realizatsiya: qo'lda kiritilgan qatorni tuzatish va o'chirish", roles: ["LOGISTICS", "DISPATCHER"], hint: "Katakdagi qalamcha va savat belgisi; debitorka va Tahlil ham o'zgaradi. Yangi qator qo'shish — alohida ruxsat" },
    { key: "settings", label: "Logistika sozlamalari",           roles: ["LOGISTICS"] },
    { key: "gps_fms",  label: "GPS integratsiya (FMS): taklif havolasi, hisoblarni uzish, qurilmani transportga bog'lash", roles: ["LOGISTICS"], hint: "Logistika → GPS integratsiya. Havola ochiq — kim olsa o'z FMS kalitini ulay oladi; havolani yangilasangiz eskisi ishlamaydi" },
    // Logistika moliyasi — alohida hisob (`lib/logistics-finance.ts`). Summalar faqat direktor, ish boshqaruvchi va mexanikka
    { key: "money",     label: "Logistika summalarini ko'rish (jami xarajat, daromad, foyda)", roles: ["SUPERVISOR", "MECHANIC"], hint: "Logistika moliya oynasi; tabel, transport va hisobotlarda jami xarajat, daromad va foyda faqat shu huquq bilan ko'rinadi" },
    { key: "fin_write", label: "Logistika moliya: kirim, chiqim va o'tkazma yozish", roles: ["SUPERVISOR"], explicit: true, hint: "Logistika hisobidan yoki zavod kassa/bankidan" },
    { key: "spend",     label: "Logistika kassasi: jami pulini ko'rish va o'zi chiqim qilish", roles: ["LOGISTICS", "SUPERVISOR"], hint: "Faqat logistika hisobidan, tasdiqsiz, qoldiqdan oshmaydi. Daromad va foyda ko'rinmaydi — ular «summalar» huquqida" },
    { key: "fin_pay",   label: "Logistika pulini berish (naqd reys haqi, usta puli, ta'mir, oylik reys haqi)", roles: ["SUPERVISOR"], explicit: true, hint: "Zavod kassa/bankidan yoki logistika hisobidan — tanlab. Kassir bu so'rovlarni ko'rmaydi" },
  ],
  stock: [
    { key: "receipt",   label: "Kirim (xomashyo qabul qilish)",  roles: ["PROCUREMENT", "WAREHOUSE"] },
    { key: "shipment",  label: "Jo'natma — olib kelingan molni skladga jo'natish", roles: ["PROCUREMENT", "MECHANIC"], hint: "Nakladnoy kiritadi, sklad qabul qilgach kirim bo'ladi (mexanik — avto zapchast)" },
    { key: "shipment_accept", label: "Jo'natmani qabul qilish / rad etish", roles: ["WAREHOUSE"], hint: "Qabul qilingan qatorlar skladga kirim bo'lib tushadi" },
    { key: "receipt_storno", label: "Kirimni bekor qilish",    roles: [], hint: "Sklad harakatlari teskari yoziladi — odatda faqat direktor" },
    { key: "issue",     label: "Chiqim — skladdan berish (Kimga)", roles: ["WAREHOUSE", "PROCUREMENT"], hint: "Shafyorlar, svarchiklar, brigadalarga xomashyo berish va «Kimga» ro'yxati" },
    { key: "price",     label: "«Dona narxi» — xomashyo narxini belgilash", roles: ["PROCUREMENT"], hint: "Chiqim, brigadaga berish va hisobdan chiqarish shu narx bilan baholanadi" },
    { key: "issue_storno", label: "Chiqimni bekor qilish", roles: [], hint: "Berilgan xomashyo skladga teskari yoziladi — odatda faqat direktor" },
    { key: "adjust",    label: "Inventarizatsiya va spisanie",   roles: ["WAREHOUSE"] },
    { key: "brigade",   label: "Brigadaga berish / qaytarish",   roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "SUPERVISOR"] },
    { key: "products",  label: "Tayyor mahsulot qo'shish (qatorlar, yangi mahsulot, nomini tahrirlash)", roles: ["WAREHOUSE", "PRODUCTION", "SUPERVISOR"] },
    { key: "yard_edit", label: "Tayyor mahsulot: kirim/chiqim yozuvini tahrirlash (miqdor, sana, izoh)", roles: [], hint: "Sklad → Tayyor mahsulotlar: Kirim/Chiqim katagi bosilganda ochiladigan oynada. Reys yoki topshiriq hujjati o'zgarmaydi — faqat sklad harakati" },
    { key: "yard_delete", label: "Tayyor mahsulot: kirim/chiqim yozuvini o'chirish", roles: [], hint: "Yozuv skladdan butunlay o'chadi (AuditLog'da qoladi) — odatda faqat direktor" },
    { key: "import",    label: "Xomashyo import",                roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION"] },
    { key: "suppliers", label: "Yetkazuvchilar",                 roles: ["WAREHOUSE", "PROCUREMENT", "ACCOUNTING"] },
    { key: "dispatch",  label: "Dispetcher ombori: avto zapchast / yoqilg'ini skladdan o'ziga olish, mashinaga berish, qaytarish", roles: ["DISPATCHER"], hint: "Skladga qo'sha olmaydi: asosiy skladdan oladi, mashinaga bergani zapravka yoki transport xarajati bo'lib tushadi" },
  ],
  // Ta'minot zanjiri va mexanik so'rovlari: qadamlar rol bo'yicha (`requireModuleWrite`). «write» — direktor bergan
  // yozish huquqi: belgilansa rol ro'yxatida bo'lmasa ham yozadi, faqat oyna berilsa — ko'radi (`moduleWriteAllowed`)
  taminot: [
    { key: "write", label: "Zayavka bilan ishlash (ochish, tasdiqlash, narx, qabul)", roles: ["WAREHOUSE", "PROCUREMENT", "PRODUCTION", "MECHANIC"], hint: "Har qadam baribir o'z bosqichidagi bo'limga" },
  ],
  // Mexanik so'raydi, ish boshqaruvchi tasdiqlaydi, kassa beradi
  mexanik: [
    { key: "write", label: "So'rov bilan ishlash (so'rash, tasdiqlash, pul berish)", roles: ["MECHANIC", "SUPERVISOR", "CASHIER"] },
  ],
  // Tizimga o'tish sanasidagi qoldiqlar — pulga ta'sir qiladi
  opening: [
    { key: "write", label: "Qoldiqlarni kiritish va tahrirlash", roles: ["ACCOUNTING"] },
  ],
  "kirim-qqs": [], // faqat ko'rish (hisobot)
  // Moliyaviy hisobotlar o'zi faqat ko'rish; ma'lumotnomalarni buxgalteriya yuritadi (`lib/fin-report`)
  moliya: [
    { key: "assets",     label: "Asosiy vositalar va amortizatsiya", roles: ["ACCOUNTING"] },
    { key: "loans",      label: "Kreditlar va qarzlar reyestri",     roles: ["ACCOUNTING"] },
    { key: "categories", label: "Kassa kategoriyalari va loyihalar", roles: ["ACCOUNTING"], hint: "Manba / Sub manba, PNL qatori va pul oqimi turi" },
    { key: "plan",       label: "To'lov rejasi (doimiy va bir martalik to'lovlar, muddatlar)", roles: ["FINANCE"], hint: "To'lov kalendari shundan hisoblanadi" },
    { key: "cost",       label: "Tannarx sozlamalari (koeffitsiyent, ishlab chiqarish xarajatlari, brigada ish haqi)", roles: ["ACCOUNTING"], hint: "Tahlil → Moliya → Tannarx hisobi va Mahsulot foydasi" },
    { key: "onec",       label: "1C: navbat, moslash va sozlama", roles: ["ACCOUNTING"], hint: "Bank operatsiyalarini 1C ga uzatish: qaysi hisob va moddaga tushishi, boshlanish sanasi, chetga qo'yish" },
    { key: "period_close",  label: "Oyni yopish (bo'limlar bo'yicha)", roles: ["ACCOUNTING"], hint: "Yopilgan oyga sanalangan kassa, sklad, realizatsiya, logistika, ish haqi, arenda yozuvini hech kim qo'sha, tahrirlay yoki bekor qila olmaydi" },
    { key: "period_reopen", label: "Yopilgan oyni ochish (sabab bilan)", roles: [], explicit: true, hint: "Sabab yozish majburiy, Amallar tarixiga tushadi. Odatda faqat direktor" },
  ],
  arenda: [
    { key: "create", label: "Arenda kirim-chiqimini yozish",       roles: ["SECRETARY"] },
    { key: "shops",  label: "Do'konlar va oylik hisobni tahrirlash", roles: ["SECRETARY"] },
    { key: "storno", label: "Kirim-chiqimni bekor qilish",        roles: ["SECRETARY"], hint: "Sabab bilan; yozuv jurnalda chizilgan holda qoladi" },
  ],
  payments: [
    { key: "create", label: "To'lov qabul qilish / bog'lash",   roles: ["CASHIER", "ACCOUNTING"] },
    // «Pul qabul qilish» so'rovlari (zayavka bosh to'lovi): naqd — kassa, perechisleniye — buxgalteriya (`lib/payment-requests.ts`)
    { key: "receive_cash", label: "Naqd bosh to'lovni qabul qilish (kassa)", roles: ["CASHIER"] },
    { key: "receive_bank", label: "Perechisleniyeni tasdiqlash (bank)", roles: ["ACCOUNTING"] },
    { key: "storno", label: "To'lovni bekor qilish",           roles: ["ACCOUNTING"] },
    { key: "import", label: "Kassa jurnaliga Excel import",       roles: ["CASHIER", "ACCOUNTING", "FINANCE"] },
    { key: "balance", label: "Oy oxiri qoldiqlarini kiritish",    roles: ["ACCOUNTING"], hint: "Exceldan o'tish: naqd va bank hisoblarining tanlangan oy oxiridagi qoldig'i — boshlang'ich qoldiq bo'lib yoziladi" },
  ],
  cashflow: [
    { key: "create", label: "Kirim-chiqim yozish",              roles: ["CASHIER", "ACCOUNTING", "FINANCE"] },
    { key: "delete", label: "Yozuvni o'chirish",                roles: ["ACCOUNTING", "FINANCE"], hint: "Kirim/chiqimni bekor qilish yoki butunlay o'chirish, realizatsiya jurnali qatorini o'chirish — sabab bilan, AuditLog'da. Kirim-Chiqim formasida manba / sub manbani o'chirish ham" },
    { key: "edit",   label: "Yozuvni tahrirlash (Kassa / bank)", roles: ["ACCOUNTING", "FINANCE"], hint: "Kassa jurnali, to'lovlar, perekit, realizatsiya jurnali: har qator, barcha ustunlar, kirim ⇄ chiqim — AuditLog'da. Kirim-Chiqim formasida manba / sub manba nomini o'zgartirish ham" },
    { key: "pay",    label: "Yetkazuvchiga to'lash",            roles: ["FINANCE", "ACCOUNTING"] },
    { key: "transfer", label: "Hisoblararo o'tkazma (kassa ⇄ bank)", roles: ["CASHIER", "ACCOUNTING", "FINANCE"], hint: "Inkassatsiya, naqdlashtirish; kassa qoldig'idan oshmaydi" },
    { key: "transfer_storno", label: "O'tkazmani bekor qilish",  roles: [], delegable: false },
    { key: "close",  label: "Kassani yopish (kun oxiri sanog'i)", roles: ["CASHIER"], hint: "Nazorat: sanalgan naqd tizimdagi qoldiq bilan solishtiriladi" },
  ],
  employees: [
    { key: "create", label: "Xodim qo'shish",                    roles: ["HR"] },
    { key: "edit",   label: "Xodimni tahrirlash / bo'shatish",   roles: ["HR"] },
    { key: "delete", label: "Bo'shatilgan xodimni butunlay o'chirish", roles: [], hint: "Karta, davomat, oylik/avans qatorlari, kassa va sklad yozuvlari bilan bazadan o'chadi; reysi bor haydovchi o'chmaydi" },
    { key: "login",  label: "Login berish, parol, rol",          roles: ["HR"], hint: "Rol berish — muhim huquq" },
    { key: "calendar", label: "Zavod ish tartibi va bayramlar", roles: ["HR"], hint: "Hisobot va prognozlardagi ish kunlari shundan; davomat va ish haqiga ta'sir qilmaydi" },
    { key: "late_fine", label: "Kechikish jarimasi (Sozlamalar → Davomat)", roles: ["HR"] },
    { key: "payrules", label: "Jarima va bonuslar",              roles: ["HR"], hint: "Qoidalar (hamma uchun bir xil) va qo'lda jarima/bonus" },
    { key: "calls", label: "Qo'ng'iroqlar jurnali (ishga so'raganlar)", roles: ["HR"], hint: "Yozish, holatini o'zgartirish, o'chirish va Excel'dan import" },
    { key: "teams", label: "Komanda va brigadalar (komanda tuzish)", roles: ["HR"], hint: "Komanda (svarshiklar va h.k.) ochish, tarkibi va brigadiri" },
    { key: "attendance", label: "Barcha xodimlarni davomatdan o'tkazish (skaner)", roles: ["HR", "SUPERVISOR"], hint: "Davomat sahifasi va ECO skaneri — sexdan tashqari xodimlar ham; yuzni ro'yxatga olish baribir faqat otdel kadrda" },
  ],
  // Nazorat agenti (`/farqlar`, `lib/data-issues`)
  farqlar: [
    { key: "answer",   label: "Farq bo'yicha savolga javob berish", roles: ["LOGISTICS", "WAREHOUSE", "CASHIER", "ACCOUNTING", "SUPERVISOR", "DISPATCHER"] },
    { key: "view_all", label: "Barcha xodimlarning farqlari",       roles: [], hint: "Odatda direktor; boshqalar faqat o'ziga tegishlisini ko'radi" },
  ],
  // Umumiy vazifalar (`/vazifalar`, `lib/hr/tasks.ts`): o'ziga — har kim; boshqaga berish — rahbarlar
  vazifalar: [
    { key: "assign",   label: "Boshqa xodimga vazifa berish",    roles: ["HR", "SUPERVISOR", "PRODUCTION", "LOGISTICS", "SALES", "WAREHOUSE", "PROCUREMENT", "ACCOUNTING", "FINANCE"] },
    { key: "view_all", label: "Barcha vazifalarni ko'rish",      roles: ["HR"], hint: "Boshqalarning vazifalari, qabul qilish va bekor qilish" },
  ],
  payroll: [
    { key: "calc",     label: "Ish haqini hisoblash, vedomost",  roles: ["HR", "ACCOUNTING"] },
    { key: "settings", label: "Ish haqi sozlamalari (soliq, avans)", roles: ["HR", "ACCOUNTING"] },
    { key: "pay",      label: "Ish haqini kassadan to'lash",     roles: ["CASHIER"], explicit: true, hint: "Pul chiqimi — kassir" },
    { key: "pay_nocash", label: "Ish haqini kassasiz «berildi» deb belgilash", roles: ["CASHIER"], explicit: true, hint: "Pul oldin boshqa yo'l bilan berilgan — kassadan chiqim yozilmaydi, faqat «berildi» belgisi" },
    { key: "approve",  label: "Vedomostni tasdiqlash",           roles: [], delegable: false, hint: "Faqat direktor" },
    { key: "debts",    label: "Xodim qarzlari (nasiya) — ko'rish va bekor qilish", roles: ["HR", "ACCOUNTING", "SECRETARY"], hint: "Qarz Kirim-Chiqimda «Hodimlar bilan hisob-kitob» chiqimidan ochiladi, oy yakuni vedomostida ushlanadi" },
    { key: "sheets",   label: "Oylik varaqlari (Excel) — yuklash, ko'rish va tahrirlash", roles: ["SECRETARY"], hint: "Korxonaning oylik Excel kitobi barcha varaqlari bilan; formulalar ERP ichida qayta hisoblanadi" },
    { key: "tabel",    label: "Tabel — ko'rish, guruh tarkibi, brigada mahsuloti", roles: ["SECRETARY"], hint: "Ish haqi → Tabel: ko'rish, xodimni guruhga qo'shish / chiqarish, brigada varag'ida mahsulot soni va narxi. Soat va H/K/T/D belgilarini (Excel importi ham) faqat direktor yozadi" },
    { key: "deductions", label: "Ushlanmalar — aliment/ijro, qarz to'lovi, oylikdan qarz, to'y puli, jarima", roles: ["SECRETARY"], hint: "Ish haqi → Ushlanmalar (Excel C2026 G–K ustunlari) va ijro/aliment daftari; oy yakuni vedomostida ushlanadi" },
    { key: "rate",     label: "Oylik varaqlarida stavka va Hisobni o'zgartirish", roles: ["SECRETARY"], hint: "Ish haqi → Oylik varaqlari: «Stavka» katagidagi qalam — xodim kartasidagi tarif stavka (oklad / kunlik / soatlik); «Hisob» katagidagi qalam — oy hisobiga qo'lda tuzatish (±, vedomostga bonus / jarima); tasdiqlangan vedomostlar o'zgarmaydi" },
    { key: "advance_delete", label: "Avans varaqasini o'chirish", roles: [], hint: "Kassadan pul chiqmagan varaqa (qoralama, jo'natilgan, bekor qilingan, kassasiz qo'lda avans) butunlay o'chadi — Amallar tarixida qoladi. Odatda direktor" },
    { key: "advance", label: "Avans varaqasi — tuzish, saqlash va jo'natish", roles: ["SECRETARY", "HR", "ACCOUNTING"], hint: "Ish haqi → Avans: oy boshidan bugungacha ishlagani, avansni qo'lda yozish; jo'natilgan xodim (kassa huquqi bilan) «Berildi» belgilaydi — kassadan chiqim" },
  ],
  remont: [
    { key: "manage", label: "Remont administratori: vazifalar va sozlama", roles: [], hint: "Vazifa qo'shish, tahrirlash, bekor qilish, xodimlarni botga ulash, guruh va Google jadval. Odatda direktor" },
    { key: "approve", label: "Remont hisobotini olish va qaytarish", roles: ["MECHANIC"], hint: "Bosh mexanik: hisobotlar ma'lumot uchun Telegram'iga keladi, tasdiq so'ralmaydi. Noto'g'risini qayta ishlashga yuboradi, o'zinikini emas" },
    { key: "digest", label: "Kunlik va oylik remont hisobotini Telegram'da olish", roles: ["MECHANIC"], hint: "Har kuni 18:00 da va oy yakunida. Boti ulangan bo'lishi kerak" },
  ],
  kamera: [
    { key: "settings", label: "Kameralarni ulash va sozlash", roles: [], explicit: true, hint: "Zavod kompyuteriga dastur o'rnatish fayli, kamera nomi, tartibi va yashirish. Odatda faqat direktor" },
    { key: "ptz", label: "Kamerani burish va yaqinlashtirish (PTZ)", roles: [], explicit: true, hint: "Buriladigan kamerani jonli ko'rish oynasidan boshqarish. Odatda faqat direktor" },
    { key: "download", label: "Yozuvni yuklab olish", roles: [], explicit: true, hint: "Arxivdan 10 daqiqagacha bo'lakni video fayl qilib olish; yuklab olish Amallar tarixiga yoziladi. Odatda faqat direktor" },
  ],
  "bi-tahlil": [
    // Debitorka / kreditorka varag'idagi qo'lda amallar (`lib/opening-balances.ts → canEnterDebts`). «Boshlang'ich qoldiqlar»ni
    // yozish huquqi ham beradi (bir mexanizm), shu sabab buxgalteriyada ikkalasi yopilsagina yopiladi
    { key: "debts",     label: "Mijoz qarzlarini kiritish va tuzatish", roles: ["ACCOUNTING"], hint: "«Qarzlarni kiritish» (Excel yoki qo'lda), katakdagi qalamlar (qoldiqni tuzatish, o'chirish) va «Qarzni boshqa mijoz to'ladi»; har o'zgarish Amallar tarixida" },
    { key: "supplier_debts", label: "Ta'minotchi qarzlarini kiritish va tuzatish", roles: ["ACCOUNTING"], hint: "«Qarzlarni kiritish» (Excel yoki qo'lda) va katakdagi qalamlar (qoldiqni tuzatish, o'chirish)" },
    { key: "ai",        label: "Insof AI (savol, hisobot, Telegram)", roles: BI },
    { key: "marketing", label: "Marketing ma'lumotlari",         roles: BI },
    { key: "plan",      label: "Sotuv rejasi",                   roles: ["FINANCE"] },
  ],
};

export function actionDef(module: string, action: string): ActionDef | undefined {
  // Excel tugmalari (`xls_<oyna>`, `xlsin_<oyna>`, `lib/perm-buttons.ts`): katalog yuklanmagan joyda ham sukut — yopiq
  return MODULE_ACTIONS[module]?.find((a) => a.key === action) ?? (EXCEL_ACTION.test(action) ? { key: action, label: "Excel", roles: [], explicit: true } : undefined);
}
/** Excel tugmasi amali: sukut — hech kimda yo'q, «to'liq» (write) ham bermaydi, faqat aniq belgilanadi. */
export const EXCEL_ACTION = /^xls(in)?_/;

/** Topshiriladigan amallar (formada ko'rsatiladi). */
export function delegableActions(module: string): ActionDef[] {
  return (MODULE_ACTIONS[module] ?? []).filter((a) => a.delegable !== false);
}

type Who = { role: Role; perms?: Perms };

/**
 * Amalni bajara oladimi — veb sahifa (tugmani ko'rsatish), server action va mobil ilova bitta qoidadan.
 * `fallbackRoles` — katalogda bo'lmagan yoki chaqiruvchi o'z ro'yxatini bergan holat uchun.
 */
export function canDo(who: Who, module: string, action: string, fallbackRoles?: readonly Role[]): boolean {
  if (actionOff(module, action)) return false; // platforma tarifida o'chirilgan — direktor ham bajarmaydi
  if (who.role === "DIRECTOR") return true;
  const def = actionDef(module, action);
  if (def?.delegable === false) return false;
  const lvl = who.perms?.[module];
  if (lvl === "none" || lvl === "view") return false;
  if (lvl === "write") return !def?.explicit;
  if (Array.isArray(lvl)) return lvl.includes(action);
  return (def?.roles ?? fallbackRoles ?? []).includes(who.role);
}

/**
 * Yozish tillari: ERP maydonlariga hamma faqat lotinda yozadi (`components/script-guard.tsx`), qo'shimcha yozuvni
 * direktor Ruxsatlar → «Yozish tili» da beradi. `perms.til` da saqlanadi — modul emas, menyu va sahifalarga ta'sir qilmaydi.
 */
export const SCRIPT_PERM = "til";
export const WRITE_SCRIPTS = [
  { key: "kirill", label: "Kirill (rus, o'zbek kirill)" },
  { key: "boshqa", label: "Boshqa yozuvlar (arab, xitoy, koreys…)" },
] as const;
const isWriteScript = (k: string) => WRITE_SCRIPTS.some((s) => s.key === k);

/** Xodimga lotindan tashqari ruxsat berilgan yozuvlar (`kirill`, `boshqa`). Direktor — cheklovsiz. */
export function writeScripts(who: Who): string[] {
  if (who.role === "DIRECTOR") return WRITE_SCRIPTS.map((s) => s.key);
  const v = who.perms?.[SCRIPT_PERM];
  return Array.isArray(v) ? v.filter(isWriteScript) : [];
}

/** Formadagi `til` belgilari → saqlanadigan qiymat (bo'sh — faqat lotin). */
export const writeScriptsFromForm = (vals: unknown[]): string[] => [...new Set(vals.map(String))].filter(isWriteScript);

/** Ruxsatlar ro'yxatidagi qisqa yozuv: «lotin + kirill». */
export const describeWriteScripts = (v: unknown) =>
  ["lotin", ...(Array.isArray(v) ? v : []).flatMap((k) => WRITE_SCRIPTS.find((s) => s.key === k)?.label.split(" (")[0].toLowerCase() ?? [])].join(" + ");

/** Eski umumiy «Excel yuklab olish» kaliti (`perms.excel`, 2026-12-08 gacha). Endi har oynada alohida — `lib/perm-buttons.ts`. */
export const EXPORT_PERM = "excel";

/** Rol bo'yicha (perms yo'q) bajariladigan amallar — formada "Tanlangan amallar" ga o'tganda boshlang'ich belgilar. */
export function roleDefaultActions(role: Role, module: string): string[] {
  return delegableActions(module).filter((a) => role === "DIRECTOR" || a.roles.includes(role)).map((a) => a.key);
}

/**
 * Boshqa xodimlarning davomati (kim keldi / kechikdi, skaner jurnali va kadrlari, AI javobi) — faqat direktor va otdel kadr.
 * Istisnolar o'z joyida: sex boshlig'i va ish boshqaruvchi — o'z sexi, brigadir — o'z brigadasi, dispetcher va logistika —
 * haydovchilar. Qolganlar faqat o'z davomatini ko'radi (`lib/self-attendance.ts`).
 */
export const STAFF_ATTENDANCE_ROLES: readonly Role[] = ["DIRECTOR", "HR"];
export const canSeeStaffAttendance = (role: Role) => STAFF_ATTENDANCE_ROLES.includes(role);

/** Xodimning shu moduldagi amallari, direktor bergani hisobga olingan holda (sozlamalarda xulosa uchun). */
export function effectiveActions(who: Who, module: string): string[] {
  return delegableActions(module).filter((a) => canDo(who, module, a.key)).map((a) => a.key);
}
