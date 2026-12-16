import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { TASK_SLOTS, addDaysIso, isSunday, nowHm, slotOf, todayIso } from "./dates";

/**
 * Vazifa vaqtini bo'sh slotga qo'yish (`TASK_SLOTS`: 5 daqiqa, 08:00–20:00, Toshkent; bir slotda xodimning bitta ochiq vazifasi):
 * so'ralgan vaqt band yoki o'tgan bo'lsa — shu kunning keyingi bo'sh sloti (12:15 → 12:20), kun to'lsa — keyingi ish kuni 08:00 dan
 * (yakshanba o'tkazib yuboriladi), 14 kungacha. Mijoz kartasidagi vazifa, ommaviy vazifa, AI vazifasi va «Qayta qo'ng'iroq» — hammasi shu.
 */

type Q = Prisma.TransactionClient | typeof db;

export const AUTO_TASK_TIME = "09:00";

const MIN = 60_000;
const dayStart = (iso: string) => new Date(`${iso}T00:00:00+05:00`).getTime();

/** Xodimning shu kundagi band slotlari («HH:MM», 5 daqiqa): ochiq (bajarilmagan, bekor qilinmagan) vazifalar muddati */
export async function busyTaskSlots(q: Q, assigneeId: string, date: string): Promise<string[]> {
  const from = dayStart(date);
  const rows = await q.crmTask.findMany({
    where: { assigneeId, doneAt: null, cancelledAt: null, dueAt: { gte: new Date(from), lt: new Date(from + 1440 * MIN) } },
    select: { dueAt: true },
  });
  return [...new Set(rows.map((r) => slotOf(r.dueAt)))];
}

/**
 * Bir chaqiruvda bir nechta vazifa (ommaviy): band slotlar xodim × kun bo'yicha bir marta o'qiladi, tanlanganlari eslab qolinadi —
 * ikkinchi vazifa birinchisining ustiga tushmaydi.
 */
export class TaskSlots {
  private busy = new Map<string, Set<string>>();
  constructor(private q: Q = db) {}

  private async busyOf(assigneeId: string, date: string): Promise<Set<string>> {
    const key = `${assigneeId}|${date}`;
    let set = this.busy.get(key);
    if (!set) { set = new Set(await busyTaskSlots(this.q, assigneeId, date)); this.busy.set(key, set); }
    return set;
  }

  /** `date` kuni `hm` dan boshlab birinchi bo'sh slot (va uni band qiladi); 14 kunda topilmasa — null */
  async due(assigneeId: string, date: string, hm: string): Promise<{ date: string; hm: string } | null> {
    const today = todayIso();
    for (let k = 0; k < 14; k++) {
      const d = addDaysIso(date, k);
      if ((k > 0 && isSunday(d)) || d < today) continue;
      const past = d === today ? nowHm() : "";
      const busy = await this.busyOf(assigneeId, d);
      const t = TASK_SLOTS.find((x) => (k > 0 || x >= hm) && x > past && !busy.has(x));
      if (t) { busy.add(t); return { date: d, hm: t }; }
    }
    return null;
  }

  /** `start` bo'sh bo'lsa o'zi, aks holda keyingi bo'sh slot; topilmasa — `start` */
  async pick(assigneeId: string, start: Date): Promise<Date> {
    const date = todayIso(start), hm = slotOf(start);
    const got = await this.due(assigneeId, date, hm);
    if (!got || (got.date === date && got.hm === hm)) return start;
    return new Date(`${got.date}T${got.hm}:00+05:00`);
  }
}

/** Bitta vazifa uchun: birinchi bo'sh slot (`TaskSlots.due`) */
export async function freeTaskDue(q: Q, assigneeId: string, date: string, hm: string): Promise<{ date: string; hm: string } | null> {
  return new TaskSlots(q).due(assigneeId, date, hm);
}

/** Bitta vazifa: `start` bo'sh bo'lsa o'zi, aks holda keyingi bo'sh slot */
export async function freeTaskSlot(q: Q, assigneeId: string, start: Date): Promise<Date> {
  return new TaskSlots(q).pick(assigneeId, start);
}
