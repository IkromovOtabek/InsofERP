"use server";
import { assertExcelImport } from "@/lib/page-guard";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSession, requireAction } from "@/lib/auth";
import { AccessDenied, notSignedIn } from "@/lib/access-denied";
import { canDo } from "@/lib/permissions";
import { parseForm, type ActionState } from "@/lib/action";
import { isoDate } from "@/lib/format";
import { setTripTtn } from "@/lib/trips";
import { after } from "next/server";
import { ecoEnabled } from "@/lib/eco/client";
import { pushTripStatus } from "@/lib/eco/sync";
import {
  ENTRY_CELLS, ENTRY_LABELS as LABEL, LINE_CELLS, NOTE_CELLS, SOURCE_LINE_CELLS, SOURCE_NOTE_CELLS, TRIP_CELLS, createRealizationEntry, deleteRealizationEntry, entrySchema, importRealizationEntries, listProblems, noteSchema,
  saveRealizationLineField, saveRealizationNote, saveRealizationNoteField, saveRealizationTripField, saveSourceLineField, saveSourceNoteField, updateRealizationEntry, updateRealizationEntryField,
  type EntryCell, type FieldResult, type ImportRow, type LineCell, type NoteCell, type SourceLineCell, type SourceNoteCell, type TripCell,
} from "@/lib/realization-log";

/**
 * Logistika → «Realizatsiya» amallari. Qoidalar — `lib/realization-log.ts`; bu yerda ruxsat, forma va sahifani yangilash.
 * Qo'lda qator qo'shish va Excel import — `logistika.real_add`, qo'lda qatorni tuzatish/o'chirish — `logistika.real_manual`, reysdan tushgan qatorni to'ldirish — `logistika.real_auto`.
 */

const refresh = () => revalidatePath("/sales/realizatsiya");

const formError = (r: { error: string; field?: string }): ActionState =>
  ({ error: r.field && LABEL[r.field] && !r.error.startsWith(LABEL[r.field]) ? `${LABEL[r.field]}: ${r.error.charAt(0).toLowerCase()}${r.error.slice(1)}` : r.error, field: r.field });

export async function createRealizationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "real_add");
  const r = parseForm(entrySchema, fd);
  if ("error" in r) return formError(r);
  const res = await createRealizationEntry(r.data, s.userId);
  if ("error" in res) return { error: res.error };
  refresh(); revalidatePath("/stock", "layout");
  return { ok: true, note: "Qator qo'shildi", warn: res.warn };
}

export async function updateRealizationAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "real_manual");
  const r = parseForm(entrySchema, fd);
  if ("error" in r) return formError(r);
  const res = await updateRealizationEntry(id, r.data, s.userId);
  if ("error" in res) return { error: res.error };
  refresh(); revalidatePath("/stock", "layout");
  return { ok: true, note: "Saqlandi", warn: res.warn };
}

