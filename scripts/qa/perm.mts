// QA: Excel ruxsatini berish. `xls_<oyna>` / `xlsin_<oyna>` sukut bo'yicha hech kimda yo'q (2026-12-08) — direktor daraxtda belgilaydi.
// Modul ruxsati ro'yxat bo'lsa rol sukutlarini almashtiradi, shuning uchun rolning o'z amallari ham qo'shib yoziladi.
import { MODULE_ACTIONS } from "../../src/lib/permissions";
import { XLS, XLS_IN } from "../../src/lib/perm-buttons";
import type { Role } from "../../src/generated/prisma";

/** `login` ga shu oynaning Excel ruxsatini (yuklab olish + import) beradigan SQL (bitta qator qaytaradi). */
export function grantExcelSql(login: string, role: Role, module: string, win: string): string {
  const own = (MODULE_ACTIONS[module] ?? []).filter((a) => a.roles.includes(role)).map((a) => a.key);
  const perms = JSON.stringify({ [module]: [...own, XLS + win, XLS_IN + win] });
  return `update "User" set perms = coalesce(perms, '{}'::jsonb) || '${perms}'::jsonb where login='${login}' returning 1`;
}
/** Berilgan modul ruxsatini olib tashlaydi — yana rol bo'yicha. */
export const dropPermSql = (login: string, module: string) => `update "User" set perms = nullif(perms - '${module}', '{}'::jsonb) where login='${login}' returning 1`;
