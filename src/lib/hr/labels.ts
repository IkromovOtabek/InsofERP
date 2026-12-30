import type { CandidateStage, EnrollmentStatus, HrCallStatus, InterviewResult, ProbationStatus, VacancyStatus, HrRequestKind, HrRequestStatus, KpiSource, PayAdjKind, PayRuleTrigger, PayType, PayrollKind, PayrollStatus, WorkTaskPriority, WorkTaskStatus } from "@/generated/prisma";

/**
 * Otdel kadr modullari yorliqlari — veb, mobil va chop etish bir xil yozuvni ko'rsatsin.
 * Bu fayl brauzerda ham ishlaydi (baza importi yo'q).
 */

export const PAY_TYPE_LABEL: Record<PayType, string> = {
  SALARY: "Oklad (oylik)",
  DAILY: "Kunbay",
  HOURLY: "Soatbay",
  PIECE: "Sdelka (ishbay)",
  TRIP: "Faqat reys haqi",
};
/** Kartadagi "Tarif stavka" maydoni nima ma'noni bildiradi. */
export const PAY_RATE_HINT: Record<PayType, string> = {
  SALARY: "oylik oklad, so'm",
  DAILY: "bir kunlik stavka, so'm",
  HOURLY: "bir soatlik stavka, so'm",
  PIECE: "sdelka — brigada mahsuloti × mahsulotning sdelka narxi (stavka shart emas)",
  TRIP: "faqat reyslari uchun — vedomostda oylik 0 (stavka hisobga olinmaydi)",
};

export type RequestKindMeta = { label: string; dates: boolean; amount?: boolean; hint: string };
export const REQUEST_KIND: Record<HrRequestKind, RequestKindMeta> = {
  VACATION: { label: "Mehnat ta'tili", dates: true, hint: "Tasdiqlansa — kunlar davomatda «Ta'til» bo'ladi, ta'til puli hisoblanadi" },
  UNPAID: { label: "O'z hisobidan ta'til", dates: true, hint: "Tasdiqlansa — «Ta'til», lekin haq to'lanmaydi" },
  SICK: { label: "Kasallik varaqasi", dates: true, hint: "Tasdiqlansa — «Kasal»; nafaqa stajga qarab foizda" },
  DAYOFF: { label: "Dam olish kuni", dates: true, hint: "Tasdiqlansa — «Dam olish» (haq to'lanmaydi)" },
  ADVANCE: { label: "Avans", dates: false, amount: true, hint: "Tasdiqlansa — avans vedomosti darhol kassaga, kassa beradi; oy yakunida ushlanadi" },
  LATE_REASON: { label: "Kechikish sababi", dates: true, hint: "Tasdiqlansa — shu kunlardagi kechikish uchun jarima yozilmaydi" },
  ABSENCE_REASON: { label: "Kelmaslik sababi", dates: true, hint: "Tasdiqlansa — shu kunlar «sababli» hisoblanadi, jarima yozilmaydi" },
  OTHER: { label: "Boshqa ariza", dates: false, hint: "Otdel kadr ko'rib chiqadi" },
};
export const REQUEST_KINDS = Object.keys(REQUEST_KIND) as HrRequestKind[];

export const REQUEST_STATUS_LABEL: Record<HrRequestStatus, string> = { PENDING: "Ko'rib chiqilmoqda", APPROVED: "Tasdiqlandi", REJECTED: "Rad etildi", CANCELLED: "Bekor qilindi" };
export const REQUEST_STATUS_TONE: Record<HrRequestStatus, "warning" | "success" | "danger" | "info"> = { PENDING: "warning", APPROVED: "success", REJECTED: "danger", CANCELLED: "info" };
export const REQUEST_STATUS_BADGE: Record<HrRequestStatus, "amber" | "green" | "red" | "slate"> = { PENDING: "amber", APPROVED: "green", REJECTED: "red", CANCELLED: "slate" };

