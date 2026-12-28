/**
 * Zavod vaqti — Asia/Tashkent. Kod "bugun", "shu oy", `setHours(0,0,0,0)` va `datetime-local`
 * qiymatlarini server mahalliy vaqtida hisoblaydi. VPS UTC da bo'lsa kun chegarasi 05:00 ga siljib,
 * 00:00–05:00 dagi to'lov/zayavka kechagi kunga (1-sanada — o'tgan oyga) tushar, kiritilgan 10:00
 * esa 15:00 bo'lib saqlanardi. Serverda TZ berilmagan bo'lsa shu yerda o'rnatiladi (Node uni darhol qo'llaydi).
 * Alohida skriptlar (bot, eco:sync) uchun systemd/.env da ham `TZ=Asia/Tashkent` bo'lishi kerak.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.TZ) process.env.TZ = "Asia/Tashkent";

  // Test rejimi (INSOF_ENV=test): lokal test bazasi va real kalitsiz muhitdan boshqasida server ishlamasin.
  // `next dev` instrumentation xatosini faqat log qilib ishlashda davom etadi — shuning uchun exit.
  const { isTestMode, assertSafeTestEnv } = await import("./lib/test-mode");
  startWatchers(isTestMode());
  startSmmWatch(isTestMode());
  startReminderWatch(isTestMode());
  startAmoWatch(isTestMode());
  startPbxWatch(isTestMode());
  startNazoratWatch(isTestMode());
  startDataHealthWatch(isTestMode());
  startDataIssuesWatch(isTestMode());
  startStaffRatingWatch(isTestMode());
  startOneCWatch(isTestMode());
  startRemontWatch(isTestMode());
  startKameraWatch(isTestMode());
  if (!isTestMode()) return;
  try {
    assertSafeTestEnv();
    console.log("[test-mode] Test muhiti tekshiruvdan o'tdi.");
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}

/**
 * Davriy ishlar — korxona jarayonida (har korxona alohida `insof-erp@<slug>` va alohida baza):
 * GPS tekshiruvi har daqiqada (`lib/gps-watch.ts`; ikki jarayon bitta bazada — advisory lock).
 * Markaziy panelda (INSOF_MODE=control) va build paytida ishlamaydi. `GPS_WATCH=off` — o'chirish;
 * test rejimida sukut bo'yicha o'chiq (QA tekshiruvni o'zi chaqiradi), `GPS_WATCH=on` — yoqish.
 */
function startWatchers(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.GPS_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  void import("./lib/gps-watch").then((m) => m.startGpsWatch()).catch((e) => console.error("[gps-watch] ishga tushmadi", e));
}

/** SMM: rejalashtirilgan postlarni chiqarish va statistika (`lib/smm/watch.ts`). `SMM_WATCH=off` — o'chirish. */
function startSmmWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.SMM_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  // NEXT_RUNTIME build paytida literalga almashadi — edge yig'ilishida bu tarmoq (fs ishlatadigan modul) tushib qoladi
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/smm/watch").then((m) => m.startSmmWatch()).catch((e) => console.error("[smm-watch] ishga tushmadi", e));
  }
}

/**
 * Eslatmalar (`lib/reminders.ts`): muddati o'tib ham ko'rib chiqilmagan zayavka, ta'minot, so'rov — mas'ulga qayta xabar.
 * `REMINDERS=off` — o'chirish; test rejimida sukut bo'yicha o'chiq (`REMINDERS=on` — yoqish).
 */
function startReminderWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.REMINDERS ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/reminders").then((m) => m.startReminders()).catch((e) => console.error("[reminders] ishga tushmadi", e));
  }
}

/** onlinePBX qo'ng'iroqlari → CRM (`lib/pbx/watch.ts`): ONLINEPBX_DOMAIN/API_KEY bo'lmasa hech narsa qilmaydi. `ONLINEPBX_WATCH=off` — o'chirish. */
function startPbxWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.ONLINEPBX_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  if (!process.env.ONLINEPBX_DOMAIN || !process.env.ONLINEPBX_API_KEY) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/pbx/watch").then((m) => m.startPbxWatch()).catch((e) => console.error("[pbx-watch] ishga tushmadi", e));
  }
}

