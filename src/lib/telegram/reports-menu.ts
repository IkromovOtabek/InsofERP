import { db } from "@/lib/db";
import { CATALOG, REPORTS, aiAnswer, aiReport, type Answer, type Report, type ReportType } from "@/lib/bi/ai";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/auth";
import { effectiveRole } from "@/lib/tenant";
import { hit } from "@/lib/rate-limit";
import { addDaysIso, todayIso } from "@/lib/crm/dates";
import type { Role } from "@/generated/prisma";
import { answerCallback, editMessage, sendChatAction, sendMessage, type InlineButton, type TgCallback } from "./api";

/**
 * Botdagi «Hisobotlar» menyusi (/hisobot): tugmalar bilan bo'lim va hisobot tanlanadi — AI'siz, tayyor hisob-kitoblardan
 * (`lib/bi/ai` — veb «Insof AI» bilan bir xil raqamlar, `lib/crm/call-report` — CRM qo'ng'iroqlar).
 * Ruxsat vebdagidek: tahlil — «Tahlil → Insof AI», CRM — Call-markaz (to'liq hisobot — crm.manage, aks holda o'z natijasi).
 *
 * Tugma ma'lumoti (callback_data, ≤ 64 bayt):
 *   m — menyu (shu xabarda), M — menyu (yangi xabar), g:<n> — tahlil guruhi, q:<kalit> — savol,
 *   r:<turi> — tayyor hisobot, c:<0|1> — CRM qo'ng'iroqlar (bugun / kecha)
 */

type MenuUser = { id: string; role: Role; perms: unknown };

const who = (u: MenuUser) => ({ role: effectiveRole(u.role), perms: parsePerms(u.perms) });
const biAccess = (u: MenuUser) => canDo(who(u), "bi-tahlil", "ai");
const crmAccess = (u: MenuUser) => canDo(who(u), "crm", "calls");
const crmFull = (u: MenuUser) => canDo(who(u), "crm", "manage");

const REPORT_LABEL: Record<ReportType, string> = { morning: "Ertalabki", evening: "Kun yakuni", weekly: "Haftalik", monthly: "Oylik", executive: "Rahbar uchun" };
/** «Tizim haqida» — hisobot emas, menyuda ko'rsatilmaydi */
const GROUPS = CATALOG.filter((g) => g.group !== "Tizim haqida");
const BACK: InlineButton[] = [{ text: "« Hisobotlar", data: "m" }];
const MORE: InlineButton[][] = [[{ text: "Boshqa hisobot", data: "M" }]];

function menu(u: MenuUser): { text: string; rows: InlineButton[][] } | null {
  const rows: InlineButton[][] = [];
  if (biAccess(u)) {
    rows.push([{ text: REPORT_LABEL.morning, data: "r:morning" }, { text: REPORT_LABEL.evening, data: "r:evening" }]);
    rows.push([{ text: REPORT_LABEL.weekly, data: "r:weekly" }, { text: REPORT_LABEL.monthly, data: "r:monthly" }, { text: REPORT_LABEL.executive, data: "r:executive" }]);
  }
  if (crmAccess(u)) rows.push([{ text: "CRM qo'ng'iroqlar: bugun", data: "c:0" }, { text: "kecha", data: "c:1" }]);
  if (biAccess(u)) {
    const g = GROUPS.map((x, i) => ({ text: x.group, data: `g:${i}` }));
    for (let i = 0; i < g.length; i += 2) rows.push(g.slice(i, i + 2));
  }
  if (!rows.length) return null;
  return { text: "*Hisobotlar*\nKerakli hisobotni tanlang — raqamlar ERP'dagi bilan bir xil.", rows };
}

const NO_ACCESS = "Sizning rolingizda hisobotlar yopiq. Ruxsat kerak bo'lsa direktordan «Tahlil → Insof AI» yoki CRM «Call-markaz» ruxsatini so'rang.";

/** /hisobot buyrug'i — menyuni yangi xabar bilan ko'rsatish */
export async function sendReportsMenu(chatId: number, u: MenuUser) {
  const m = menu(u);
  if (!m) { await sendMessage(chatId, NO_ACCESS); return; }
  await sendMessage(chatId, m.text, { inline: m.rows });
}

