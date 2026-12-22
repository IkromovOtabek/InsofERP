"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { parseForm, zDec, zStr, zOpt, MAX_AMOUNT, type ActionState } from "@/lib/action";
import { addProductStockLines, stockDay } from "@/lib/product-stock";
import { addProductDefectLines, reduceProductDefects } from "@/lib/defects";
import { transferProductOwner, transferProductOwnerLines } from "@/lib/brigade-products";
import { reduceManualOutput, reduceManualOutputLines } from "@/lib/yard-moves";

const schema = z.object({
  warehouseId: zStr("Sklad tanlanmagan"),
  // Kirim sanasi (YYYY-MM-DD); bo'sh — bugun. Qoidasi `lib/product-stock.ts` da
  date: zOpt,
  productId: z.array(z.string()).min(1, "Kamida bitta mahsulot qatori kerak"),
  qty: z.array(z.coerce.number({ message: "Miqdor raqam bo'lsin" }).int("Miqdor butun son bo'lsin").positive("Miqdor 0 dan katta bo'lsin").max(MAX_AMOUNT, "Qiymat juda katta")),
  // Har qator qaysi brigada omboriga; bo'sh — umumiy hovli (`lib/brigade-products.ts`)
  brigadeId: z.array(z.string()).optional(),
  // Miqdor ichidan nechtasi brak (bo'sh — yo'q) va sababi
  brak: z.array(z.string()).default([]),
  reason: z.array(z.string()).default([]),
  note: zOpt,
});

/**
 * Hovliga tayyor mahsulotni qo'lda kirim qilish (brigada qatorida xomashyo retsept bo'yicha sarflanadi) — bir nechta qator, tanlangan sana bilan; har qator — brigada omboriga.
 * Qoida `lib/product-stock.ts` da (mobil ilova ham shundan): skladda harakati bor mahsulotga ham qo'shiladi.
 */
export async function addStock(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const raw = fd.get("clientToken");
  // Brigada majburiy tanlanadi (formada); «umumiy» — umumiy hovli, ombor belgisiz
  if (d.brigadeId && d.brigadeId.some((b) => !b)) return { error: "Har qatorda qaysi brigadaga ekanini tanlang (yoki «Umumiy hovli»)" };
  const lines = d.productId.map((productId, i) => { const b = d.brigadeId?.[i]; return { productId, qty: d.qty[i] ?? 0, brigadeId: b && b !== "umumiy" ? b : null, brak: Number((d.brak[i] ?? "").replace(/\s/g, "") || 0), reason: d.reason[i] ?? "" }; });
  if (lines.some((l) => !Number.isInteger(l.brak) || l.brak < 0)) return { error: "Brak soni butun son bo'lsin" };
  const res = await addProductStockLines({ lines, warehouseId: d.warehouseId, date: d.date, note: d.note, clientToken: typeof raw === "string" ? raw : null }, { userId: s.userId, role: s.role });
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  for (const id of new Set(d.productId)) revalidatePath(`/stock/products/${id}`);
  // Sklad sahifasida yashil xabar: nechta mahsulot, jami necha dona (takror yuborilgan forma — «allaqachon saqlangan»)
  const total = lines.reduce((a, l) => a + l.qty, 0);
  // Xomashyo sarfi natijasi: skladdan avtomatik berilgani / skladda ham yetmagani (brigada qoldig'i minusda)
  const cut = (xs: string[]) => (xs.length ? encodeURIComponent(xs.join("; ").slice(0, 600)) : "");
  const sarf = `${res.issued.length ? `&berildi=${cut(res.issued)}` : ""}${res.deficit.length ? `&yetmadi=${cut(res.deficit)}` : ""}`;
  const brak = lines.reduce((a, l) => a + l.brak, 0);
  const brakQ = brak && !res.dup ? `&brak=${brak}${res.noPrice.length ? `&narxsiz=${cut(res.noPrice)}` : ""}` : "";
  redirect(`/stock?tab=capacity&qoshildi=${new Set(d.productId).size}&jami=${total}${res.dup ? "&takror=1" : ""}${sarf}${brakQ}`);
}

