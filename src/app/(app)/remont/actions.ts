"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAction, requireSession } from "@/lib/auth";
import { audit, auditMany } from "@/lib/audit";
import { db } from "@/lib/db";
import { parseForm, zOpt, zStr, type ActionState } from "@/lib/action";
import { matchKey, parseDate, str, valueMapper, type ValueMaps } from "@/lib/excel";
import { isoDate } from "@/lib/format";
import { assertExcelImport } from "@/lib/page-guard";
import { canDecide, dateToIso, returnReport, isoToDate, OPEN } from "@/lib/remont/core";
import { afterReturn, postTask, refreshPost } from "@/lib/remont/post";
import { parseServiceAccount, parseSheetId, sealSheetKey, syncSheet } from "@/lib/remont/sheets";
import { botUsername } from "@/lib/remont/tg";

const refresh = () => revalidatePath("/remont", "layout");

const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Sanani tanlang").refine((v) => { const d = isoToDate(v); return !Number.isNaN(d.getTime()) && dateToIso(d) === v && v >= "2020-01-01" && v < "2100-01-01"; }, "Sana noto'g'ri");
const taskSchema = z.object({
  date: zDay,
  line: zOpt.pipe(z.string().max(120, "Yo'nalish nomi juda uzun").nullable()),
  equipment: zStr("Uskunani yozing").pipe(z.string().max(200, "Uskuna nomi juda uzun")),
  title: zStr("Bajariladigan ishni yozing").pipe(z.string().max(500, "Ish matni 500 belgidan oshmasin")),
  assigneeId: zStr("Mas'ul xodimni tanlang"),
});
const activeEmployee = (id: string) => db.employee.count({ where: { id, isActive: true } });

export async function createTask(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("remont", "manage");
  const p = parseForm(taskSchema, fd);
  if ("error" in p) return p;
  if (!(await activeEmployee(p.data.assigneeId))) return { error: "Mas'ul xodim topilmadi yoki ishdan bo'shagan", field: "assigneeId" };
  const t = await db.repairTask.create({ data: { ...p.data, date: isoToDate(p.data.date), createdById: s.userId } });
  await audit(db, s.userId, "CREATE", "RepairTask", t.id, undefined, p.data);
  refresh();
  redirect(`/remont?oy=${p.data.date.slice(0, 7)}`);
}

export async function updateTask(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("remont", "manage");
  const p = parseForm(taskSchema.extend({ id: zStr() }), fd);
  if ("error" in p) return p;
  const { id, ...d } = p.data;
  const old = await db.repairTask.findUnique({ where: { id } });
  if (!old) return { error: "Vazifa topilmadi" };
  if (d.assigneeId !== old.assigneeId && !(await activeEmployee(d.assigneeId))) return { error: "Mas'ul xodim topilmadi yoki ishdan bo'shagan", field: "assigneeId" };
  const moved = dateToIso(old.date) !== d.date;
  const r = await db.repairTask.updateMany({
    where: { id, status: { in: OPEN } },
    // Boshqa kunga ko'chsa — o'sha kuni guruhga qaytadan yuboriladi
    data: { ...d, date: isoToDate(d.date), ...(moved ? { postedAt: null, tgChatId: null, tgMessageId: null } : null) },
  });
  if (!r.count) return { error: "Hisobot yuborilgan yoki yopilgan vazifa tahrirlanmaydi" };
  await audit(db, s.userId, "UPDATE", "RepairTask", id, { date: dateToIso(old.date), line: old.line, equipment: old.equipment, title: old.title, assigneeId: old.assigneeId }, d);
  if (!moved) await refreshPost(id);
  refresh();
  return { ok: true, note: "Saqlandi" };
}

export async function cancelTask(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("remont", "manage");
  const p = parseForm(z.object({ id: zStr(), reason: zStr("Bekor qilish sababini yozing").pipe(z.string().max(300, "Sabab juda uzun")) }), fd);
  if ("error" in p) return p;
  const r = await db.repairTask.updateMany({ where: { id: p.data.id, status: { in: OPEN } }, data: { status: "CANCELLED", cancelReason: p.data.reason } });
  if (!r.count) return { error: "Hisobot yuborilgan yoki yopilgan vazifa bekor qilinmaydi" };
  await audit(db, s.userId, "STATUS_CHANGE", "RepairTask", p.data.id, undefined, { status: "CANCELLED", sabab: p.data.reason });
  await refreshPost(p.data.id);
  refresh();
  return { ok: true, note: "Bekor qilindi" };
}