/** Excel'dagi jo'natmalar → qo'lda qatorlar; tugagach reestr import qilingan davr va «Qo'lda» tabi bilan ochiladi. */
export async function importRealizationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "real_add");
  assertExcelImport(s, "sales", "realizatsiya"); // Excel orqali qo'shish — oyna ruxsati
  let rows: unknown;
  let pay: Record<string, string> = {};
  try {
    rows = JSON.parse(String(fd.get("rows") ?? "[]"));
    const raw: unknown = JSON.parse(String(fd.get("valueMaps") || "{}"));
    const m = (raw as Record<string, unknown>)?.payGroup;
    if (m && typeof m === "object") pay = Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
  } catch { return { error: "Excel ma'lumotlari o'qilmadi" }; }
  if (!Array.isArray(rows)) return { error: "Excel ma'lumotlari o'qilmadi" };
  const list = rows.filter((x): x is ImportRow => !!x && typeof x === "object" && !Array.isArray(x));
  const res = await importRealizationEntries(list, { payGroup: pay }, s.userId);
  if ("error" in res) return { error: res.error };
  if (res.added) { refresh(); revalidatePath("/stock", "layout"); }
  const bad = res.problems.length;
  // Hammasi joyida — reestrga, qo'shilganlar davri bilan (skladda yetmagan qator bo'lsa — shu sahifada ogohlantirish bilan)
  const fresh = res.newProducts.length, newCust = res.newCustomers.length;
  if (res.added && !bad && !res.warn) {
    redirect(`/sales/realizatsiya?from=${isoDate(res.from)}&to=${isoDate(res.to)}&manba=MANUAL&import=${res.added}-${res.skipped}-${res.guessedUnits}-${fresh}-${newCust}`);
  }
  // O'qilmagan qator bor — shu sahifada qoladi: qo'shilgani yashil, o'tkazilgani sababi bilan sariq (import to'xtamaydi)
  const prods = (fresh ? ` Katalogga ${fresh} ta yangi mahsulot qo'shildi (narxi 0): ${listProblems(res.newProducts, 10)}.` : "")
    + (newCust ? ` Mijozlar ro'yxatiga ${newCust} ta yangi xaridor qo'shildi: ${listProblems(res.newCustomers, 10)}.` : "");
  const units = res.guessedUnits ? ` ${res.guessedUnits} tasida o'lchov ko'rsatilmagan yoki tanilmadi — mahsulot nomidan qo'yildi (m³ yoki dona), kerak bo'lsa mahsulotlar katalogida tuzating.` : "";
  const dup = res.skipped ? `${res.skipped} tasi reestrda bor edi — o'tkazib yuborildi` : "";
  return {
    ok: true,
    note: res.added ? `${res.added} ta qator reestrga «Qo'lda» bo'lib qo'shildi${dup ? `, ${dup}` : ""}.${prods}${units}` : undefined,
    warn: [
      !res.added && `Yangi qator yo'q: faylning ${res.skipped} ta qatori reestrda bor (reysdan yoki avval kiritilgan).`,
      bad && `${bad} ta qator o'qilmadi va qo'shilmadi: ${listProblems(res.problems)}. Shularni tuzatib faylni qayta yuklang — qo'shilganlari takrorlanmaydi.`,
      res.warn,
    ].filter(Boolean).join(" ") || undefined,
  };
}

/** Qo'lda / Excel qatorni o'chirish — reestr, debitorka, Tahlil hammasidan; egasiz qolgan avto mijoz/mahsulot ham (`deleteRealizationEntry`). */
export async function deleteRealizationAction(id: string, reason: string): Promise<ActionState> {
  const s = await requireAction("logistika", "real_manual");
  const res = await deleteRealizationEntry(id, String(reason ?? ""), s.userId);
  if ("error" in res) return { error: res.error };
  refresh();
  for (const p of ["/customers", "/bi-tahlil", "/orders/kun", "/stock", ...(res.dropped.length ? ["/settings"] : [])]) revalidatePath(p, "layout");
  return { ok: true, note: res.dropped.length ? `O'chirildi; ${res.dropped.join(", ")} ham o'chdi (boshqa joyda ishlatilmagan edi)` : "O'chirildi" };
}

export async function saveRealizationNoteAction(key: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "real_auto");
  const r = parseForm(noteSchema, fd);
  if ("error" in r) return formError(r);
  const res = await saveRealizationNote(key, r.data, s.userId);
  if ("error" in res) return { error: res.error };
  refresh();
  return { ok: true, note: "Saqlandi" };
}

/**
 * Jadval katagidan bitta qiymat (qalamcha): `target` — «m:<qo'lda qator id>», «a:<reys kaliti>», «l:<qator kaliti>» yoki «t:<reys id>» (TTN).
 * Qo'lda qatorda hamma ustun (`real_manual`). Reysdan qatorda xaridordan boshqa hamma ustun (`real_auto`, faqat reestr):
 * «a:» — ortilgan joy, manzil, izoh, spravka nomi va reys bo'yicha tuzatish (sana, to'lov turi, sotuvchi, mashina, reyssizda TTN),
 * «l:» — mahsulot qatori (mahsulot, guruh, o'lchov, miqdor, narx, dastavka). Reys TTN'i reysning o'zida (`trips.create` yoki `real_auto`).
 */
