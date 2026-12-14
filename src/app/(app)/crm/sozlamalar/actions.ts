"use server";

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { parseForm, zStr, type ActionState } from "@/lib/action";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";

/** CRM sozlamalari (CRM_SPEC 3.5, 4.4, 4.5) — faqat menejer (crm.manage). Yozuvlar o'chirilmaydi, nofaol qilinadi. */

const KINDS = ["SOURCE", "CLIENT_TYPE", "PRODUCT", "CHANNEL", "TAG", "LOSS_REASON"] as const;
const on = z.string().optional().transform((v) => v === "on" || v === "1");
const zInt = (min: number, max: number, msg: string) => z.coerce.number({ message: msg }).int(msg).min(min, msg).max(max, msg);

const optionSchema = z.object({
  kind: z.enum(KINDS),
  label: zStr("Nomini yozing").pipe(z.string().max(120, "Nom juda uzun")),
  sort: zInt(0, 9999, "Tartib 0–9999").default(0),
  isActive: on,
});

/** CRM menejerimi (sessiya bo'yicha) — belgilar uchun «manage» yoki «tag_settings» yetadi */
async function canManage(): Promise<boolean> {
  const { getSession } = await import("@/lib/auth");
  const { canDo } = await import("@/lib/permissions");
  const s = await getSession();
  return !!s && canDo(s, "crm", "manage");
}