/** Guruhga qo'lda (qayta) yuborish: yangi xabar chiqadi, eskisi yangilanmay qoladi. */
export async function resendTask(id: string): Promise<ActionState> {
  await requireAction("remont", "manage");
  const st = await db.repairSettings.findUnique({ where: { id: "main" }, select: { groupChatId: true } });
  if (!st?.groupChatId) return { error: "Telegram guruh ulanmagan" };
  await db.repairTask.updateMany({ where: { id: String(id), status: { not: "CANCELLED" } }, data: { postedAt: null } });
  try { if (!(await postTask(String(id), st.groupChatId))) return { error: "Vazifa topilmadi yoki bekor qilingan" }; } catch (e) {
    console.error("[remont]", e instanceof Error ? e.message : e);
    return { error: "Telegram qabul qilmadi — bot guruhda ekanini tekshiring" };
  }
  refresh();
  return { ok: true };
}

/** Noto'g'ri hisobotni qaytarish — vazifa yana ochiladi. */
export async function sendBack(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("remont", "approve");
  const p = parseForm(z.object({ reportId: zStr(), note: zStr("Qaytarish sababini yozing") }), fd);
  if ("error" in p) return p;
  const [rep, emp] = await Promise.all([
    db.repairReport.findUnique({ where: { id: p.data.reportId }, select: { task: { select: { assigneeId: true } } } }),
    db.employee.findUnique({ where: { userId: s.userId }, select: { id: true } }),
  ]);
  if (!rep) return { error: "Hisobot topilmadi" };
  if (!canDecide({ role: s.role, perms: s.perms, employeeId: emp?.id ?? null }, rep.task.assigneeId)) return { error: "O'z hisobotingizni o'zingiz qaytara olmaysiz" };
  const r = await returnReport(p.data.reportId, s.userId, p.data.note);
  if ("error" in r) return r;
  await afterReturn(r.taskId);
  refresh();
  return { ok: true };
}

/** Excel'dan oylik reja. Bitta xato qator bo'lsa hech narsa yozilmaydi; bazada bor vazifa takrorlanmaydi. */
export async function importTasks(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireSession();
  assertExcelImport(s, "remont", "remont");
  await requireAction("remont", "manage");
  let rows: Record<string, unknown>[], maps: ValueMaps;
  try { rows = JSON.parse(String(fd.get("rows") ?? "[]")); maps = JSON.parse(String(fd.get("valueMaps") || "{}")); } catch { return { error: "Fayl o'qilmadi" }; }
  if (!Array.isArray(rows) || !rows.length) return { error: "Faylda qator yo'q" };
  if (rows.length > 2000) return { error: "Bir martada 2000 tagacha qator" };

  const staff = await db.employee.findMany({ where: { isActive: true }, select: { id: true, fullName: true } });
  const ids = new Set(staff.map((e) => e.id));
  const byName = new Map<string, string | null>(); // null — bir xil ismli ikki xodim
  for (const e of staff) { const k = matchKey(e.fullName); byName.set(k, byName.has(k) ? null : e.id); }
  const mapWho = valueMapper(maps, "assignee");

  const errors: string[] = [], data: { date: Date; line: string | null; equipment: string; title: string; assigneeId: string }[] = [];
  rows.forEach((r, i) => {
    const d = parseDate(r.date), who = str(r.assignee), picked = mapWho(who);
    const assigneeId = ids.has(picked) ? picked : byName.get(matchKey(picked));
    const equipment = str(r.equipment), title = str(r.title);
    const bad = !d ? "sana o'qilmadi" : !equipment ? "uskuna yo'q" : !title ? "ish yozilmagan" : equipment.length > 200 || title.length > 500 ? "matn juda uzun"
      : !assigneeId ? `xodim topilmadi: ${who || "bo'sh"}` : null;
    if (bad || !d || !assigneeId) { errors.push(`${i + 1}-qator — ${bad}`); return; }
    data.push({ date: isoToDate(isoDate(d)), line: str(r.line).slice(0, 120) || null, equipment, title, assigneeId });
  });
  if (errors.length) return { error: `${errors.slice(0, 5).join("; ")}${errors.length > 5 ? ` va yana ${errors.length - 5} ta` : ""}. Hech narsa yozilmadi.` };

  const key = (t: { date: Date; equipment: string; title: string; assigneeId: string }) => [dateToIso(t.date), matchKey(t.equipment), matchKey(t.title), t.assigneeId].join("|");
  const times = data.map((t) => t.date.getTime()).sort((a, b) => a - b);
  const out = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7402062)`; // ikki marta bosilgan import ketma-ket ishlasin
    const have = await tx.repairTask.findMany({ where: { date: { gte: new Date(times[0]), lte: new Date(times[times.length - 1]) }, status: { not: "CANCELLED" } }, select: { date: true, equipment: true, title: true, assigneeId: true } });
    const seen = new Set(have.map(key));
    const fresh = data.filter((t) => !seen.has(key(t))).sort((a, b) => a.date.getTime() - b.date.getTime());
    const made = await tx.repairTask.createManyAndReturn({ data: fresh.map((t) => ({ ...t, createdById: s.userId })), select: { id: true, no: true } });
    await auditMany(tx, s.userId, "CREATE", "RepairTask", made.map((m) => ({ id: m.id, after: { no: m.no, manba: "Excel" } })));
    return made.length;
  }, { timeout: 60_000 });
  refresh();
  const skipped = data.length - out;
  return { ok: true, note: `${out} ta vazifa qo'shildi`, ...(skipped ? { warn: `${skipped} ta qator avvaldan bor edi, takrorlanmadi` } : null) };
}

