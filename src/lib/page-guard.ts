import { redirect } from "next/navigation";
import { getSession, type Session } from "./auth";
import type { Role } from "@/generated/prisma";
import { headers } from "next/headers";
import { OWN_PAGE_ONLY, PATH_HEADER, alwaysOpen, moduleForPath, ownPageAllows, pathAllowed, canWrite } from "./nav";
import { pathOff } from "./platform-modules";
import { buttonMode, canImportExcel } from "./perm-buttons";
import { canDo } from "./permissions";
import { AccessDenied, notSignedIn } from "./access-denied";

/**
 * Sahifa darajasidagi himoya — ma'lumot o'qiydigan har bir sahifa boshida chaqiriladi.
 *
 * Middleware faqat token imzosini ko'radi (Edge'da baza yo'q), `(app)/layout` esa klient
 * navigatsiyasida (RSC so'rovi) qayta ishlamasligi mumkin. Shuning uchun bo'shatilgan,
 * paroli almashgan yoki bo'limi o'zgargan xodimning eski tokeni bilan sahifa ma'lumoti
 * o'qilmasin: sessiya bazadan tekshiriladi (isActive, sessionVersion) va yo'l ruxsati
 * bazadagi joriy rol bo'yicha qayta hisoblanadi.
 *
 * `path` — sahifaning statik prefiksi (masalan "/receipts" — /receipts/[id] uchun ham).
 */
export async function requirePage(path: string): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/api/logout");
  const own = OWN_PAGE_ONLY[s.role];
  if (own && !ownPageAllows(s.role, path) && !alwaysOpen(path)) redirect(own);
  // Tugma rejimidagi modulda (`@kirim`...) oyna ruxsati so'rovning aniq yo'li bo'yicha (middleware uzatadi):
  // /stock/prixod — «Kirim» oynasi, garchi sahifa "/stock" prefiksini bersa ham. Boshqa holatlar avvalgidek prefiks bo'yicha
  const actual = (await headers()).get(PATH_HEADER);
  const deeper = actual && actual.startsWith(path.endsWith("/") ? path : path + "/") ? actual : null;
  const target = deeper && buttonMode(s.perms?.[moduleForPath(deeper) ?? ""]) ? deeper : path;
  // Modul ruxsati (perms) ham shu yerda hisobga olinadi: direktor "yo'q" qilib qo'ygan modul yopiq,
  // "ko'rish" bergan modul (rol ko'rmasa ham) ochiq.
  if (pathOff(target, moduleForPath(target))) redirect("/dashboard?denied=modul");
  if (!pathAllowed(target, s.role, s.perms)) redirect("/dashboard?denied=1");
  return s;
}

/**
 * Server action ichida modulga YOZISH huquqini talab qiladi (zayavka ochish/qabul, to'lov, sklad...).
 * Ruxsat bo'lmasa `AccessDenied` (403) — chaqiruvchi (action) xatoni foydalanuvchiga ko'rsatadi.
 * Modul darajali: "view" bergan foydalanuvchi ko'radi, lekin yoza olmaydi.
 */
export async function requireWrite(module: string): Promise<Session> {
  const s = await getSession();
  if (!s) throw notSignedIn();
  if (!canWrite(s, module)) throw new AccessDenied("Bu bo'limda sizda faqat ko'rish huquqi bor — o'zgartirish uchun direktordan ruxsat so'rang");
  return s;
}

/**
 * Excel orqali qo'shish (import) — oyna ruxsati `xlsin_<oyna>` (`lib/perm-buttons.ts`, sukut — yo'q, direktor beradi).
 * Server action ichida: ruxsat bo'lmasa `AccessDenied`. Sahifada — `requireExcelImportPage`.
 */
export function assertExcelImport<S extends Session>(s: S, module: string, win: string): S {
  if (!canImportExcel(s, module, win)) throw new AccessDenied("Excel orqali qo'shish ruxsati yo'q — direktordan so'rang (Ruxsatlar → oyna → «Excel orqali qo'shish»)");
  return s;
}
export async function requireExcelImportPage(module: string, win: string): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/api/logout");
  if (!canImportExcel(s, module, win)) redirect("/dashboard?denied=1");
  return s;
}

/**
 * Sahifa ichidagi rol tekshiruvi (`requireSession` ning sahifa varianti): ruxsat bo'lmasa xato
 * tashlamaydi, balki qaytaradi. Aks holda yo'l prefiksi middleware'dan o'tgan, lekin sahifa
 * rollariga kirmagan xodim (masalan, mexanik → /trips/new) "Xatolik" (500) sahifasini ko'rardi.
 * DIRECTOR — `requireSession` dagidek har doim o'tadi.
 */
export async function requireRoles(allowed: readonly Role[], grant?: Grant): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/api/logout");
  const actual = (await headers()).get(PATH_HEADER);
  const mod = actual ? moduleForPath(actual) : null;
  // Platforma tarifida o'chirilgan modul (yoki uning qismi — Sotuv → Sayt arizalari) — hamma uchun yopiq, direktor ham
  if (actual && pathOff(actual, mod)) redirect("/dashboard?denied=modul");
  if (s.role !== "DIRECTOR" && !allowed.includes(s.role) && !(grant && granted(s, grant))) redirect(OWN_PAGE_ONLY[s.role] ?? "/dashboard?denied=1");
  // Direktor modulni yopgan ("none") yoki tugmalar bo'yicha bergan bo'lsa (`@jonatma`...) — yopiq oyna rol mos kelsa ham ochilmaydi
  if (actual && mod && s.perms?.[mod] && !pathAllowed(actual, s.role, s.perms)) redirect("/dashboard?denied=1");
  return s;
}

/**
 * Direktor bergan ruxsat sahifani ochadimi: `module` — modulni ko'rish huquqi (perms'da berilgan bo'lsa),
 * `actions` — shu amallardan birortasi (masalan yangi zayavka sahifasi — "create" yoki "stock").
 */
export type Grant = { module: string; actions?: string[] };
function granted(s: Session, g: Grant): boolean {
  if (g.actions?.length) return g.actions.some((a) => canDo(s, g.module, a));
  const lvl = s.perms?.[g.module];
  return !!lvl && lvl !== "none";
}