const gridSchema = z.object({
  warehouseId: zStr("Sklad tanlanmagan"),
  clientToken: z.string().regex(/^[A-Za-z0-9-]{16,40}$/).nullable(),
  lines: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Sana noto'g'ri"),
    productId: z.string().min(1),
    brigadeId: z.string().min(1, "Brigada tanlanmagan"),
    qty: z.number().int("Miqdor butun son bo'lsin").positive().max(MAX_AMOUNT, "Qiymat juda katta"),
  })).min(1, "O'zgartirilgan katak yo'q").max(500, "Bir yo'la 500 katakdan ko'p bo'lmasin"),
});

/**
 * «Excel ko'rinish» (oy matritsasi): o'zgartirilgan «Ishlab ch.» kataklari — har katak farqi (yangi − eski) brigada omboriga kirim.
 * Kunlar bo'yicha guruhlanadi: har kun alohida `addProductStockLines` (bitta sana, bitta tranzaksiya). Bir kun xato bo'lsa — to'xtaydi,
 * avvalgi kunlar yozilgan bo'ladi (xabarda aytiladi). Bir martalik kalit har kunga `<kalit>-<n>` — takror bosish ikkinchi kirim yozmaydi.
 */
export async function addStockGrid(input: z.input<typeof gridSchema>): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = gridSchema.safeParse(input);
  if (!r.success) return { error: r.error.issues[0]?.message ?? "Ma'lumot noto'g'ri" };
  const { warehouseId, clientToken, lines } = r.data;
  const byDay = new Map<string, { productId: string; brigadeId: string; qty: number }[]>();
  for (const l of lines) byDay.set(l.date, [...(byDay.get(l.date) ?? []), { productId: l.productId, brigadeId: l.brigadeId, qty: l.qty }]);
  const days = [...byDay.keys()].sort();
  const done: string[] = [];
  let deficit = 0;
  for (const [i, date] of days.entries()) {
    const res = await addProductStockLines({ lines: byDay.get(date)!, warehouseId, date, clientToken: clientToken ? `${clientToken}-${i}` : null }, { userId: s.userId, role: s.role });
    const dd = `${date.slice(8, 10)}.${date.slice(5, 7)}`;
    if ("error" in res) {
      if (done.length) revalidatePath("/stock");
      return { error: `${dd}: ${res.error}${done.length ? ` (${done.join(", ")} kunlari saqlandi)` : ""}` };
    }
    deficit += res.deficit.length;
    done.push(dd);
  }
  revalidatePath("/stock");
  for (const id of new Set(lines.map((l) => l.productId))) revalidatePath(`/stock/products/${id}`);
  const total = lines.reduce((a, l) => a + l.qty, 0);
  return { ok: true, note: `Saqlandi: ${lines.length} katak, jami ${total} dona${deficit ? ` · ${deficit} ta xomashyo skladda ham yetmadi` : ""}` };
}