/* ───────────── Sozlama ───────────── */

/** Bir martalik ulanish havolasi. Yangi havola eski ulanishni uzmaydi — xodim yangi telefondan bosganda almashadi. */
export async function makeInvite(employeeId: string): Promise<ActionState & { link?: string }> {
  const s = await requireAction("remont", "manage");
  if (!(await activeEmployee(String(employeeId)))) return { error: "Xodim topilmadi" };
  const bot = await botUsername();
  if (!bot) return { error: "Remont boti ulanmagan (serverda REMONT_BOT_TOKEN yo'q yoki noto'g'ri)" };
  const inviteKey = randomBytes(18).toString("base64url");
  await db.repairContact.upsert({ where: { employeeId: String(employeeId) }, update: { inviteKey }, create: { employeeId: String(employeeId), inviteKey } });
  await audit(db, s.userId, "UPDATE", "RepairContact", String(employeeId), undefined, { havola: "yangi" });
  return { ok: true, link: `https://t.me/${bot}?start=remont_${inviteKey}` };
}

export async function unlinkContact(employeeId: string): Promise<ActionState> {
  const s = await requireAction("remont", "manage");
  const r = await db.repairContact.deleteMany({ where: { employeeId: String(employeeId) } });
  if (r.count) await audit(db, s.userId, "DELETE", "RepairContact", String(employeeId));
  refresh();
  return { ok: true };
}

export async function saveSheet(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("remont", "manage");
  const sheetId = parseSheetId(String(fd.get("sheet") ?? ""));
  if (!sheetId) return { error: "Google jadval havolasini to'liq qo'ying", field: "sheet" };
  const file = fd.get("key");
  let cred: { email: string; key: string } | null = null;
  if (file instanceof File && file.size) {
    cred = file.size < 20_000 ? parseServiceAccount(await file.text()) : null;
    if (!cred) return { error: "Bu xizmat hisobi fayli emas — Google Cloud'dan JSON kalitni yuklab oling", field: "key" };
  }
  const old = await db.repairSettings.findUnique({ where: { id: "main" } });
  if (!cred && !old?.sheetKey) return { error: "Xizmat hisobining JSON faylini tanlang", field: "key" };
  const data = { sheetId, ...(cred ? { sheetEmail: cred.email, sheetKey: sealSheetKey(cred.key) } : null), sheetSyncedAt: null, sheetError: null };
  await db.repairSettings.upsert({ where: { id: "main" }, update: data, create: data });
  await audit(db, s.userId, "UPDATE", "RepairSettings", "main", { sheetId: old?.sheetId, sheetEmail: old?.sheetEmail }, { sheetId, sheetEmail: cred?.email ?? old?.sheetEmail });
  const r = await syncSheet(new Date(), true);
  refresh();
  return r.ok ? { ok: true, note: "Jadval ulandi va to'ldirildi" } : { ok: true, warn: `Saqlandi, lekin jadvalga yozilmadi: ${r.error}` };
}

export async function syncNow(): Promise<ActionState> {
  await requireAction("remont", "manage");
  const r = await syncSheet(new Date(), true);
  refresh();
  return r.ok ? { ok: true } : { error: r.error };
}
