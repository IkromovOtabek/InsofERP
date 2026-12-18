"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { parseForm, zDec, zStr, zOpt, type ActionState } from "@/lib/action";
import { setDefectAmount } from "@/lib/defects";
import { saveBrigade as saveBrigadeData, deleteBrigade as deleteBrigadeData } from "@/lib/brigades";
import { nameKey } from "@/lib/hr/name-key";

const schema = z.object({
  name: zStr("Brigada nomi kerak"),
  leaderId: zOpt,
  phone: zOpt,
  note: zOpt,
  turi: zOpt,
  bolish: zOpt,
  aliases: zOpt,
});

/** Brigada ochish / tahrirlash — qoida `lib/brigades.ts` da (mobil ilova ham shuni chaqiradi). */
export async function saveBrigade(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("tasks", "brigade");
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error };
  const { turi, bolish, aliases, ...rest } = r.data;
  // «Boshqa nomlari» — vergul yoki yangi qator bilan; maydon formada bo'lmasa (yangi brigada) — tegilmaydi
  const names = fd.has("aliases") ? [...new Set((aliases ?? "").split(/[,\n;]+/).map(nameKey).filter(Boolean))].slice(0, 30) : undefined;
  // Fond bo'linishi tanlanmagan (eski forma) — BRU teng, qolgani soat bo'yicha
  const res = await saveBrigadeData(id, { ...rest, aliases: names, isBru: turi === "bru", equalSplit: bolish ? bolish === "teng" : turi === "bru" }, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/brigades"); revalidatePath("/orders/new"); revalidatePath("/ish-haqi");
  return { ok: true };
}

/**
 * Brigadani nofaol qilish / qayta yoqish. Ochiq (yangi yoki bajarilayotgan) topshirig'i bor brigada nofaol
 * qilinmaydi — aks holda topshiriqlar egasiz qolib, brigadir ilovada ularni ko'rmay qoladi.
 */
export async function toggleBrigade(id: string): Promise<ActionState> {
  const s = await requireAction("tasks", "brigade");
  const b = await db.brigade.findUnique({ where: { id } });
  if (!b) return { error: "Brigada topilmadi" };
  if (b.isActive) {
    const open = await db.brigadeTask.count({ where: { brigadeId: id, status: { in: ["NEW", "IN_PROGRESS"] } } });
    if (open > 0) return { error: `«${b.name}» da ${open} ta ochiq topshiriq bor — avval Topshiriqlar bo'limida ularni bajaring yoki bekor qiling` };
  }
  // Shartli yangilash: shu payt boshqa joyda o'zgargan bo'lsa ikki marta almashmasin
  const changed = await db.$transaction(async (tx) => {
    const r = await tx.brigade.updateMany({ where: { id, isActive: b.isActive }, data: { isActive: !b.isActive, archivedAt: null } });
    if (r.count !== 1) return false;
    await audit(tx, s.userId, "UPDATE", "Brigade", id, { isActive: b.isActive, archivedAt: b.archivedAt }, { isActive: !b.isActive, archivedAt: null });
    return true;
  });
  if (!changed) return { error: "Brigada holati shu payt boshqa joyda o'zgardi — sahifani yangilang" };
  revalidatePath("/brigades"); revalidatePath("/orders/new"); revalidatePath("/ish-haqi");
  return { ok: true, note: b.isActive ? "Nofaol qilindi" : "Faollashtirildi" };
}

/** Brigadani o'chirish — faqat tarixi yo'q bo'lsa (`lib/brigades.ts` → `deleteBrigade`). */
export async function deleteBrigade(id: string): Promise<ActionState> {
  const s = await requireAction("tasks", "brigade");
  const r = await deleteBrigadeData(id, s.userId);
  if ("error" in r) return { error: r.error };
  revalidatePath("/brigades"); revalidatePath("/orders/new"); revalidatePath("/ish-haqi"); revalidatePath("/otdel-kadr");
  return { ok: true, note: `«${r.name}» o'chirildi` };
}

/** Brak summasini tahrirlash — brigada oyligidan ushlanadigan pul (`lib/defects.ts`). */
export async function saveDefectAmount(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("tasks", "pay");
  const r = parseForm(z.object({ amount: zDec() }), fd);
  if ("error" in r) return { error: r.error };
  const res = await setDefectAmount(id, r.data.amount, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/brigades"); revalidatePath("/dashboard");
  return { ok: true };
}
