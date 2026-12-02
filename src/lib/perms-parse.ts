import type { PermLevel, Perms } from "./auth";
import { upgradeButtons } from "./perm-buttons";

const VALID_LEVELS: PermLevel[] = ["none", "view", "write"];

/** User.perms (Json) ni xavfsiz o'qish: daraja satri yoki amallar massivi qoladi, buzuq qiymat tashlanadi. */
export function parsePerms(raw: unknown): Perms | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Perms = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && (VALID_LEVELS as string[]).includes(v)) out[k] = v as PermLevel;
    // Amal kalitlari va `@tugma` — oynani ko'rish huquqi (`lib/perm-buttons.ts`)
    // Bo'lingan oynaning eski kaliti — yangi oynalarga (`upgradeButtons`)
    else if (Array.isArray(v)) out[k] = [...new Set(upgradeButtons(k, v.filter((a): a is string => typeof a === "string" && /^@?[a-z_]{1,32}$/.test(a))))];
  }
  return Object.keys(out).length ? out : undefined;
}
