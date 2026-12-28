import type { TaskError } from "./hub";

/** Brauzer uchun kamera API'lari javobi: xato har doim `{ error }`. */
export const fail = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** Zavod dasturi bajarmagan vazifa → HTTP javobi. */
export const taskFail = (e: TaskError) => fail(e.error, e.code === "unsupported" ? 409 : 503);

/**
 * Boshqa saytdan yuborilgan so'rovni rad etish (cookie `SameSite=lax` ustiga ikkinchi to'siq): `Sec-Fetch-Site`
 * o'zimizniki yoki `Origin` shu serverniki bo'lsin. Ikkalasi ham yo'q bo'lsa — rad.
 */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim(); } catch { return false; }
}

/** `dan` va `gacha` (epoch ms) — registratordagi yozuv oralig'i yoki xato matni. */
export function archiveRange(req: Request, maxMs: number, tooLong: string): { from: number; to: number } | string {
  const q = new URL(req.url).searchParams;
  const from = Math.trunc(Number(q.get("dan") || NaN)), to = Math.min(Math.trunc(Number(q.get("gacha") || NaN)), Date.now());
  if (!(from > Date.now() - 366 * 86_400_000 && from < to)) return "Yozuv vaqti noto'g'ri";
  return to - from > maxMs ? tooLong : { from, to };
}