function reportText(r: Report): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  const parts = [`*${r.title}*\n_${r.sub}_`];
  for (const s of r.sections) if (s.lines.length) parts.push(`*${s.title}*\n${s.lines.map((l) => `• ${l}`).join("\n")}`);
  if (base && r.hrefs.length) parts.push(r.hrefs.map((h) => `[${h.label}](${base}${h.href})`).join(" · "));
  return parts.join("\n\n");
}

/** Tugma bosildi. `render` — bot.ts dagi Answer → Markdown (aylanma importsiz) */
export async function handleReportsCallback(cb: TgCallback, render: (a: Answer) => string): Promise<void> {
  const chatId = cb.message?.chat.id;
  const data = cb.data ?? "";
  if (typeof chatId !== "number" || cb.message?.chat.type !== "private") { await answerCallback(cb.id); return; }

  const account = await db.telegramAccount.findUnique({ where: { chatId: String(chatId) }, include: { user: true } });
  const u = account?.user;
  if (!account || account.isBlocked || !u || !u.isActive) { await answerCallback(cb.id, "Hisob ulanmagan yoki bloklangan — /start"); return; }
  if (!account.allowedAt) { await answerCallback(cb.id, "Botdan foydalanish uchun bot admini ruxsati kerak — /start"); return; }
  if (!hit(`tg-report:${u.id}`, 20, 60_000)) { await answerCallback(cb.id, "So'rovlar juda ko'p — birozdan keyin urinib ko'ring"); return; }

  if (data === "m" || data === "M") {
    const m = menu(u);
    await answerCallback(cb.id);
    if (!m) { await sendMessage(chatId, NO_ACCESS); return; }
    if (data === "m" && cb.message) await editMessage(chatId, cb.message.message_id, m.text, m.rows);
    else await sendMessage(chatId, m.text, { inline: m.rows });
    return;
  }

  const [kind, arg] = [data.slice(0, 1), data.slice(2)];

  if (kind === "g") {
    const g = GROUPS[Number(arg)];
    if (!g || !biAccess(u) || !cb.message) { await answerCallback(cb.id); return; }
    await answerCallback(cb.id);
    await editMessage(chatId, cb.message.message_id, `*${g.group}*\nSavolni tanlang:`, [...g.items.map((i) => [{ text: i.q, data: `q:${i.key}` }]), BACK]);
    return;
  }

  await answerCallback(cb.id, "Tayyorlanmoqda…");
  await sendChatAction(chatId);
  try {
    if (kind === "q") {
      const q = GROUPS.flatMap((g) => g.items).find((i) => i.key === arg);
      if (!q || !biAccess(u)) return;
      await sendMessage(chatId, `*${q.q}*\n\n${render(await aiAnswer(q.q, { period: "month" }))}`, { inline: MORE });
      return;
    }
    if (kind === "r") {
      const t = REPORTS.find((r) => r.key === arg)?.key;
      if (!t || !biAccess(u)) return;
      await sendMessage(chatId, reportText(await aiReport(t)), { inline: MORE });
      return;
    }
    if (kind === "c") {
      if (!crmAccess(u)) return;
      const day = arg === "1" ? addDaysIso(todayIso(), -1) : todayIso();
      const { buildCallReport, directorText, operatorText } = await import("@/lib/crm/call-report");
      // Qo'lda so'ralganda AI kun xulosasi chaqirilmaydi (har bosishda pulli so'rov bo'lmasin) — e'tirozlar ro'yxati chiqadi
      const r = await buildCallReport(day, { insight: false });
      const text = crmFull(u) ? directorText(r) : operatorText(r, u.id, []);
      const empty = r.total.in + r.total.out + r.total.missed === 0;
      await sendMessage(chatId, empty ? `${arg === "1" ? "Kecha" : "Bugun"} qo'ng'iroq bo'lmagan.` : text ?? `${arg === "1" ? "Kecha" : "Bugun"} sizning qo'ng'iroqlaringiz yo'q.`, { inline: MORE });
      return;
    }
  } catch (e) {
    console.error("[telegram][hisobot]", data, e);
    await sendMessage(chatId, "Hisobotni tayyorlashda xato bo'ldi — birozdan keyin qayta urinib ko'ring.", { inline: MORE });
  }
}