/** amoCRM sinxroni (`lib/amocrm/watch.ts`): ulanmagan korxonada hech narsa qilmaydi. `AMOCRM_WATCH=off` — o'chirish. */
function startAmoWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.AMOCRM_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/amocrm/watch").then((m) => m.startAmoWatch()).catch((e) => console.error("[amocrm-watch] ishga tushmadi", e));
  }
}

/**
 * Kunlik Nazorat (`lib/nazorat/watch.ts`): belgilangan soatda (sukut 19:00, Toshkent) direktorga va mas'ullarga Telegram hisobot.
 * `NAZORAT_WATCH=off` — o'chirish. Test rejimida va lokal dev'da (NODE_ENV ≠ production) sukut bo'yicha o'chiq —
 * dev bazadagi ulangan chatlarga haqiqiy xabar ketmasin (`NAZORAT_WATCH=on` — yoqish).
 */
function startNazoratWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.NAZORAT_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/nazorat/watch").then((m) => m.startNazoratWatch()).catch((e) => console.error("[nazorat] ishga tushmadi", e));
  }
}

/**
 * «Ma'lumot sog'ligi» tungi tekshiruvi (`lib/data-health-watch.ts`): ~02:00 (Toshkent), muammo bo'lsa direktorga Telegram.
 * `DATA_HEALTH_WATCH=off` — o'chirish. Test rejimida va lokal dev'da sukut bo'yicha o'chiq (`DATA_HEALTH_WATCH=on` — yoqish).
 */
function startDataHealthWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.DATA_HEALTH_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/data-health-watch").then((m) => m.startDataHealthWatch()).catch((e) => console.error("[data-health] ishga tushmadi", e));
  }
}

/**
 * Nazorat agenti (`lib/data-issues`): ~02:00 da hujjatlarni solishtiradi, 08:30 da mas'ullarga bitta jamlanma xabar.
 * `DATA_ISSUES_WATCH=off` — o'chirish. Test rejimida va lokal dev'da sukut bo'yicha o'chiq (`DATA_ISSUES_WATCH=on` — yoqish).
 */
function startDataIssuesWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.DATA_ISSUES_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/data-issues/watch").then((m) => m.startDataIssuesWatch()).catch((e) => console.error("[farqlar] ishga tushmadi", e));
  }
}

/**
 * Xodimlar bahosi (`lib/bi/staff.ts`): har soatda (07–22, Toshkent) AI agent xodimlarni baholaydi — Tahlil → Xodimlar.
 * `STAFF_RATING_WATCH=off` — o'chirish. Test rejimida va lokal dev'da sukut bo'yicha o'chiq (`STAFF_RATING_WATCH=on` — yoqish).
 */
function startStaffRatingWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.STAFF_RATING_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/bi/staff").then((m) => m.startStaffRatingWatch()).catch((e) => console.error("[staff-rating] ishga tushmadi", e));
  }
}

/** 1C navbati (`lib/onec/sync.ts`): bank operatsiyalari bilan solishtirish, tashqariga so'rov yo'q. `ONEC_WATCH=off` — o'chirish. */
function startOneCWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.ONEC_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || (test && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/onec/sync").then((m) => m.startOneCWatch()).catch((e) => console.error("[onec] ishga tushmadi", e));
  }
}

/**
 * Remont nazorati (`lib/remont/watch.ts`): har daqiqada — 08:00 vazifalar, 16:00 eslatma, 18:00 hisobot, oylik statistika, Google jadval.
 * `REMONT_WATCH=off` — o'chirish. Test rejimida va lokal dev'da sukut bo'yicha o'chiq (`REMONT_WATCH=on` — yoqish).
 */
function startRemontWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.REMONT_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/remont/watch").then((m) => m.startRemontWatch()).catch((e) => console.error("[remont] ishga tushmadi", e));
  }
}

/** Kameralar uzilishi haqida xabar (`lib/kamera/watch.ts`), har daqiqada. `KAMERA_WATCH=off` — o'chirish; test va lokal dev'da sukut bo'yicha o'chiq. */
function startKameraWatch(test: boolean) {
  if (process.env.INSOF_MODE === "control" || process.env.NEXT_PHASE === "phase-production-build") return;
  const flag = (process.env.KAMERA_WATCH ?? "").trim().toLowerCase();
  if (flag === "off" || ((test || process.env.NODE_ENV !== "production") && flag !== "on")) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./lib/kamera/watch").then((m) => m.startCameraWatch()).catch((e) => console.error("[kamera] ishga tushmadi", e));
  }
}
