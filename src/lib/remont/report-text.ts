import { dateRu } from "@/lib/format";
import { escapeMd } from "@/lib/telegram/notify";
import type { RepairStats, Stat, TaskFull } from "./core";

/** Bot hisobotlari matni (Telegram Markdown). */
export const statsText = (s: Stat) => [
  `Jami vazifa: ${s.total}${s.extra ? ` (shundan qo'shimcha ish: ${s.extra})` : ""}`,
  `✅ Bajarildi: ${s.done}`,
  `🕓 Tasdiq kutilmoqda: ${s.review}`,
  `⏳ Jarayonda: ${s.progress}`,
  `❌ Bajarilmadi: ${s.failed}`,
  s.planned ? `▫️ Hisobot yo'q: ${s.planned}` : "",
  s.overdue ? `⚠️ Muddati o'tgan: ${s.overdue}` : "",
  `Bajarilish: ${s.pct ?? 0}%`,
].filter(Boolean).join("\n");

export const groupLines = (rows: (Stat & { name: string })[]) =>
  rows.map((r) => `• ${escapeMd(r.name)}: ${r.planDone}/${r.due}${r.pct === null ? "" : ` — ${r.pct}%`}${r.overdue ? `, muddati o'tgan ${r.overdue}` : ""}${r.extra ? `, qo'shimcha ${r.extra}` : ""}`).join("\n");

export function dayText(day: Date, s: RepairStats, overdueAll: number): string {
  return [`📊 *Kunlik remont hisoboti — ${dateRu(day)}*`, statsText(s.all), overdueAll ? `\n⚠️ Oldingi kunlardan qolgan ochiq vazifalar: ${overdueAll}` : "", s.byEmployee.length ? `\n*Xodimlar*\n${groupLines(s.byEmployee)}` : ""].filter(Boolean).join("\n");
}

export function monthText(label: string, s: RepairStats): string {
  return [`📈 *Oylik remont statistikasi — ${label}*`, statsText(s.all), `\n*Xodimlar*\n${groupLines(s.byEmployee)}`, `\n*Yo'nalishlar*\n${groupLines(s.byLine)}`].join("\n");
}

export function reminderText(tasks: TaskFull[], today: string, names: boolean): string {
  return [`⏰ *Yakunlanmagan remont vazifalari: ${tasks.length} ta*`, "",
    ...tasks.map((t) => `№${t.no} · ${escapeMd(t.equipment)} — ${escapeMd(t.title)}${names ? ` · ${escapeMd(t.assignee.fullName)}` : ""}${t.date.toISOString().slice(0, 10) < today ? ` · ⚠️ ${dateRu(t.date)}` : ""}`),
  ].join("\n");
}