export async function saveRealizationCellAction(target: string, field: string, value: string): Promise<ActionState> {
  const v = String(value ?? "");
  const id = target.slice(2);
  // «Zayavka va reysni tahrirlash» huquqi bilan reysdan qatordagi tahrir manbaning o'ziga (`real_source`, `lib/realization-log.ts`);
  // manbaga yozilmaydigan holat (`null`: ko'p mahsulotli reys miqdori, yuklanmagan reys sanasi …) — reestrga, pastdagi kabi
  const src = target.startsWith("a:") && (SOURCE_NOTE_CELLS as readonly string[]).includes(field) ? "note"
    : target.startsWith("l:") && (SOURCE_LINE_CELLS as readonly string[]).includes(field) ? "line" : null;
  if (src) {
    const s = await getSession();
    if (!s) throw notSignedIn();
    if (canDo(s, "logistika", "real_source")) {
      const res: FieldResult | null = src === "note"
        ? await saveSourceNoteField(id, field as SourceNoteCell, v, s.userId)
        : await saveSourceLineField(id, field as SourceLineCell, v, s.userId);
      if (res) {
        if ("error" in res) return formError(res);
        refresh();
        for (const p of ["/orders", "/trips", "/stock", "/customers", "/bi-tahlil"]) revalidatePath(p, "layout");
        return { ok: true };
      }
    } else if (field === "customerName") throw new AccessDenied("Xaridorni o'zgartirish uchun «Realizatsiya: tahrir zayavka va reysga yoziladi» ruxsati kerak — direktordan so'rang");
  }
  if (target.startsWith("m:") && (ENTRY_CELLS as readonly string[]).includes(field)) {
    const s = await requireAction("logistika", "real_manual");
    const res = await updateRealizationEntryField(id, field as EntryCell, v, s.userId);
    if ("error" in res) return formError(res);
    revalidatePath("/stock", "layout");
    if ("warn" in res && res.warn) { refresh(); return { ok: true, warn: res.warn }; }
  } else if (target.startsWith("a:") && (NOTE_CELLS as readonly string[]).includes(field)) {
    const s = await requireAction("logistika", "real_auto");
    const res = await saveRealizationNoteField(id, field as NoteCell, v, s.userId);
    if ("error" in res) return formError(res);
  } else if (target.startsWith("a:") && (TRIP_CELLS as readonly string[]).includes(field)) {
    const s = await requireAction("logistika", "real_auto");
    const res = await saveRealizationTripField(id, field as TripCell, v, s.userId);
    if ("error" in res) return formError(res);
  } else if (target.startsWith("l:") && (LINE_CELLS as readonly string[]).includes(field)) {
    const s = await requireAction("logistika", "real_auto");
    const res = await saveRealizationLineField(id, field as LineCell, v, s.userId);
    if ("error" in res) return formError(res);
  } else if (target.startsWith("t:") && field === "ttn") {
    // Reys ochuvchi yoki reestrni yurituvchi dispetcher (qog'oz TTN raqamini shu yerda to'ldiradi)
    const s = await getSession();
    if (!s) throw notSignedIn();
    if (!canDo(s, "trips", "create") && !canDo(s, "logistika", "real_auto")) throw new AccessDenied("Bu amal uchun sizda ruxsat yo'q — direktordan ruxsat so'rang");
    const res = await setTripTtn(id, v, s.userId);
    if ("error" in res) return { error: res.error };
    revalidatePath(`/trips/${id}`); revalidatePath("/trips");
    // TTN bilan reys yuklandi (`loadOnTtn`) — sklad chiqimi yozildi, haydovchi ilovasiga ham holat
    if (res.loaded) { if (ecoEnabled()) after(() => pushTripStatus(id, "LOADING")); revalidatePath("/stock"); }
    if (res.warn) { refresh(); return { ok: true, warn: res.warn }; }
  } else return { error: "Bu katak tahrirlanmaydi" };
  refresh();
  return { ok: true };
}