export async function saveOption(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  // Mijoz belgilari (bosqichlar) — alohida «Belgilarni sozlash» huquqi bilan ham; qolgan ro'yxatlar — CRM menejeri
  const isTag = fd.get("kind") === "TAG";
  const s = await requireAction("crm", isTag && !(await canManage()) ? "tag_settings" : "manage");
  const r = parseForm(optionSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const same = await db.crmOption.findFirst({ where: { kind: d.kind, label: { equals: d.label, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } });
  if (same) return { error: `«${d.label}» ro'yxatda bor` };
  if (id) {
    const before = await db.crmOption.findUnique({ where: { id } });
    if (!before || before.kind !== d.kind) return { error: "Topilmadi" };
    const after = await db.crmOption.update({ where: { id }, data: { label: d.label, sort: d.sort, isActive: d.isActive } });
    await audit(db, s.userId, "UPDATE", "CrmOption", id, before, after);
  } else {
    const row = await db.crmOption.create({ data: { kind: d.kind, label: d.label, sort: d.sort, isActive: true, code: `u_${randomBytes(4).toString("hex")}` } });
    await audit(db, s.userId, "CREATE", "CrmOption", row.id, undefined, row);
  }
  revalidatePath("/crm", "layout");
  return { ok: true, note: "Saqlandi" };
}

const resultSchema = z.object({
  label: zStr("Nomini yozing").pipe(z.string().max(120, "Nom juda uzun")),
  stage: zInt(1, 6, "Bosqich 1–6"),
  group: z.enum(["CONTINUE", "WAITING", "REFUSAL", "NO_ANSWER", "LOSS", "WIN"], { message: "Guruhni tanlang" }),
  nextRule: z.enum(["REQUIRED", "OPTIONAL", "NONE"], { message: "Sana qoidasini tanlang" }),
  defaultDays: z.string().optional().transform((v) => (v && v.trim() ? Number(v) : null)).pipe(z.number().int().min(0).max(365).nullable()),
  sort: zInt(0, 9999, "Tartib 0–9999").default(0),
  isActive: on,
});

export async function saveResult(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const r = parseForm(resultSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  if (d.group === "WIN" && d.stage !== 6) return { error: "«Yutuq» guruhi faqat 6-bosqich" };
  const same = await db.crmResult.findFirst({ where: { label: { equals: d.label, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } });
  if (same) return { error: `«${d.label}» natijasi bor` };
  const data = { label: d.label, stage: d.stage, group: d.group, nextRule: d.nextRule, defaultDays: d.nextRule === "NONE" ? null : d.defaultDays, sort: d.sort };
  if (id) {
    const before = await db.crmResult.findUnique({ where: { id } });
    if (!before) return { error: "Topilmadi" };
    const after = await db.crmResult.update({ where: { id }, data: { ...data, isActive: d.isActive } });
    await audit(db, s.userId, "UPDATE", "CrmResult", id, before, after);
  } else {
    const row = await db.crmResult.create({ data: { ...data, isActive: true, code: `u_${randomBytes(4).toString("hex")}` } });
    await audit(db, s.userId, "CREATE", "CrmResult", row.id, undefined, row);
  }
  revalidatePath("/crm", "layout");
  return { ok: true, note: "Saqlandi" };
}

const activitySchema = z.object({
  crmActiveDays: zInt(1, 365, "«Faol» chegarasi 1–365 kun"),
  crmColdDays: zInt(2, 3650, "«Sovib qoldi» chegarasi 2–3650 kun"),
  crmTaskStepMin: zInt(15, 30, "Vazifa oralig'i 15 yoki 30 daqiqa").refine((v) => v === 15 || v === 30, "Vazifa oralig'i 15 yoki 30 daqiqa"),
});

export async function saveActivity(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const r = parseForm(activitySchema, fd);
  if ("error" in r) return { error: r.error };
  if (r.data.crmColdDays <= r.data.crmActiveDays) return { error: "«Sovib qoldi» chegarasi «Faol»dan katta bo'lsin" };
  const before = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmActiveDays: true, crmColdDays: true, crmTaskStepMin: true } });
  await db.companySettings.upsert({ where: { id: "main" }, update: r.data, create: { id: "main", ...r.data } });
  await audit(db, s.userId, "UPDATE", "CompanySettings", "main", before, r.data);
  revalidatePath("/crm", "layout");
  return { ok: true, note: "Saqlandi" };
}

/** Telefoniya: xodim ↔ onlinePBX ichki raqami */
export async function saveExt(userId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const ext = String(fd.get("ext") ?? "").trim();
  if (ext && !/^\d{2,5}$/.test(ext)) return { error: "Ichki raqam 2–5 raqam" };
  const before = await db.user.findUnique({ where: { id: userId }, select: { pbxExt: true, fullName: true } });
  if (!before) return { error: "Xodim topilmadi" };
  // Bir raqam bir nechta xodimda bo'lishi mumkin (umumiy telefon): qo'ng'iroq egasi `lib/pbx/attribution.ts` bo'yicha aniqlanadi
  const shared = ext ? await db.user.findMany({ where: { pbxExt: ext, id: { not: userId } }, select: { fullName: true } }) : [];
  // Brauzer telefoni paroli: bo'sh qoldirilsa — eskisi saqlanadi; ichki raqam olib tashlansa — parol ham o'chadi. Qiymat auditga yozilmaydi
  const secret = String(fd.get("secret") ?? "");
  if (secret && (secret.length > 128 || /\s/.test(secret))) return { error: "Parol noto'g'ri (bo'sh joysiz, 128 belgigacha)" };
  if (secret && !ext) return { error: "Avval ichki raqamni yozing" };
  const { sealPbxSecret } = await import("@/lib/pbx/secret");
  await db.user.update({
    where: { id: userId },
    data: { pbxExt: ext || null, ...(!ext ? { pbxSecret: null } : secret ? { pbxSecret: sealPbxSecret(secret) } : {}) },
  });
  await audit(db, s.userId, "UPDATE", "UserPbxExt", userId, { pbxExt: before.pbxExt },
    { pbxExt: ext || null, xodim: before.fullName, ...(secret ? { parol: "yangilandi" } : !ext ? { parol: "o'chirildi" } : {}) });
  revalidatePath("/crm/sozlamalar");
  return { ok: true, note: shared.length ? `Saqlandi — ${ext} umumiy: ${shared.map((x) => x.fullName).join(", ")} bilan` : "Saqlandi" };
}

/** onlinePBX webhook manzili kaliti: yaratish yoki yangilash (eski manzil ishlamay qoladi) */
export async function rotatePbxHook(): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const { rotateHookKey } = await import("@/lib/pbx/live");
  await rotateHookKey();
  await audit(db, s.userId, "UPDATE", "PbxWebhook", "main", undefined, { rotated: true });
  revalidatePath("/crm/sozlamalar");
  return { ok: true, note: "Yangi manzil tayyor — onlinePBX kabinetiga qo'ying" };
}