const reduceSchema = z.object({
  warehouseId: z.string().min(1, "Sklad tanlanmagan"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Sana noto'g'ri"),
  productId: z.string().min(1),
  brigadeId: z.string().min(1, "Brigada tanlanmagan"),
  qty: z.number().int("Miqdor butun son bo'lsin").positive().max(MAX_AMOUNT, "Qiymat juda katta"),
});

/**
 * «Excel ko'rinish»: «Ishlab ch.» katagini kamaytirish / 0 qilish / bo'shatish — `stock.yard_edit` (sukut: direktor).
 * Qo'lda kiritilgan kirimlar kamayadi yoki o'chadi, xomashyo sarfi qaytadi — qoidasi `lib/yard-moves.ts` → `reduceManualOutput`.
 */
export async function reduceStockGrid(input: z.input<typeof reduceSchema>): Promise<ActionState> {
  const s = await requireAction("stock", "yard_edit");
  const r = reduceSchema.safeParse(input);
  if (!r.success) return { error: r.error.issues[0]?.message ?? "Ma'lumot noto'g'ri" };
  const res = await reduceManualOutput(r.data, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  revalidatePath(`/stock/products/${r.data.productId}`);
  return { ok: true, note: `Kamaytirildi: −${res.removed} dona` };
}

const brakCellSchema = reduceSchema.extend({
  /** Farq: musbat — yangi brak, manfiy — kamaytirish */
  qty: z.number().int("Brak soni butun son bo'lsin").refine((v) => v !== 0 && Math.abs(v) <= MAX_AMOUNT, "Miqdor noto'g'ri"),
  reason: z.string().trim().min(1, "Brak sababini tanlang"),
});

/**
 * «Excel ko'rinish»: «Brak» katagi. Oshgani — yangi brak yozuvi (shu brigada omboridan chiqadi, oyligidan ushlanadi),
 * kamaygani — yozuv kamayadi yoki o'chadi. Qoidasi `lib/defects.ts` da.
 */
export async function setBrakCell(input: z.input<typeof brakCellSchema>): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = brakCellSchema.safeParse(input);
  if (!r.success) return { error: r.error.issues[0]?.message ?? "Ma'lumot noto'g'ri" };
  const { warehouseId, productId, brigadeId, qty, reason } = r.data;
  const date = stockDay(r.data.date);
  if ("error" in date) return date;
  let note: string | undefined;
  if (qty > 0) {
    const res = await addProductDefectLines({ date, warehouseId, lines: [{ productId, brigadeId, qty, reason }] }, s.userId);
    if ("error" in res) return { error: res.error };
    if (res.noPrice.length) note = "mahsulot narxi kiritilmagan, oylikdan ushlanadigan summa 0";
  } else {
    const res = await reduceProductDefects({ warehouseId, productId, brigadeId, day: date, qty: -qty }, s);
    if ("error" in res) return { error: res.error };
  }
  revalidatePath("/stock");
  revalidatePath(`/stock/products/${productId}`);
  return { ok: true, note };
}

const reduceFormSchema = z.object({
  warehouseId: zStr("Sklad tanlanmagan"),
  date: zStr("Sanani tanlang"),
  productId: z.array(z.string()).min(1, "Kamida bitta qator kerak"),
  brigadeId: z.array(z.string()).default([]),
  // Butun son yoki «all» — o'sha kungi qo'lda kiritilgani butunlay (0 qilish)
  qty: z.array(z.string()).default([]),
});

/** Oddiy forma → «Kamaytirish» varag'i (`stock.yard_edit`, sukut: direktor) — qoidasi `reduceManualOutputLines` da */
export async function reduceStock(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "yard_edit");
  const r = parseForm(reduceFormSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const lines = [];
  for (const [i, productId] of d.productId.entries()) {
    const brigadeId = d.brigadeId[i] ?? "";
    const raw = (d.qty[i] ?? "").trim();
    if (!brigadeId) return { error: `${i + 1}-qator: brigadani tanlang` };
    if (raw === "all") { lines.push({ productId, brigadeId, qty: "all" as const }); continue; }
    const qty = Number(raw.replace(/\s/g, ""));
    if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_AMOUNT) return { error: `${i + 1}-qator: necha dona kamaytirishni butun son bilan yozing` };
    lines.push({ productId, brigadeId, qty });
  }
  const res = await reduceManualOutputLines({ warehouseId: d.warehouseId, date: d.date, lines }, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  for (const id of new Set(d.productId)) revalidatePath(`/stock/products/${id}`);
  return { ok: true, note: `Kamaytirildi: jami −${res.removed} dona (xomashyo sarfi qaytdi)` };
}

const defectSchema = z.object({
  date: zOpt,
  productId: z.array(z.string()).min(1, "Kamida bitta qator kerak"),
  brigadeId: z.array(z.string()).default([]),
  qty: z.array(z.string()).default([]),
  reason: z.array(z.string()).default([]),
  note: zOpt,
});

/**
 * «Tayyor mahsulot qo'shish» → «Brak» varag'i: hovlidagi tayyor mahsulotni brak deb hisobdan chiqarish
 * (ruxsat — qo'shish bilan bir xil, `stock` → `products`). Qoidasi `lib/defects.ts` → `addProductDefectLines`.
 */
export async function addDefects(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = parseForm(defectSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const date = stockDay(d.date);
  if ("error" in date) return date;
  const lines = [];
  for (const [i, productId] of d.productId.entries()) {
    const qty = Number((d.qty[i] ?? "").replace(/\s/g, ""));
    if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_AMOUNT) return { error: `${i + 1}-qator: brak sonini butun son bilan yozing` };
    lines.push({ productId, qty, reason: d.reason[i] ?? "", brigadeId: d.brigadeId[i] || null });
  }
  const res = await addProductDefectLines({ date, lines, note: d.note }, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  for (const id of new Set(d.productId)) revalidatePath(`/stock/products/${id}`);
  return { ok: true, note: `Brak yozildi: ${res.count} qator, jami ${res.total} dona (hovli qoldig'idan ayirildi)` };
}

const transferSchema = z.object({
  productId: zStr("Mahsulot tanlanmagan"),
  warehouseId: zStr("Sklad tanlanmagan"),
  // «umumiy» — umumiy hovli (ombor belgisiz)
  from: zStr("Qayerdan tanlanmagan").transform((v) => (v === "umumiy" ? null : v)),
  to: zStr("Qayerga ko'chirishni tanlang").transform((v) => (v === "umumiy" ? null : v)),
  qty: zDec(0),
  note: zOpt,
});

/**
 * Tayyor mahsulotni brigada omborlari orasida ko'chirish (umumiy hovli ↔ brigada, brigada → brigada).
 * Ruxsat — «Tayyor mahsulot qo'shish» bilan bir xil (`stock` → `products`): sklad, ishlab chiqarish, ish boshqaruvchi.
 */
export async function transferOwner(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = parseForm(transferSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const raw = fd.get("clientToken");
  const res = await transferProductOwner({ ...d, clientToken: typeof raw === "string" ? raw : null }, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  revalidatePath(`/stock/products/${d.productId}`);
  return { ok: true, note: res.dup ? "Avval yozilgan" : `Ko'chirildi: ${res.text}` };
}

const distributeSchema = z.object({
  warehouseId: zStr("Sklad tanlanmagan"),
  from: zStr("Qayerdan tanlanmagan").transform((v) => (v === "umumiy" ? null : v)),
  to: zStr("Qaysi brigadaga ajratishni tanlang").transform((v) => (v === "umumiy" ? null : v)),
  productId: z.array(z.string()).default([]),
  // Bo'sh katak — shu mahsulot ajratilmaydi
  qty: z.array(z.string()).default([]),
  note: zOpt,
});

/**
 * Sklad → Hovli → «Brigadalarga ajratish»: tanlangan ombordagi (odatda umumiy hovli) bir nechta mahsulotni bir yo'la
 * brigada omboriga. Ruxsat — «Tayyor mahsulot qo'shish» bilan bir xil (`stock` → `products`).
 */
export async function distributeOwner(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("stock", "products");
  const r = parseForm(distributeSchema, fd);
  if ("error" in r) return { error: r.error };
  const d = r.data;
  const lines: { productId: string; qty: number }[] = [];
  for (const [i, productId] of d.productId.entries()) {
    const raw = (d.qty[i] ?? "").replace(/\s/g, "").replace(",", ".");
    if (!raw) continue;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0 || qty > MAX_AMOUNT) return { error: `${i + 1}-qator: miqdor noto'g'ri` };
    if (qty > 0) lines.push({ productId, qty });
  }
  const tok = fd.get("clientToken");
  const res = await transferProductOwnerLines({ warehouseId: d.warehouseId, from: d.from, to: d.to, lines, note: d.note, clientToken: typeof tok === "string" ? tok : null }, s.userId);
  if ("error" in res) return { error: res.error };
  revalidatePath("/stock");
  for (const l of lines) revalidatePath(`/stock/products/${l.productId}`);
  redirect(`/stock?bolim=hovli&ombor=${d.to ?? "umumiy"}#hovli`);
}
