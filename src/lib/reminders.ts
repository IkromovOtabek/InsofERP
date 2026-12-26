/**
 * Eslatmalar: muddati o'tib ham ko'rib chiqilmagan hujjat — mas'ul rolga qayta bildirishnoma.
 * Har bir hodisa birinchi marta o'z joyida bir martalik xabar beradi; u o'qilmay qolib ketsa, ish shu yerda
 * to'xtab qolardi. Bu yerda — «N soatdan beri kutmoqda» qoidalari (har biri: holat, muddat, kimga).
 *
 * Takrorlanmasligi: bir hujjat bo'yicha bir xil eslatma `REPEAT_H` soatda bir martadan ko'p ketmaydi
 * (Notification jadvalidagi oxirgi yozuv tekshiriladi). Tunda (21:00–08:00) yuborilmaydi.
 * Rejalashtiruvchi har 30 daqiqada (`startReminders`), korxona jarayonida; test rejimida o'chiq.
 * Bitta bazaga ikki jarayon ulangan bo'lsa (deploy paytida eski va yangi reliz, ikkinchi dev-server) ikkalasi
 * bir vaqtda «yuborilmagan» deb ko'rib, har mas'ulga ikkitadan xabar yozardi — shuning uchun advisory lock.
 */
import type { Role } from "@/generated/prisma";
import { madeWhere } from "@/lib/yard-month";
import { db } from "@/lib/db";
import { date, dateTime } from "@/lib/format";
import { notifyRoles, notifyUsers, type NotifyLink } from "@/lib/notify";
import { runRentReminders } from "@/lib/rent-tenant";
import { runLeaseExpiry } from "@/lib/rent-contract";
import { PAY_APPROVER_ROLES, PAY_SINCE, PRICER_ROLES, pendingApprovalWhere, unpricedWhere } from "@/lib/driver-trip-pay";
import { releaseDueRequests } from "@/lib/mechanic-requests";
import { pruneVisits } from "@/lib/visits";
import { pruneApiLogs } from "@/lib/api/gate";
import { isLogiRequest } from "@/lib/logistics-finance";
import { moduleOffNow } from "@/lib/tenant";
import { isWorkDay, workCalendar } from "@/lib/work-calendar";
import { dayUtc } from "@/lib/davomat";
import { escapeMd, sendTextToUsers } from "@/lib/telegram/notify";
import { OPEN_ORDER_DAYS } from "@/lib/order-open";
import { dueRestOrders, runAutoCarry } from "@/lib/order-rest";

const H = 3_600_000;
const REPEAT_H = 12;
const LOCK_KEY = 7_402_032;

/** `tg` — ilova bildirishnomasidan tashqari mas'ullarning Telegram chatiga ham (bot ulangan bo'lsa). */
type Due = { id: string; link: NotifyLink; title: string; body: string; roles?: Role[]; users?: string[]; tg?: boolean };
type Rule = { type: string; find: (now: Date) => Promise<Due[]> };