/** AI qo'ng'iroq tahlili (`lib/crm/call-ai.ts`): yoqish/o'chirish, minimal gaplashuv, Telegram xabari */
const callAiSchema = z.object({
  crmAiEnabled: on,
  crmAiTelegram: on,
  crmLiveAi: on,
  crmLiveSubtitles: on,
  crmLivePrices: on,
  crmLiveTips: on,
  crmAiReport: on,
  crmAiReportHour: zInt(0, 23, "Hisobot soati 0–23"),
  crmAiMinTalkSec: zInt(5, 600, "Minimal gaplashuv 5–600 soniya"),
});

export async function saveCallAi(_p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const r = parseForm(callAiSchema, fd);
  if ("error" in r) return { error: r.error };
  const before = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmAiEnabled: true, crmAiTelegram: true, crmAiMinTalkSec: true, crmAiFrom: true, crmLiveAi: true, crmLiveSubtitles: true, crmLivePrices: true, crmLiveTips: true, crmAiReport: true, crmAiReportHour: true } });
  // Yoqilgan paytdan keyingi qo'ng'iroqlar tahlil qilinadi — eski tarix (xarajat) navbatga tushmaydi
  const data = { ...r.data, ...(r.data.crmAiEnabled && !before?.crmAiEnabled ? { crmAiFrom: new Date() } : {}) };
  await db.companySettings.upsert({ where: { id: "main" }, update: data, create: { id: "main", ...data } });
  await audit(db, s.userId, "UPDATE", "CompanySettings", "main", before, data);
  revalidatePath("/crm/sozlamalar");
  return { ok: true, note: r.data.crmAiEnabled ? "Saqlandi — bundan keyingi qo'ng'iroqlar tahlil qilinadi" : "Saqlandi" };
}

/** Kunlik qo'ng'iroqlar hisobotini hozir yuborish (bugungi kun; avtomatik kechki hisobotga ta'sir qilmaydi) */
export async function sendCallReportNow(): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const { sendCallReport } = await import("@/lib/crm/call-report");
  const r = await sendCallReport({ manual: true });
  await audit(db, s.userId, "CREATE", "CrmCallReport", "main", undefined, { sent: r.sent, planned: r.planned, calls: r.calls });
  if (r.skipped === "EMPTY") return { error: "Bugun qo'ng'iroq yo'q — hisobot yuborilmadi" };
  if (r.noBot) return { error: "Telegram bot ulanmagan (TELEGRAM_BOT_TOKEN)" };
  const d = r.diag;
  // Nega kimga ketmagani — aniq sabab
  const why: string[] = [];
  if (d && !d.directors) why.push("botga ulangan va ruxsatli direktor yo'q");
  if (d && !d.operators) why.push("bugun ichki raqamli operator qo'ng'iroq qilmagan (qo'ng'iroqlar xodimga bog'lanmagan)");
  if (d?.unlinked.length) why.push(`botga ulanmagan yoki bot admini ruxsat bermagan operator(lar): ${d.unlinked.slice(0, 5).join(", ")}${d.unlinked.length > 5 ? ` va yana ${d.unlinked.length - 5}` : ""}`);
  const hint = "Ulash: botda /start → «Telefon raqamimni yuborish» yoki Sozlamalar → Telegram bot → «Ulash kodi olish».";
  if (!r.planned) return { error: `Hisobot hech kimga ketmadi: ${why.join("; ") || "qabul qiluvchi topilmadi"}. ${hint}` };
  if (r.sent < r.planned) return { error: `Yuborildi: ${r.sent}/${r.planned} ta chatga — qolganlari botni bloklagan yoki /start bosmagan bo'lishi mumkin${why.length ? `. Yana: ${why.join("; ")}` : ""}` };
  return { ok: true, note: `Yuborildi: ${r.sent} ta chatga${why.length ? `. Diqqat: ${why.join("; ")}` : ""}` };
}

/** Qo'ng'iroqlar tarixini hozir olish (oxirgi 7 kun) */
export async function syncPbxNow(): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const { syncCalls } = await import("@/lib/pbx/sync");
  const { PbxError } = await import("@/lib/pbx/onlinepbx");
  try {
    const r = await syncCalls({ sinceUnix: Math.floor(Date.now() / 1000) - 7 * 86_400, userId: s.userId });
    revalidatePath("/crm", "layout");
    return { ok: true, note: `onlinePBX: ${r.fetched} ta qo'ng'iroq o'qildi, ${r.added} tasi yangi` };
  } catch (e) {
    return { error: e instanceof PbxError ? e.message : `Sinxron xatosi: ${e instanceof Error ? e.message : e}` };
  }
}

