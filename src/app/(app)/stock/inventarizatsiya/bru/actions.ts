"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireAction } from "@/lib/auth";
import { audit, auditMany } from "@/lib/audit";
import { parseForm, validDate, zOpt, zStr, type ActionState } from "@/lib/action";
import { dateRu, numText } from "@/lib/format";

/** BRU qoldig'i sanog'i — sklad inventarizatsiyasi bilan bir ruxsat (stock → adjust). Sklad jurnaliga yozilmaydi, faqat BRU hisobining boshlang'ich nuqtasi. */

const schema = z.object({
  date: zStr("Sanani tanlang").refine(validDate, "Sana noto'g'ri"),
  moment: z.enum(["start", "end"], { message: "Kunning qaysi paytida sanalganini tanlang" }),
  note: zOpt, rows: z.string(),
});

const refresh = () => { for (const p of ["/stock/inventarizatsiya/bru", "/dashboard/xomashyo", "/dashboard"]) revalidatePath(p); };

export async function saveBruCount(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "adjust");
  const f = parseForm(schema, fd);
  if ("error" in f) return f;
  let raw: unknown;
  try { raw = JSON.parse(f.data.rows); } catch { raw = null; }
  if (!Array.isArray(raw)) return { error: "Jadval o'qilmadi" };
  const rows = new Map<string, number>();
  for (const r of raw as { materialId?: unknown; qty?: unknown }[]) {
    const t = String(r?.qty ?? "").trim(), q = Number(numText(t));
    if (!t) continue;
    if (!Number.isFinite(q) || q < 0 || q > 1e9) return { error: "Qoldiq 0 yoki undan katta son bo'lsin" };
    rows.set(String(r?.materialId ?? ""), Math.round(q * 1000) / 1000);
  }
  if (!rows.size) return { error: "Kamida bitta xomashyoning haqiqiy qoldig'ini yozing" };
  const [y, m, d] = f.data.date.slice(0, 10).split("-").map(Number) as [number, number, number];
  const now = new Date();
  if (new Date(y, m - 1, d) > now) return { error: "Kelajak sanasiga sanoq yozilmaydi", field: "date" };
  const asOf = new Date(y, m - 1, d + (f.data.moment === "end" ? 1 : 0));
  const ids = [...rows.keys()];
  if ((await db.material.count({ where: { id: { in: ids }, category: "XOMASHYO" } })) !== ids.length) return { error: "Xomashyo topilmadi — sahifani yangilang" };
  await db.$transaction(async (tx) => {
    const made = await tx.bruStockCount.createManyAndReturn({ data: ids.map((materialId) => ({ asOf, materialId, qty: rows.get(materialId)!, note: f.data.note, createdById: s.userId })) });
    await auditMany(tx, s.userId, "CREATE", "BruStockCount", made.map((x) => ({ id: x.id, after: x })));
  });
  refresh();
  return { ok: true, note: `${ids.length} ta xomashyo qoldig'i yozildi. BRU hisobi ${dateRu(asOf)} boshidan shu sonlardan yuradi` };
}

export async function cancelBruCount(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "adjust");
  const id = String(fd.get("id") ?? "");
  const done = await db.$transaction(async (tx) => {
    const at = new Date();
    const u = await tx.bruStockCount.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: at, cancelledById: s.userId } });
    if (u.count) await audit(tx, s.userId, "STATUS_CHANGE", "BruStockCount", id, { cancelledAt: null }, { cancelledAt: at });
    return u.count;
  });
  if (!done) return { error: "Sanoq topilmadi yoki allaqachon bekor qilingan" };
  refresh();
  return { ok: true };
}