const ago = (now: Date, hours: number) => new Date(now.getTime() - hours * H);
const hrs = (from: Date, now: Date) => Math.max(1, Math.round((now.getTime() - from.getTime()) / H));
const pad2 = (n: number) => String(n).padStart(2, "0");
const localIso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const ddmm = (d: Date) => `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;

const RULES: Rule[] = [
  {
    // Sotuv CRM vazifasi: muddatiga 30 daqiqa qolganda (yoki o'tib ketgan, hali eslatilmagan) — mas'ulga, Telegram bilan.
    // Har vazifaga bir marta (`remindedAt`); muddati keyin o'zgarsa (yangi vazifa) — yana.
    type: "REMIND_CRM_TASK",
    find: async (now) => {
      const rows = await db.crmTask.findMany({
        where: { doneAt: null, cancelledAt: null, remindedAt: null, dueAt: { lte: new Date(now.getTime() + 30 * 60_000) } },
        take: 100, select: { id: true, kind: true, text: true, dueAt: true, assigneeId: true, customer: { select: { id: true, name: true } } },
      });
      if (rows.length) await db.crmTask.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { remindedAt: now } });
      const hm = (d: Date) => { const t = new Date(d.getTime() + 5 * H); return `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`; };
      return rows.map((r) => ({
        id: r.id, link: { key: "crm-client", id: r.customer.id }, users: [r.assigneeId], tg: true,
        title: r.dueAt < now ? "Vazifa muddati o'tdi" : `Vazifa ${hm(r.dueAt)} da`,
        body: `${r.customer.name} — ${r.text}`,
      }));
    },
  },
  {
    // Ertalab (12:00 gacha): kecha ishlab chiqarish qayd etilmagan — sex hisoboti («Qayd etish») yo'q yoki ochiq topshirig'i
    // bor brigada kecha bitta ham mahsulot qayd qilmagan. Dam olish kuni o'tkaziladi. Kuniga bitta (id — sana).
    type: "REMIND_PRODUCTION_UNRECORDED",
    find: async (now) => {
      if (now.getHours() >= 12) return [];
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      if (!isWorkDay(await workCalendar(), y)) return [];
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const iso = localIso(y);
      const [report, tasks, outputs] = await Promise.all([
        db.productionReport.count({ where: { date: dayUtc(iso) } }),
        db.brigadeTask.findMany({
          where: { status: { in: ["NEW", "IN_PROGRESS"] }, createdAt: { lt: to }, brigade: { isActive: true } },
          select: { brigadeId: true, brigade: { select: { name: true } } },
        }),
        db.stockMove.findMany({
          where: { AND: [madeWhere()], date: { gte: y, lt: to }, product: { unit: { not: "m3" } } },
          select: { brigadeId: true, ownerBrigadeId: true },
        }),
      ]);
      const made = new Set(outputs.flatMap((m) => [m.brigadeId, m.ownerBrigadeId]).filter(Boolean));
      const idle = [...new Map(tasks.filter((t) => !made.has(t.brigadeId)).map((t) => [t.brigadeId, t.brigade.name])).values()];
      if (report && !idle.length) return [];
      const lines = [
        !report && `Sex hisoboti «Qayd etish» qilinmagan.`,
        idle.length && `Ochiq topshirig'i bor, lekin chiqishi qayd qilinmagan brigadalar: ${idle.slice(0, 10).join(", ")}${idle.length > 10 ? ` va yana ${idle.length - 10} ta` : ""}.`,
      ].filter(Boolean);
      return [{
        // `id` = link.id — takror tekshiruvi shu bilan (kuniga bitta)
        id: `prod-${iso}`, link: { key: "prod-day", id: `prod-${iso}` }, roles: ["SUPERVISOR", "PRODUCTION"], tg: true,
        title: `Kecha (${ddmm(y)}) ishlab chiqarish qayd etilmagan`,
        body: `${lines.join(" ")} Kun yopilmagan — sotuv va ombor hisobi noto'g'ri chiqadi.`,
      }];
    },
  },
  {
    // Kunlik: 7 kundan ortiq ochiq mijoz zayavkalari — dispetcher/logistika yopsin (yetkazilganicha yoki bekor)
    type: "REMIND_ORDER_OPEN_LONG",
    find: async (now) => {
      // Kuniga bir marta, ish vaqtida: id kunga bog'langan, takror oynasi esa `REPEAT_H` (12 soat) — oynasiz 00:xx va 12:xx da
      // ikki marta ketardi. 09:00–20:00 da birinchi aylanish yuboradi, 12 soatdan keyingisi (21:00+) oynadan tashqarida
      if (now.getHours() < 9 || now.getHours() >= 20) return [];
      const where = { kind: "SALE" as const, status: { in: ["DRAFT", "BLOCKED", "CONFIRMED", "IN_PRODUCTION"] as ("DRAFT" | "BLOCKED" | "CONFIRMED" | "IN_PRODUCTION")[] }, date: { lt: ago(now, OPEN_ORDER_DAYS * 24) } };
      const [n, list] = await Promise.all([
        db.order.count({ where }),
        db.order.findMany({ where, orderBy: { date: "asc" }, take: 8, select: { date: true, customer: { select: { name: true } } } }),
      ]);
      if (!n) return [];
      const days = (d: Date) => Math.floor((now.getTime() - d.getTime()) / (24 * H));
      return [{
        id: `ochiq-${localIso(now)}`, link: { key: "orders-open", id: `ochiq-${localIso(now)}` }, roles: ["LOGISTICS", "DISPATCHER", "SALES"], tg: true,
        title: `${OPEN_ORDER_DAYS} kundan ortiq ochiq zayavkalar: ${n} ta`,
        body: `${list.map((o) => `${o.customer?.name ?? "Zayavka"} (${date(o.date)}) — ${days(o.date)} kun`).join("; ")}${n > list.length ? ` va yana ${n - list.length} ta` : ""}. Zayavkalar → «${OPEN_ORDER_DAYS} kundan ortiq ochiq»: yetkazilganini yoping, bekorini bekor qiling.`,
      }];
    },
  },
  {
    // Kun oxiri: sanasi bugun yoki o'tgan, qisman jo'natilgan, qoldig'i hal qilinmagan zayavkalar (doimiy mijozlar avto ko'chadi)
    type: "REMIND_ORDER_REST",
    find: async (now) => {
      if (now.getHours() < 17 || now.getHours() >= 20) return [];
      const due = (await dueRestOrders(now, { customer: { autoCarryRest: false } })).filter((o) => o.shippedAny);
      if (!due.length) return [];
      const id = `qoldiq-${localIso(now)}`;
      return [{
        id, link: { key: "orders-rest", id }, roles: ["LOGISTICS", "SALES"], tg: true,
        title: `Qoldig'i hal qilinmagan zayavkalar: ${due.length} ta`,
        body: `${due.slice(0, 8).map((o) => `${o.customer} (${date(o.deliveryDate)}) — ${o.restText}`).join("; ")}${due.length > 8 ? ` va yana ${due.length - 8} ta` : ""}. «Qoldiq» tugmasi: boshqa kunga, boshqa zayavkaga yoki bekor qilish.`,
      }];
    },
  },
  {
    // «Propushenniy»: yetkazilgan, lekin dispetcher narx qo'ymagan reyslar — bitta umumiy eslatma, hal bo'lmaguncha takrorlanadi
    type: "REMIND_TRIP_UNPRICED",
    find: async (now) => {
      const where = { ...unpricedWhere(), deliveredAt: { gte: PAY_SINCE, lt: ago(now, 2) } };
      const [n, oldest] = await Promise.all([
        db.trip.count({ where }),
        db.trip.findFirst({ where, orderBy: { deliveredAt: "asc" }, select: { id: true, deliveredAt: true } }),
      ]);
      if (!n || !oldest) return [];
      return [{ id: oldest.id, link: { key: "trip-pay", id: oldest.id }, roles: PRICER_ROLES, title: `Narx belgilanmagan reyslar: ${n} ta`, body: `Eng eskisi ${hrs(oldest.deliveredAt!, now)} soatdan beri kutmoqda — narx qo'yilmaguncha haydovchi tabeli va oyligiga tushmaydi` }];
    },
  },
  {
    // Narxlangan, lekin ish boshqaruvchi tasdiqlamagan reys haqi — oylikka ham, kassaga ham o'tmaydi
    type: "REMIND_TRIP_PAY_APPROVE",
    find: async (now) => {
      const where = { ...pendingApprovalWhere(), pricedAt: { lt: ago(now, 4) } };
      const [n, oldest] = await Promise.all([
        db.trip.count({ where }),
        db.trip.findFirst({ where, orderBy: { pricedAt: "asc" }, select: { id: true, pricedAt: true } }),
      ]);
      if (!n || !oldest) return [];
      return [{ id: oldest.id, link: { key: "trip-pay", id: oldest.id }, roles: PAY_APPROVER_ROLES, title: `Reys haqi tasdig'i kutilmoqda: ${n} ta`, body: `Eng eskisi ${hrs(oldest.pricedAt!, now)} soatdan beri — Haydovchilar tabeli → «Oylik hisoblash» da tasdiqlang (naqd — kassaga, oylik — vedomostga o'tadi)` }];
    },
  },
  {
    type: "REMIND_ORDER_DRAFT",
    find: async (now) => (await db.order.findMany({
      where: { status: "DRAFT", kind: "SALE", createdAt: { lt: ago(now, 2) } }, take: 50,
      select: { id: true, createdAt: true, customer: { select: { name: true } } },
    })).map((o) => ({ id: o.id, link: { key: "orders", id: o.id }, roles: ["SALES"] as Role[], title: "Qabul qilinmagan zayavka", body: `${o.customer?.name ?? ""} · ${hrs(o.createdAt, now)} soatdan beri qoralamada` })),
  },
  {
    type: "REMIND_ORDER_BLOCKED",
    find: async (now) => (await db.order.findMany({
      where: { status: "BLOCKED", updatedAt: { lt: ago(now, 4) } }, take: 50,
      select: { id: true, updatedAt: true, customer: { select: { name: true } } },
    })).map((o) => ({ id: o.id, link: { key: "orders", id: o.id }, roles: ["DIRECTOR"], title: "Bloklangan zayavka kutmoqda", body: `${o.customer?.name ?? ""} · ${hrs(o.updatedAt, now)} soatdan beri direktor qarorini kutmoqda` })),
  },
  {
    // Tasdiqlangan, yetkazish kuni ertaga yoki o'tgan, lekin bitta ham reys yo'q
    type: "REMIND_ORDER_NO_TRIP",
    find: async (now) => {
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
      return (await db.order.findMany({
        where: { kind: "SALE", status: { in: ["CONFIRMED", "IN_PRODUCTION"] }, deliveryDate: { lt: tomorrow }, trips: { none: {} } }, take: 50,
        select: { id: true, deliveryDate: true, customer: { select: { name: true } } },
      })).map((o) => ({ id: o.id, link: { key: "orders", id: o.id }, roles: ["LOGISTICS"], title: "Reys rejalashtirilmagan", body: `${o.customer?.name ?? ""} · yetkazish ${o.deliveryDate.toLocaleDateString("ru-RU")}` }));
    },
  },
  {
    type: "REMIND_ORDER_NO_INVOICE",
    find: async (now) => (await db.order.findMany({
      where: { kind: "SALE", status: "DELIVERED", updatedAt: { lt: ago(now, 24) }, invoices: { none: { status: { not: "CANCELLED" } } } }, take: 50,
      select: { id: true, customer: { select: { name: true } } },
    })).map((o) => ({ id: o.id, link: { key: "orders", id: o.id }, roles: ["ACCOUNTING"], title: "Schyot yozilmagan", body: `${o.customer?.name ?? ""} · yetkazilgan, lekin schyot yo'q` })),
  },
  {
    type: "REMIND_SUPPLY",
    find: async (now) => (await db.supplyRequest.findMany({
      where: { status: { in: ["NEW", "PRICED", "APPROVED"] }, updatedAt: { lt: ago(now, 24) } }, take: 50,
      select: { id: true, docNo: true, status: true, updatedAt: true },
    })).map((r) => {
      const who: Record<string, { roles: Role[]; what: string }> = {
        NEW: { roles: ["PROCUREMENT", "WAREHOUSE"], what: "narx qo'yilmagan" },
        PRICED: { roles: ["SALES"], what: "tasdiqlanmagan" },
        APPROVED: { roles: ["FINANCE", "ACCOUNTING", "CASHIER"], what: "pul ajratilmagan" },
      };
      const w = who[r.status]!;
      return { id: r.id, link: { key: "supply", id: r.id }, roles: w.roles, title: `Ta'minot kutmoqda — ${r.docNo}`, body: `${hrs(r.updatedAt, now)} soatdan beri ${w.what}` };
    }),
  },
  {
    type: "REMIND_MECHANIC",
    find: async (now) => (await db.mechanicRequest.findMany({
      where: { OR: [{ status: "NEW", createdAt: { lt: ago(now, 4) } }, { status: "APPROVED", decidedAt: { lt: ago(now, 4) } }] }, take: 50,
      select: { id: true, docNo: true, status: true, createdAt: true, decidedAt: true, target: true, problem: true, tripId: true },
    })).map((r) => ({
      // Logistika so'rovi pulini ish boshqaruvchi beradi (`lib/logistics-finance.ts`), zavodnikini — kassa
      id: r.id, link: { key: "kirim", id: r.id }, roles: (r.status === "NEW" || isLogiRequest(r) ? ["SUPERVISOR"] : ["CASHIER"]) as Role[],
      title: `Mexanik so'rovi kutmoqda — ${dateTime(r.createdAt)}`, body: `${hrs(r.decidedAt ?? r.createdAt, now)} soatdan beri ${r.status === "NEW" ? "tasdiqlanmagan" : "pul berilmagan"}`,
    })),
  },
  {
    type: "REMIND_LEAD",
    // Sayt arizalari platformada o'chirilgan bo'lsa — eslatma yo'q (sahifa yopiq)
    find: async (now) => (await moduleOffNow("leads")) ? [] : (await db.lead.findMany({
      where: { status: "NEW", createdAt: { lt: ago(now, 2) } }, take: 50, select: { id: true, name: true, createdAt: true },
    })).map((l) => ({ id: l.id, link: { key: "leads", id: l.id }, roles: ["SALES"], title: "Javobsiz ariza", body: `${l.name} · ${hrs(l.createdAt, now)} soatdan beri bog'lanilmagan` })),
  },
  {
    // Xodim arizasi (ta'til, kasallik, avans) — otdel kadr 24 soatda ko'rib chiqmagan bo'lsa
    type: "REMIND_HR_REQUEST",
    find: async (now) => (await db.hrRequest.findMany({
      where: { status: "PENDING", createdAt: { lt: ago(now, 24) } }, take: 50,
      select: { id: true, docNo: true, createdAt: true, employee: { select: { fullName: true } } },
    })).map((r) => ({ id: r.id, link: { key: "arizalar", id: r.id }, roles: ["HR"] as Role[], title: `Ariza kutmoqda — ${r.docNo}`, body: `${r.employee.fullName} · ${hrs(r.createdAt, now)} soatdan beri ko'rib chiqilmagan` })),
  },
  {
    // Ish haqi: direktor tasdig'i va kassa to'lovi kutilayotgan vedomostlar
    type: "REMIND_PAYROLL",
    find: async (now) => (await db.payrollRun.findMany({
      where: { OR: [{ status: "SUBMITTED", submittedAt: { lt: ago(now, 12) } }, { status: "APPROVED", approvedAt: { lt: ago(now, 24) } }] }, take: 20,
      select: { id: true, docNo: true, status: true, submittedAt: true, approvedAt: true },
    })).map((r) => ({
      id: r.id, link: { key: "ish-haqi", id: r.id }, roles: (r.status === "SUBMITTED" ? ["DIRECTOR"] : ["CASHIER"]) as Role[],
      title: `Ish haqi kutmoqda — ${r.docNo}`, body: `${hrs((r.status === "SUBMITTED" ? r.submittedAt : r.approvedAt) ?? now, now)} soatdan beri ${r.status === "SUBMITTED" ? "tasdiqlanmagan" : "to'lanmagan"}`,
    })),
  },
  {
    // Vazifalar: muddati o'tgan — bajaruvchiga; tekshiruvda 24 soat qolgan — beruvchiga
    type: "REMIND_WORK_TASK",
    find: async (now) => {
      const today0 = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      const [late, review] = await Promise.all([
        db.workTask.findMany({ where: { status: { in: ["TODO", "IN_PROGRESS"] }, dueDate: { lt: today0 } }, take: 50, select: { id: true, docNo: true, title: true, assignee: { select: { userId: true } } } }),
        db.workTask.findMany({ where: { status: "REVIEW", doneAt: { lt: ago(now, 24) } }, take: 50, select: { id: true, docNo: true, title: true, createdById: true } }),
      ]);
      return [
        ...late.filter((t) => t.assignee.userId).map((t) => ({ id: t.id, link: { key: "vazifalarim", id: t.id }, users: [t.assignee.userId!], title: `Muddati o'tgan vazifa — ${t.docNo}`, body: t.title })),
        ...review.map((t) => ({ id: t.id, link: { key: "vazifalarim", id: t.id }, users: [t.createdById], title: `Vazifa tekshiruvni kutmoqda — ${t.docNo}`, body: t.title })),
      ];
    },
  },
  {
    // Sinov muddati 7 kun ichida tugaydi (yoki o'tib ketgan) — natijani otdel kadr qayd etsin
    type: "REMIND_PROBATION",
    find: async (now) => (await db.onboardingPlan.findMany({
      where: { status: { in: ["ACTIVE", "EXTENDED"] }, probationEnd: { lte: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 7)) } }, take: 50,
      select: { id: true, employeeId: true, probationEnd: true, employee: { select: { fullName: true } } },
    })).map((p) => ({ id: p.id, link: { key: "employees", id: p.employeeId }, roles: ["HR"] as Role[], title: `Sinov muddati tugaydi — ${p.employee.fullName}`, body: `${p.probationEnd!.toISOString().slice(0, 10)} · natijani qayd eting (o'tdi / uzaytirish / o'tmadi)` })),
  },
  {
    // Majburiy kurs muddati o'tgan, hali topshirilmagan — xodimga
    type: "REMIND_COURSE",
    find: async (now) => (await db.courseEnrollment.findMany({
      where: { status: { not: "PASSED" }, dueDate: { lt: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) }, course: { isActive: true } }, take: 50,
      select: { id: true, courseId: true, course: { select: { title: true } }, employee: { select: { userId: true } } },
    })).filter((e) => e.employee.userId).map((e) => ({ id: e.id, link: { key: "kurslarim", id: e.courseId }, users: [e.employee.userId!], title: "Kurs muddati o'tdi", body: `${e.course.title} — testni topshiring` })),
  },
  {
    type: "REMIND_SMM",
    find: async (now) => [
      ...(await db.marketingContent.findMany({
        where: { approval: "PENDING", status: { notIn: ["CANCELLED", "PUBLISHED"] }, updatedAt: { lt: ago(now, 12) } }, take: 20, select: { id: true, title: true, updatedAt: true },
      })).map((c) => ({ id: c.id, link: { key: "smm", id: c.id }, roles: ["DIRECTOR"] as Role[], title: "Post tasdiqlashni kutmoqda", body: `${c.title} · ${hrs(c.updatedAt, now)} soatdan beri` })),
      ...(await db.smmBoost.findMany({
        where: { status: "PENDING_APPROVAL", createdAt: { lt: ago(now, 12) } }, take: 20, select: { id: true, createdAt: true, content: { select: { title: true } } },
      })).map((b) => ({ id: b.id, link: { key: "boost", id: b.id }, roles: ["DIRECTOR"] as Role[], title: "Target so'rovi kutmoqda", body: `${b.content.title} · ${hrs(b.createdAt, now)} soatdan beri` })),
    ],
  },
];