/* ───────────────────────── Voronkalar va bosqichlar (sdelkalar) ───────────────────────── */

const COLORS = ["slate", "blue", "violet", "amber", "green", "red"] as const;
const pipelineSchema = z.object({
  name: zStr("Voronka nomini yozing").pipe(z.string().max(80, "Nom juda uzun")),
  sort: zInt(0, 9999, "Tartib 0–9999").default(0),
  isActive: on,
});

/** Yangi voronka — standart bosqichlar bilan (Saralanmagan, Yangi, Muvaffaqiyatli, Rad etildi) */
export async function savePipeline(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const r = parseForm(pipelineSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  if (id) {
    const before = await db.crmPipeline.findUnique({ where: { id } });
    if (!before) return { error: "Topilmadi" };
    if (!d.isActive && before.isActive) {
      const open = await db.crmDeal.count({ where: { pipelineId: id, closedAt: null } });
      if (open) return { error: `Voronkada ${open} ta ochiq sdelka bor — avval ularni yoping yoki boshqa voronkaga o'tkazing` };
    }
    const after = await db.crmPipeline.update({ where: { id }, data: { name: d.name, sort: d.sort, isActive: d.isActive } });
    await audit(db, s.userId, "UPDATE", "CrmPipeline", id, before, after);
  } else {
    const row = await db.crmPipeline.create({
      data: {
        name: d.name, sort: d.sort,
        stages: { create: [
          { name: "Saralanmagan", kind: "UNSORTED", color: "slate", sort: 0 },
          { name: "Yangi", kind: "OPEN", color: "blue", sort: 10 },
          { name: "Muvaffaqiyatli", kind: "WON", color: "green", sort: 900 },
          { name: "Rad etildi", kind: "LOST", color: "red", sort: 910 },
        ] },
      },
    });
    await audit(db, s.userId, "CREATE", "CrmPipeline", row.id, undefined, row);
  }
  revalidatePath("/crm", "layout");
  return { ok: true, note: "Saqlandi" };
}

const stageSchema = z.object({
  pipelineId: zStr("Voronka topilmadi"),
  name: zStr("Bosqich nomini yozing").pipe(z.string().max(80, "Nom juda uzun")),
  color: z.enum(COLORS).default("slate"),
  sort: zInt(0, 899, "Tartib 0–899 (yopilgan bosqichlar doim oxirida)").default(50),
  isActive: on,
});

/** Bosqich: yangi — faqat ochiq (OPEN). Muvaffaqiyatli/Rad bosqichlari nofaol qilinmaydi, tartibi o'zgarmaydi. */
export async function saveStage(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("crm", "manage");
  const r = parseForm(stageSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  if (id) {
    const before = await db.crmStage.findUnique({ where: { id } });
    if (!before || before.pipelineId !== d.pipelineId) return { error: "Topilmadi" };
    const closed = before.kind === "WON" || before.kind === "LOST";
    if (!d.isActive && before.isActive) {
      if (closed) return { error: "Muvaffaqiyatli / Rad bosqichi nofaol qilinmaydi" };
      const n = await db.crmDeal.count({ where: { stageId: id } });
      if (n) return { error: `Bosqichda ${n} ta sdelka bor — avval ularni boshqa bosqichga o'tkazing` };
    }
    const after = await db.crmStage.update({ where: { id }, data: { name: d.name, color: d.color, sort: closed ? before.sort : d.sort, isActive: closed ? true : d.isActive } });
    await audit(db, s.userId, "UPDATE", "CrmStage", id, before, after);
  } else {
    const pipe = await db.crmPipeline.findUnique({ where: { id: d.pipelineId }, select: { id: true } });
    if (!pipe) return { error: "Voronka topilmadi" };
    const row = await db.crmStage.create({ data: { pipelineId: pipe.id, name: d.name, color: d.color, sort: d.sort, kind: "OPEN" } });
    await audit(db, s.userId, "CREATE", "CrmStage", row.id, undefined, row);
  }
  revalidatePath("/crm", "layout");
  return { ok: true, note: "Saqlandi" };
}
