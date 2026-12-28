"use server";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import type { ActionState } from "@/lib/action";
import { answerIssue, seesAll, syncIssues, undoAnswer, FARQLAR } from "@/lib/data-issues/sync";

export async function answerAction(id: string, hash: string, key: string): Promise<ActionState> {
  const s = await requireAction("farqlar", "answer");
  const r = await answerIssue(s, String(id), String(hash), String(key));
  revalidatePath(FARQLAR);
  return r.error ? { error: r.error } : { ok: true };
}

export async function undoAction(id: string): Promise<ActionState> {
  const s = await requireAction("farqlar", "answer");
  const r = await undoAnswer(s, String(id));
  revalidatePath(FARQLAR);
  return r.error ? { error: r.error } : { ok: true };
}

/** «Tekshirish» — tungi tekshiruvni kutmasdan (hammaning farqini ko'radigan xodim). */
export async function checkNowAction(): Promise<ActionState> {
  const s = await requireAction("farqlar", "view_all");
  if (!seesAll(s)) return { error: "Ruxsat yo'q" };
  const r = await syncIssues();
  revalidatePath(FARQLAR);
  if (r?.errors.length) return { error: "Bir qism tekshirilmadi" };
  return { ok: true, note: `Yangi: ${r?.opened ?? 0}, tuzalgan: ${r?.resolved ?? 0}` };
}
