/**
 * Audit jurnalidagi obyekt turlari (kodda `audit(..., "<Entity>", ...)`): o'zbekcha nomi va qaysi ERP sahifasiga tegishli.
 * Sozlamalar → «Audit» va Tahlil → Xodimlar → «Qilgan ishlari» shu ro'yxatdan foydalanadi.
 * Yangi obyekt turi qo'shilsa — shu yerga ham yoziladi (yo'q bo'lsa inglizcha nomi chiqadi, bo'limi «Boshqa»).
 */
const AUDIT_ENTITY: Record<string, [label: string, page: string]> = {
  // Sotuv
  Order: ["Zayavka", "/orders"], OrderItem: ["Zayavka qatori", "/orders"], RealizationEntry: ["Realizatsiya", "/sales/realizatsiya"],
  RealizationLine: ["Realizatsiya qatori", "/sales/realizatsiya"], RealizationNote: ["Realizatsiya izohi", "/sales/realizatsiya"],
  SalesRegister: ["Realizatsiya jurnali", "/sales/realizatsiya"], SalesPlan: ["Sotuv plani", "/bi-tahlil/reja"], SalesRecord: ["Sotuv rekordi", "/bi-tahlil/sotuvlar"],
  Customer: ["Mijoz", "/customers"], CustomerPhone: ["Mijoz telefoni", "/customers"], CustomerPhoneException: ["Mijoz telefoni", "/customers"],
  CustomerCreditLimit: ["Mijoz kredit limiti", "/customers"], CustomerDebtTransfer: ["Qarz o'tkazmasi", "/customers"], Site: ["Obyekt", "/customers"], SiteBlock: ["Obyekt bloki", "/customers"],
  Lead: ["Ariza (lid)", "/leads"], CommercialOffer: ["Tijorat taklifi", "/takliflar"], ShopItem: ["Vitrina mahsuloti", "/e-commerce"], ShopBanner: ["Vitrina reklamasi", "/e-commerce"],
  CustomerCrm: ["Mijoz holati (CRM)", "/crm"], CrmContact: ["CRM aloqa", "/crm"], CrmTask: ["CRM vazifa", "/crm"], CrmDeal: ["Sdelka", "/crm"], CrmNote: ["CRM izoh", "/crm"],
  CrmCall: ["Qo'ng'iroq", "/crm"], CrmCallAi: ["Qo'ng'iroq tahlili", "/crm"], CrmCallReport: ["Qo'ng'iroq hisoboti", "/crm"], CrmCallSync: ["Qo'ng'iroqlar yuklash", "/crm"],
  CrmStage: ["CRM bosqichi", "/crm"], CrmPipeline: ["CRM voronkasi", "/crm"], CrmOption: ["CRM ro'yxati", "/crm"], CrmResult: ["CRM natijasi", "/crm"], CrmImport: ["CRM importi", "/crm"],
  UserPbxExt: ["Ichki raqam", "/crm"], PbxWebhook: ["Telefon ulanishi", "/crm"], AmoConnection: ["amoCRM ulanishi", "/crm"], AmoDeal: ["amoCRM sdelkasi", "/crm"],
  // Moliya
  Payment: ["To'lov", "/payments"], CashTransaction: ["Kirim-chiqim", "/cashflow"], CashTransfer: ["Perekit", "/payments"], CashAccount: ["Kassa/hisob", "/payments"],
  CashCount: ["Kassa sanog'i", "/payments"], CashImport: ["Kassa importi", "/payments"], CashCategory: ["Kirim-chiqim manbasi", "/cashflow"], PaymentRequest: ["Bosh to'lov so'rovi", "/pul-qabul"],
  Invoice: ["Schyot", "/invoices"], ExpenseBudget: ["Xarajat byudjeti", "/cashflow"], OpeningBalance: ["Boshlang'ich qoldiq", "/settings/boshlangich-qoldiq"], PeriodClose: ["Oy yopish", "/moliya/oy-yopish"],
  Loan: ["Kredit / qarz", "/moliya"], FixedAsset: ["Asosiy vosita", "/moliya"], Project: ["Loyiha", "/moliya"], CostMonth: ["Tannarx hisobi", "/bi-tahlil/moliya"],
  PlannedFlow: ["To'lov kalendari", "/bi-tahlil/moliya"], RecurringPayment: ["Doimiy to'lov", "/bi-tahlil/moliya"], OneCDoc: ["1C hujjati", "/moliya/1c"], OneCMap: ["1C moslik", "/moliya/1c"], OneCConfig: ["1C sozlamasi", "/moliya/1c"],
  // Sklad va ta'minot
  StockMove: ["Sklad harakati", "/stock"], IssueCopy: ["Chiqim nusxasi", "/stock"], Warehouse: ["Sklad", "/stock"], StockRecipient: ["Oluvchi", "/stock"], BruStockCount: ["BRU sanog'i", "/stock"],
  Material: ["Xomashyo", "/stock"], MaterialGroup: ["Xomashyo guruhi", "/stock"], GoodsReceipt: ["Kirim", "/receipts"], Supplier: ["Yetkazuvchi", "/suppliers"],
  SupplyRequest: ["Ta'minot zayavkasi", "/taminot"], SupplyQuote: ["Narx taklifi", "/taminot"], SupplyDocument: ["Ta'minot hujjati", "/taminot"], SupplyIncident: ["Ta'minot muammosi", "/taminot"], SupplyShipment: ["Jo'natma", "/jonatma"],
  // Ishlab chiqarish
  Product: ["Mahsulot (marka)", "/production"], ProductGroup: ["Mahsulot guruhi", "/production"], ProductionBatch: ["Zames", "/production"], ProductionPlan: ["Ishlab chiqarish plani", "/production"],
  ProductionReport: ["Ishlab chiqarish hisoboti", "/production"], Recipe: ["Retsept", "/recipes"], ProductDefect: ["Brak", "/brigades"],
  Brigade: ["Brigada", "/brigades"], BrigadeTask: ["Brigada topshirig'i", "/production"], TaskProgress: ["Bajarilganlik", "/production"], BrigadeIssue: ["Brigadaga berish", "/brigades"], BrigadeMove: ["Brigada harakati", "/brigades"],
  BrigadeShift: ["Brigada smenasi", "/brigades"], BrigadeSheet: ["Brigada varag'i", "/ish-haqi"], BrigadeMonth: ["Brigada oyi", "/ish-haqi"], RepairTask: ["Remont vazifasi", "/remont"], RepairSettings: ["Remont sozlamasi", "/remont"], RepairContact: ["Remont xodimi", "/remont"],
  // Logistika
  Trip: ["Reys", "/trips"], TripIssue: ["Reys muammosi", "/trips"], Waybill: ["TTN (yuk xati)", "/logistika/ttn"], LogisticsEntry: ["Hisob varag'i qatori", "/logistika/hisobotlar"], LogisticsTx: ["Logistika kassasi", "/logistika/moliya"],
  FuelLog: ["Zapravka", "/logistika/yoqilgi"], TransportExpense: ["Transport xarajati", "/logistika/xarajatlar"], Vehicle: ["Texnika", "/logistika/transport"], VehicleService: ["Texnika servisi", "/logistika/transport"],
  TechUnit: ["Tex sozlik", "/logistika/tex-sozlik"], MechanicRequest: ["Mexanik so'rovi", "/mexanik-sorovlar"], FmsDevice: ["GPS qurilma", "/logistika/gps-fms"], FmsAccount: ["GPS hisobi", "/logistika/gps-fms"],
  // Kadr va ish haqi
  Employee: ["Xodim kartasi", "/employees"], EmployeeDocument: ["Xodim hujjati", "/employees"], HrDocument: ["Kadr hujjati", "/otdel-kadr"], HrCallLog: ["HR qo'ng'iroq", "/otdel-kadr"], HrRequest: ["Kadr so'rovi", "/otdel-kadr"],
  Attendance: ["Davomat", "/otdel-kadr?tab=davomat"], FaceTemplate: ["Yuz namunasi", "/otdel-kadr?tab=davomat"], ShiftTemplate: ["Smena shabloni", "/otdel-kadr?tab=ish-vaqti"], ShiftAssignment: ["Smena", "/otdel-kadr?tab=ish-vaqti"], WorkPosition: ["Lavozim", "/otdel-kadr?tab=lavozimlar"],
  Department: ["Ruxsatli bo'lim", "/otdel-kadr?tab=bolimlar"], Team: ["Komanda", "/otdel-kadr?tab=komandalar"], WorkCalendarDay: ["Ish taqvimi", "/settings/ish-tartibi"], WorkMonth: ["Ish oyi", "/settings/ish-tartibi"],
  Vacancy: ["Vakansiya", "/otdel-kadr"], Candidate: ["Nomzod", "/otdel-kadr"], Interview: ["Suhbat", "/otdel-kadr"], Course: ["Kurs", "/otdel-kadr"], CourseEnrollment: ["Kurs ishtirokchisi", "/otdel-kadr"],
  Survey: ["So'rovnoma", "/otdel-kadr"], Feedback: ["Fikr-mulohaza", "/otdel-kadr"], KpiMetric: ["KPI ko'rsatkichi", "/otdel-kadr"], KpiResult: ["KPI natijasi", "/otdel-kadr"], ChecklistTemplate: ["Cheklist", "/otdel-kadr"], ChecklistRun: ["Cheklist", "/otdel-kadr"],
  OnboardingTemplate: ["Moslashuv rejasi", "/otdel-kadr"], OnboardingPlan: ["Moslashuv rejasi", "/otdel-kadr"], OnboardingStep: ["Moslashuv qadami", "/otdel-kadr"], WorkTask: ["Vazifa", "/vazifalar"],
  PayrollRun: ["Oylik hisobi", "/ish-haqi"], PayrollSheet: ["Oylik varag'i", "/ish-haqi"], PayrollLine: ["Oylik qatori", "/ish-haqi"], PayrollSettings: ["Oylik sozlamasi", "/ish-haqi"], PayrollWorkbook: ["Oylik kitobi", "/ish-haqi"], PayRule: ["Jarima qoidasi", "/ish-haqi"],
  PayAdjustment: ["Jarima / bonus", "/ish-haqi"], Withholding: ["Ushlanma", "/ish-haqi"], Ushlanma: ["Ushlanma", "/ish-haqi"], HisobTuzatish: ["Oylik tuzatishi", "/ish-haqi"], EmployeeDebt: ["Xodim qarzi", "/ish-haqi"], Tabel: ["Tabel", "/ish-haqi"],
  AdvanceSheet: ["Avans varaqasi", "/avans"], AdvanceLine: ["Avans qatori", "/avans"],
  // Arenda
  RentShop: ["Arenda do'koni", "/arenda"], RentTx: ["Arenda kirim-chiqimi", "/arenda"], RentLease: ["Ijara shartnomasi", "/arenda"], RentCharge: ["Ijara hisobi", "/arenda"], RentPriceChange: ["Ijara narxi", "/arenda"],
  RentFile: ["Ijara hujjati", "/arenda"], RentElecBill: ["Svet hisobi", "/arenda"],
  // Marketing
  MarketingEntry: ["Marketing yozuvi", "/marketing"], MarketingContent: ["Kontent", "/marketing/kontent"], MarketingContentPlan: ["Kontent reja", "/marketing/kontent"], MarketingDailyCheck: ["Marketing nazorati", "/marketing"], MarketingSettings: ["Marketing sozlamasi", "/marketing/sozlamalar"],
  SmmBoost: ["Target reklama", "/marketing/target"], SmmVideoJob: ["AI video", "/marketing/studiya"], SmmMedia: ["Media fayl", "/marketing/media"], SmmAccount: ["Ijtimoiy tarmoq", "/marketing/sozlamalar"], SmmPublish: ["Post", "/marketing/kontent"],
  SmmInsightReport: ["Marketing tahlili", "/marketing"], SmmCompetitor: ["Raqobatchi", "/marketing"], Broadcast: ["Ommaviy xabar", "/marketing"],
  // Tizim
  User: ["Foydalanuvchi", "/settings"], AccessRequest: ["Ruxsat so'rovi", "/settings"], CompanySettings: ["Sozlamalar / rekvizitlar", "/settings"], ApiClient: ["API ulanish", "/settings"], TelegramAccount: ["Telegram hisobi", "/settings/telegram-bot"], TestData: ["Test ma'lumotlari", "/settings"],
  DataIssue: ["Farq", "/farqlar"], Camera: ["Kamera", "/kameralar"], CameraAgent: ["Kamera agenti", "/kameralar"], CameraSite: ["Kamera obyekti", "/kameralar"], CameraDevice: ["Kamera qurilmasi", "/kameralar"],
};

export const ENTITY_LABEL: Record<string, string> = Object.fromEntries(Object.entries(AUDIT_ENTITY).map(([k, [label]]) => [k, label]));
/** Obyekt turi → ERP sahifasi (prefiks); ro'yxatda yo'q tur — null. */
export const entityPage = (entity: string): string | null => AUDIT_ENTITY[entity]?.[1] ?? null;
