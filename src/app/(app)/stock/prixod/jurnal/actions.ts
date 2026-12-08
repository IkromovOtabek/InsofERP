"use server";
import { assertExcelImport } from "@/lib/page-guard";

import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { importJournalDocs, type JournalChunkResult } from "@/lib/prixod-journal-import";
import type { JournalDoc } from "@/lib/prixod-journal";

/** Sklad → Kirim → «Excel jurnal»: bir bo'lak hujjatni kirim qiladi (mantiq — `lib/prixod-journal-import.ts`). */
export async function importJournalChunk(input: { warehouseId: string; docs: JournalDoc[]; supplierVat: Record<string, boolean>; paid?: boolean; categories?: Record<string, string> }): Promise<JournalChunkResult> {
  const s = await requireAction("stock", "receipt");
  assertExcelImport(s, "stock", "kirim"); // Excel orqali qo'shish — oyna ruxsati
  const res = await importJournalDocs(input, { userId: s.userId, role: s.role, canAddSuppliers: canDo(s, "stock", "suppliers") });
  if (res.created || input?.categories) {
    revalidatePath("/receipts"); revalidatePath("/stock"); revalidatePath("/stock/prixod"); revalidatePath("/suppliers"); revalidatePath("/cashflow");
  }
  return res;
}
