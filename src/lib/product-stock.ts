import { db } from "./db";
import { audit } from "./audit";
import { lockStock } from "./stock-lock";
import { consumeForManual } from "./brigade-stock";
import { noPriceNames, writeDefect } from "./defects";
import { MAX_AMOUNT } from "./action";
import { isoDate } from "./format";
import { ISSUE_BACK_DAYS } from "./stock-issue";
import { Prisma, type Role } from "@/generated/prisma";

/**
 * Brigada omboriga qo'lda qo'shilgan tayyor mahsulot — shu brigada ishlab chiqargani: `StockMove.refId` belgisi.
 * Ish haqi → brigada varag'iga avtomatik son bo'lib tushadi (`hr/brigade-sheet.ts` → `autoBrigadeOutput`), topshiriqdagi
 * «bajarildi» kabi (Otabek, 2026-12-07: «Excel'dagidek kuniga bir marta kiritilsin»). Umumiy hovliga qo'shilgani — tushmaydi.
 */
export const MANUAL_OUTPUT_REF = "BrigadaIshlabChiqardi";

/** Bitta formada qo'shiladigan qatorlar soni chegarasi */
const MAX_LINES = 100;

/**
 * Kirim sanasi ("YYYY-MM-DD", server vaqti Asia/Tashkent): bugun — hozirgi vaqt, o'tgan kun — o'sha kunning 12:00 i
 * (Chiqim bilan bir xil qoida, `stock-issue.ts` → `issueDate`). Kelajak va `ISSUE_BACK_DAYS` (31) kundan eski — rad.
 */
