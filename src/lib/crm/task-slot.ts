import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { todayIso } from "./dates";

/**
 * Vazifa vaqtini band bo'lmagan oraliqqa qo'yish: xodimning shu kundagi ochiq vazifasi [t, t + qadam) ichida bo'lsa,
 * vaqt qadamga (15 yoki 30 daq, CRM → Sozlamalar → Faollik) suriladi: 09:00 → 09:30 → 10:00…
 * Kun oxirigacha bo'sh oraliq qolmasa — so'ralgan vaqtning o'zi.
 * Bir chaqiruvda bir nechta vazifa (ommaviy) — tanlanganlari eslab qolinadi, ikkinchisi birinchisining ustiga tushmaydi.
 */

type Q = Prisma.TransactionClient | typeof db;

export const TASK_STEPS = [15, 30] as const;
export const AUTO_TASK_TIME = "09:00";

const MIN = 60_000;
const dayStart = (iso: string) => new Date(`${iso}T00:00:00+05:00`).getTime();

export async function taskStepMin(q: Q = db): Promise<number> {
  const s = await q.companySettings.findUnique({ where: { id: "main" }, select: { crmTaskStepMin: true } });
  const v = s?.crmTaskStepMin ?? 30;
  return (TASK_STEPS as readonly number[]).includes(v) ? v : 30;
}

export class TaskSlots {
  private busy = new Map<string, number[]>();
  private constructor(private q: Q, private stepMs: number) {}

  static async open(q: Q = db): Promise<TaskSlots> {
    return new TaskSlots(q, (await taskStepMin(q)) * MIN);
  }

  /** `start` dan boshlab xodimning birinchi bo'sh oralig'i */
  async pick(assigneeId: string, start: Date): Promise<Date> {
    const day = todayIso(start);
    const key = `${assigneeId}|${day}`;
    let list = this.busy.get(key);
    if (!list) {
      const from = dayStart(day);
      const rows = await this.q.crmTask.findMany({
        where: { assigneeId, doneAt: null, cancelledAt: null, dueAt: { gte: new Date(from), lt: new Date(from + 1440 * MIN) } },
        select: { dueAt: true },
      });
      list = rows.map((r) => r.dueAt.getTime());
      this.busy.set(key, list);
    }
    const end = dayStart(day) + 1440 * MIN;
    let t = start.getTime();
    while (t + this.stepMs <= end && list.some((b) => b >= t && b < t + this.stepMs)) t += this.stepMs;
    if (t + this.stepMs > end) t = start.getTime();
    list.push(t);
    return new Date(t);
  }
}

/** Bitta vazifa uchun qisqa yo'l */
export async function freeTaskSlot(q: Q, assigneeId: string, start: Date): Promise<Date> {
  return (await TaskSlots.open(q)).pick(assigneeId, start);
}