export const ADJ_KIND_LABEL: Record<PayAdjKind, string> = { BONUS: "Bonus", PENALTY: "Jarima" };
export const RULE_TRIGGER: Record<PayRuleTrigger, { label: string; kinds: PayAdjKind[]; perMinute: boolean; hint: string }> = {
  LATE: { label: "Kechikish", kinds: ["PENALTY"], perMinute: true, hint: "Har kechikkan kun uchun (yoki har daqiqa uchun); sababi tasdiqlangan kun hisoblanmaydi" },
  ABSENT: { label: "Sababsiz kelmaslik", kinds: ["PENALTY"], perMinute: false, hint: "Davomatda «Kelmadi» bo'lgan har kun uchun; sababi tasdiqlangan kun hisoblanmaydi" },
  EARLY_LEAVE: { label: "Erta ketish", kinds: ["PENALTY"], perMinute: true, hint: "Smena tugashidan oldin ketgan har kun (yoki daqiqa) uchun" },
  NO_LATE_MONTH: { label: "Oy davomida kechikishsiz", kinds: ["BONUS"], perMinute: false, hint: "Oyda bitta ham kechikish va sababsiz kelmaslik bo'lmasa" },
  FULL_MONTH: { label: "Oy normasini to'liq ishladi", kinds: ["BONUS"], perMinute: false, hint: "Grafikdagi barcha ish kunlarida kelgan bo'lsa" },
};

export const PAYROLL_KIND_LABEL: Record<PayrollKind, string> = { ADVANCE: "Avans", FINAL: "Oy yakuni", EXTRA: "Alohida to'lov" };
export const PAYROLL_STATUS_LABEL: Record<PayrollStatus, string> = { DRAFT: "Qoralama", SUBMITTED: "Tasdiqlanmagan", APPROVED: "Tasdiqlandi — to'lovga", PAID: "To'landi", CANCELLED: "Bekor qilindi" };
export const PAYROLL_STATUS_BADGE: Record<PayrollStatus, "slate" | "amber" | "blue" | "green" | "red"> = { DRAFT: "slate", SUBMITTED: "amber", APPROVED: "blue", PAID: "green", CANCELLED: "red" };
export const PAYROLL_STATUS_TONE: Record<PayrollStatus, "info" | "warning" | "brand" | "success" | "danger"> = { DRAFT: "info", SUBMITTED: "warning", APPROVED: "brand", PAID: "success", CANCELLED: "danger" };

// ───────────────────────── 2-faza: vazifalar, cheklistlar, KPI ─────────────────────────

export const TASK_STATUS_LABEL: Record<WorkTaskStatus, string> = { TODO: "Berildi", IN_PROGRESS: "Bajarilmoqda", REVIEW: "Tekshiruvda", DONE: "Qabul qilindi", CANCELLED: "Bekor qilindi" };
export const TASK_STATUS_TONE: Record<WorkTaskStatus, "info" | "brand" | "warning" | "success" | "danger"> = { TODO: "info", IN_PROGRESS: "brand", REVIEW: "warning", DONE: "success", CANCELLED: "danger" };
export const TASK_STATUS_BADGE: Record<WorkTaskStatus, "slate" | "blue" | "amber" | "green" | "red"> = { TODO: "slate", IN_PROGRESS: "blue", REVIEW: "amber", DONE: "green", CANCELLED: "red" };
export const TASK_COLUMNS: WorkTaskStatus[] = ["TODO", "IN_PROGRESS", "REVIEW", "DONE"];
export const PRIORITY_LABEL: Record<WorkTaskPriority, string> = { LOW: "Past", NORMAL: "Oddiy", HIGH: "Muhim", URGENT: "Shoshilinch" };
export const PRIORITY_BADGE: Record<WorkTaskPriority, "slate" | "blue" | "amber" | "red"> = { LOW: "slate", NORMAL: "blue", HIGH: "amber", URGENT: "red" };
export const PRIORITIES = Object.keys(PRIORITY_LABEL) as WorkTaskPriority[];

export const KPI_SOURCE: Record<KpiSource, { label: string; unit: string; hint: string }> = {
  MANUAL: { label: "Qo'lda", unit: "", hint: "Fakt — otdel kadr har oy kiritadi" },
  ATTENDANCE: { label: "Davomat", unit: "%", hint: "Kelgan kun / grafikdagi ish kuni" },
  TASKS: { label: "Vazifalar", unit: "%", hint: "Muddati shu oyda bo'lgan vazifalardan muddatida qabul qilingani" },
  CHECKLIST: { label: "Cheklistlar", unit: "%", hint: "Ish kunlaridagi cheklist bandlaridan bajarilgani" },
  SALES_M3: { label: "Sotuv hajmi", unit: "m³", hint: "Xodim kiritgan, shu oyda yetkazilgan zayavkalar" },
  PRODUCTION: { label: "Ishlab chiqarish", unit: "", hint: "Xodim brigadasi shu oyda bajargan hajm (topshiriqlar)" },
};
export const KPI_SOURCES = Object.keys(KPI_SOURCE) as KpiSource[];