/** Bitta aylanish: qoidalar bo'yicha topilganlarga (oxirgi `REPEAT_H` soatda eslatilmaganlarga) xabar */
/**
 * Bitta tekshiruv. Boshqa jarayon (yoki shu jarayondagi parallel chaqiruv) hozir ishlayotgan bo'lsa — 0:
 * u tugagach keyingi tekshiruv yozilgan eslatmalarni ko'rib, takrorlamaydi.
 */
export async function runReminders(now = new Date()): Promise<number> {
  const h = now.getHours();
  if (h < 8 || h >= 21) return 0;
  return db.$transaction(async (tx) => {
    const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}) AS ok`;
    return ok ? sendDue(now) : 0;
  }, { timeout: 10 * 60_000, maxWait: 10_000 });
}

async function sendDue(now: Date): Promise<number> {
  let sent = 0;
  for (const rule of RULES) {
    let due: Due[];
    try { due = await rule.find(now); } catch (e) { console.error("[reminders]", rule.type, e instanceof Error ? e.message : e); continue; }
    if (!due.length) continue;
    // Shu turdagi yaqinda yuborilgan eslatmalar (link JSON ichida id) — takrorlanmasin
    const recent = await db.notification.findMany({
      where: { type: rule.type, createdAt: { gt: ago(now, REPEAT_H) } }, select: { link: true },
    });
    const seen = new Set(recent.map((r) => (r.link as { id?: string } | null)?.id).filter(Boolean));
    for (const d of due) {
      if (seen.has(d.id)) continue;
      const n = { type: rule.type, title: d.title, body: d.body, link: d.link };
      if (d.roles?.length) await notifyRoles(d.roles, n);
      if (d.users?.length) await notifyUsers(d.users, n);
      if (d.tg) {
        const byRole = d.roles?.length ? await db.user.findMany({ where: { role: { in: d.roles }, isActive: true }, select: { id: true } }) : [];
        await sendTextToUsers([...byRole.map((u) => u.id), ...(d.users ?? [])], `*${escapeMd(d.title)}*\n${escapeMd(d.body)}`).catch((e) => console.error("[reminders] telegram", e));
      }
      seen.add(d.id);
      sent++;
    }
  }
  // Doimiy mijozlar qoldig'i kun oxirida keyingi ish kuniga (`lib/order-rest.ts`)
  try { sent += await runAutoCarry(now); } catch (e) { console.error("[reminders] qoldiq", e instanceof Error ? e.message : e); }
  // Muddatli usta puli: muddat kelganlari tasdiqqa o'tadi, «… ga remont puli berish vaqti keldi» — `lib/mechanic-requests.ts`
  try { sent += await releaseDueRequests(now); } catch (e) { console.error("[reminders] usta puli", e instanceof Error ? e.message : e); }
  // Arenda: oyning belgilangan sanasidan qarzdor ijarachilarga Telegram eslatma (oyda bir marta) — `lib/rent-tenant.ts`
  try { sent += await runRentReminders(now); } catch (e) { console.error("[reminders] arenda", e instanceof Error ? e.message : e); }
  // Arenda: ijara shartnomasi muddati tugashiga 30 / 7 kun qolganda va tugaganda — sekretarga (`lib/rent-contract.ts`)
  try { await runLeaseExpiry(); } catch (e) { console.error("[reminders] arenda shartnoma", e instanceof Error ? e.message : e); }
  // Tashriflar jurnali: `VISIT_KEEP_DAYS` dan eski yozuvlar (`lib/visits.ts`)
  try { await pruneVisits(now); } catch (e) { console.error("[reminders] tashriflar", e instanceof Error ? e.message : e); }
  try { await pruneApiLogs(now); } catch (e) { console.error("[reminders] API jurnali", e instanceof Error ? e.message : e); }
  return sent;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function startReminders(intervalMs = 30 * 60_000) {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    runReminders().catch((e) => console.error("[reminders]", e)).finally(() => { running = false; });
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 5 * 60_000).unref?.();
}