export function stockDay(s: string | null | undefined, now = new Date()): Date | { error: string } {
  const v = (s ?? "").trim();
  if (!v) return now;
  const day = new Date(`${v}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(day.getTime()) || isoDate(day) !== v) return { error: "Sana noto'g'ri" };
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (day > today) return { error: "Sana kelajakda bo'lishi mumkin emas" };
  const min = new Date(today); min.setDate(min.getDate() - ISSUE_BACK_DAYS);
  if (day < min) return { error: `Sana ${ISSUE_BACK_DAYS} kundan eski bo'lmasin` };
  if (day.getTime() === today.getTime()) return now;
  const d = new Date(day); d.setHours(12, 0, 0, 0);
  return d;
}

/**
 * Hovliga tayyor mahsulotni qo'lda kirim qilish. Sklad harakati: ADJUSTMENT (+), refType "Manual". Brigada tanlangan qatorda
 * xomashyo retsept bo'yicha brigada qo'lidan sarflanadi (`consumeForManual`; yetmasa skladdan avtomatik beriladi).
 * Skladda harakati bor mahsulotga ham qo'shiladi (2026-11-12 dan cheklov yo'q) — har yozuv AuditLog'da.
 * Veb (`stock/products/actions.ts`) va mobil ilova (`lib/mobile/sklad-extra.ts`) shu yerdan chaqiradi.
 * Ruxsat (stock → "products") va `revalidatePath` — chaqiruvchida.
 *
 * Ikki marta bosilgan "Qo'shish": formadagi bir martalik kalit (StockMove.clientToken — unique) bilan
 * ikkinchi so'rov hech narsa yozmaydi (`dup`).
 */
export async function addProductStock(
  input: { productId: string; warehouseId: string; qty: number; brigadeId?: string | null; note?: string | null; clientToken?: string | null; date?: string | null },
  actor: { userId: string; role: Role },
): Promise<{ ok: true; dup: boolean; productId: string; issued: string[]; deficit: string[] } | { error: string }> {
  const r = await addProductStockLines({ ...input, lines: [{ productId: input.productId, qty: input.qty, brigadeId: input.brigadeId }] }, actor);
  return "error" in r ? r : { ok: true, dup: r.dup, productId: input.productId, issued: r.issued, deficit: r.deficit };
}

/**
 * Bir nechta mahsulotni bitta formada (Sklad → Tayyor mahsulot qo'shish): bir sklad, bir sana, bir izoh; hammasi bitta
 * tranzaksiyada — biror qator xato bo'lsa hech biri yozilmaydi. Har qator — qaysi brigada omboriga (bo'sh — umumiy hovli,
 * `lib/brigade-products.ts`); bitta mahsulot bir necha brigadaga bo'linadi. Bir mahsulot bir brigadaga ikki qatorda
 * bo'lsa — miqdori qo'shiladi. `brak` — ishlab chiqarilgan `qty` ichidan nechtasi brak: to'liq soni kirim bo'ladi, brak shu
 * tranzaksiyaning o'zida hisobdan chiqadi va brigada oyligidan ushlanadi (`lib/defects.ts`). Bir martalik kalit birinchi harakatga yoziladi — takror yuborilgan forma butunlay `dup` bo'ladi.
 */
export async function addProductStockLines(
  input: { lines: { productId: string; qty: number; brigadeId?: string | null; brak?: number; reason?: string | null }[]; warehouseId: string; note?: string | null; clientToken?: string | null; date?: string | null },
  actor: { userId: string; role: Role },
): Promise<{ ok: true; dup: boolean; count: number; issued: string[]; deficit: string[]; noPrice: string[] } | { error: string }> {
  if (!input.warehouseId) return { error: "Sklad tanlanmagan" };
  if (!input.lines.length) return { error: "Kamida bitta mahsulot qatori kerak" };
  if (input.lines.length > MAX_LINES) return { error: `Bir yo'la ${MAX_LINES} qatordan ko'p bo'lmasin` };
  for (const [i, l] of input.lines.entries()) {
    const at = input.lines.length > 1 ? `${i + 1}-qator: ` : "";
    if (!l.productId) return { error: `${at}Mahsulot tanlanmagan` };
    if (!Number.isInteger(l.qty)) return { error: `${at}Miqdor butun son bo'lsin` };
    if (!(l.qty > 0)) return { error: `${at}Miqdor 0 dan katta bo'lsin` };
    if (l.qty > MAX_AMOUNT) return { error: `${at}Qiymat juda katta` };
    if (l.brak) {
      if (!Number.isInteger(l.brak) || l.brak < 0) return { error: `${at}Brak soni butun son bo'lsin` };
      if (l.brak > l.qty) return { error: `${at}Brak (${l.brak}) ishlab chiqarilganidan (${l.qty}) ko'p bo'lolmaydi` };
      if (!l.reason?.trim()) return { error: `${at}Brak sababini tanlang` };
    }
  }
  // Kalit: mahsulot|brigada (bo'sh — umumiy hovli)
  const merged = new Map<string, { productId: string; brigadeId: string | null; qty: number }>();
  for (const l of input.lines) {
    const brigadeId = l.brigadeId || null;
    const k = `${l.productId}|${brigadeId ?? ""}`;
    const cur = merged.get(k) ?? { productId: l.productId, brigadeId, qty: 0 };
    cur.qty += l.qty;
    merged.set(k, cur);
  }
  const perProduct = new Map<string, number>();
  for (const m of merged.values()) perProduct.set(m.productId, (perProduct.get(m.productId) ?? 0) + m.qty);
  if ([...perProduct.values()].some((q) => q > MAX_AMOUNT)) return { error: "Qiymat juda katta" };
  const date = stockDay(input.date);
  if ("error" in date) return date;
  const brigadeIds = [...new Set([...merged.values()].map((m) => m.brigadeId).filter((x): x is string => !!x))];
  const [products, wh, brigades] = await Promise.all([
    db.product.findMany({ where: { id: { in: [...perProduct.keys()] } }, select: { id: true, code: true, name: true, unit: true, price: true } }),
    db.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { id: true } }),
    brigadeIds.length ? db.brigade.findMany({ where: { id: { in: brigadeIds }, isActive: true }, select: { id: true, name: true } }) : [],
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  if ([...perProduct.keys()].some((id) => { const p = byId.get(id); return !p || p.unit === "m3"; })) return { error: "Faqat dona mahsulot qo'shiladi" };
  if (!wh) return { error: "Sklad topilmadi" };
  const brigadeName = new Map(brigades.map((b) => [b.id, b.name]));
  if (brigadeIds.some((id) => !brigadeName.has(id))) return { error: "Brigada topilmadi yoki nofaol — ro'yxatdan qayta tanlang" };
  const raw = input.clientToken;
  const clientToken = typeof raw === "string" && /^[A-Za-z0-9-]{16,64}$/.test(raw.trim()) ? raw.trim() : null;
  const note = input.note?.trim() || null;
  const res = await db.$transaction(async (tx) => {
    await lockStock(tx);
    if (clientToken && (await tx.stockMove.findUnique({ where: { clientToken }, select: { id: true } }))) return "dup" as const;
    let first = true;
    const issued: string[] = [], deficit: string[] = [];
    for (const { productId, brigadeId, qty } of merged.values()) {
      const p = byId.get(productId)!;
      const m = await tx.stockMove.create({ data: { type: "ADJUSTMENT", date, warehouseId: wh.id, productId, ownerBrigadeId: brigadeId, qty, note: note ?? "Qo'lda qo'shildi", refType: "Manual", refId: brigadeId ? MANUAL_OUTPUT_REF : null, clientToken: first ? clientToken : null, createdById: actor.userId } });
      // Brigada ishlab chiqargani — xomashyo retsept bo'yicha brigada qo'lidan sarflanadi (yetmasa skladdan), topshiriqdagi kabi
      const used = brigadeId ? await consumeForManual(tx, { moveId: m.id, brigadeId, productId }, qty, actor.userId) : null;
      const who = brigadeId ? `${brigadeName.get(brigadeId)} · ${p.name}: ` : "";
      for (const x of used?.issued ?? []) issued.push(who + x);
      for (const x of used?.deficit ?? []) deficit.push(who + x);
      await audit(tx, actor.userId, "CREATE", "StockMove", m.id, undefined, { product: p.code, qty, brigade: brigadeId ? brigadeName.get(brigadeId) : null, note, date, consumed: used?.rows ?? 0 });
      first = false;
    }
    for (const l of input.lines) {
      if (!l.brak) continue;
      const r = await writeDefect(tx, { productId: l.productId, qty: l.brak, reason: l.reason!.trim(), brigadeId: l.brigadeId || null, note, date }, byId.get(l.productId)!, actor.userId, { warehouseId: wh.id, check: false });
      if ("error" in r) throw new Error(r.error);
    }
    return { issued, deficit };
  }).catch((e: Error) => {
    if (clientToken && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "dup" as const;
    throw e;
  });
  if (res === "dup") return { ok: true, dup: true, count: merged.size, issued: [], deficit: [], noPrice: [] };
  const noPrice = noPriceNames(products.filter((p) => input.lines.some((l) => l.brak && l.brigadeId && l.productId === p.id)));
  return { ok: true, dup: false, count: merged.size, ...res, noPrice };
}