// ───────────────────────── 3-faza: yollash, moslashuv, o'qitish ─────────────────────────

export const VACANCY_STATUS_LABEL: Record<VacancyStatus, string> = { OPEN: "Ochiq", PAUSED: "To'xtatilgan", CLOSED: "Yopilgan" };
export const VACANCY_STATUS_BADGE: Record<VacancyStatus, "green" | "amber" | "slate"> = { OPEN: "green", PAUSED: "amber", CLOSED: "slate" };
export const STAGE_LABEL: Record<CandidateStage, string> = { NEW: "Yangi", SCREEN: "Saralash", INTERVIEW: "Suhbat", OFFER: "Taklif", HIRED: "Qabul qilindi", REJECTED: "Rad etildi", RESERVE: "Zaxira" };
export const STAGE_TONE: Record<CandidateStage, "info" | "brand" | "warning" | "success" | "danger"> = { NEW: "info", SCREEN: "brand", INTERVIEW: "warning", OFFER: "warning", HIRED: "success", REJECTED: "danger", RESERVE: "info" };
export const STAGE_BADGE: Record<CandidateStage, "slate" | "blue" | "amber" | "violet" | "green" | "red"> = { NEW: "slate", SCREEN: "blue", INTERVIEW: "amber", OFFER: "violet", HIRED: "green", REJECTED: "red", RESERVE: "slate" };
/** Kanban ustunlari (qabul, rad va zaxira — alohida ro'yxatda). */
export const PIPELINE: CandidateStage[] = ["NEW", "SCREEN", "INTERVIEW", "OFFER"];
export const STAGES = Object.keys(STAGE_LABEL) as CandidateStage[];
export const CANDIDATE_SOURCES = ["OLX", "Telegram", "Instagram", "Tavsiya", "Sayt", "HeadHunter", "O'zi keldi", "Boshqa"];
export const INTERVIEW_RESULT_LABEL: Record<InterviewResult, string> = { PENDING: "Kutilmoqda", PASSED: "O'tdi", FAILED: "O'tmadi", NOSHOW: "Kelmadi" };
export const PROBATION_LABEL: Record<ProbationStatus, string> = { ACTIVE: "Sinov muddatida", PASSED: "Sinovdan o'tdi", EXTENDED: "Uzaytirildi", FAILED: "O'tmadi" };
export const PROBATION_BADGE: Record<ProbationStatus, "blue" | "green" | "amber" | "red"> = { ACTIVE: "blue", PASSED: "green", EXTENDED: "amber", FAILED: "red" };
export const ENROLL_STATUS_LABEL: Record<EnrollmentStatus, string> = { ASSIGNED: "Topshirilmagan", PASSED: "O'tdi", FAILED: "O'tmadi" };
export const ENROLL_STATUS_BADGE: Record<EnrollmentStatus, "amber" | "green" | "red"> = { ASSIGNED: "amber", PASSED: "green", FAILED: "red" };

/** «Qo'ng'iroqlar jurnali»: suhbat holati (tartibi — tanlovda shunday chiqadi). */
export const CALL_STATUS_LABEL: Record<HrCallStatus, string> = { WAITING: "Keladi", CAME: "Suhbatga keldi", NO_SHOW: "Kelmadi", NO_ANSWER: "Tel ko'tarmadi", HIRED: "Ishga olindi" };
export const CALL_STATUS_BADGE: Record<HrCallStatus, "amber" | "blue" | "red" | "slate" | "green"> = { WAITING: "amber", CAME: "blue", NO_SHOW: "red", NO_ANSWER: "slate", HIRED: "green" };
export const CALL_STATUSES = Object.keys(CALL_STATUS_LABEL) as HrCallStatus[];
