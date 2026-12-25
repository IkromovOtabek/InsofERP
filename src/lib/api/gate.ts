import { db } from "@/lib/db";
import type { ApiClient } from "@/generated/prisma";
import { ipFromHeaders } from "@/lib/login-guard";
import { hit } from "@/lib/rate-limit";
import { API_KEY_RE, hashApiKey, ipAllowed, plainIp } from "./keys";
import { BadParam, fetchResource, parseQuery } from "./resources";
import { API_ERROR, HEAVY_PER_MIN, LOG_KEEP_DAYS, RESOURCES, scopeLabel } from "./scopes";

/**
 * Tashqi API eshigi (`GET /api/v1/<bo'lim>`, `Authorization: Bearer insof_…`).
 * Tartib: kalit → uzilgan/to'xtatilgan/muddat → IP → tezlik → bo'lim ruxsati → ma'lumot. Har so'rov jurnalga tushadi
 * (`ApiRequestLog`): Sozlamalar → API ulanishlar shundan ko'rsatadi. Holat har so'rovda bazadan — uzilsa darhol to'xtaydi.
 */
type Code = keyof typeof API_ERROR & string;
const STATUS: Record<string, number> = { NO_KEY: 401, REVOKED: 401, EXPIRED: 401, PAUSED: 403, BAD_IP: 403, NO_SCOPE: 403, RATE: 429, NOT_FOUND: 404, BAD_PARAM: 400, INTERNAL: 500 };
const HEADERS = { "cache-control": "no-store" };
const fail = (code: Code, message = API_ERROR[code], more: object = {}) =>
  Response.json({ ok: false, error: { code, message, ...more } }, { status: STATUS[code], headers: { ...HEADERS, ...(code === "RATE" ? { "retry-after": "60" } : {}) } });

const LOG_PARAMS = ["from", "to", "updated_since", "limit", "cursor"];

function originHost(h: Headers): string | null {
  const v = h.get("origin") ?? h.get("referer");
  if (!v) return null;
  try { return new URL(v).hostname.slice(0, 120) || null; } catch { return null; }
}

export async function handleApi(req: Request, path: string[]): Promise<Response> {
  const t0 = Date.now();
  const ip = plainIp(ipFromHeaders(req.headers));
  // Kalit taxmin qilinmasin va noto'g'ri kalitli oqim bazani band qilmasin
  const bad = () => (hit(`api:bad:${ip}`, 30, 60_000) ? fail("NO_KEY") : fail("RATE"));
  const key = req.headers.get("authorization")?.match(API_KEY_RE)?.[1];
  if (!key) return bad();
  const client = await db.apiClient.findUnique({ where: { keyHash: hashApiKey(key) } });
  if (!client) return bad();

  const sp = new URL(req.url).searchParams;
  const slug = path.join("/");
  const resource = slug === "" ? "index" : RESOURCES.find((r) => r.key === slug)?.key ?? null;
  const log = async (status: number, error: string | null, rows = 0) => {
    // Rad etilgan oqim jurnalni to'ldirmasin: bir xil sabab daqiqasiga ko'pi bilan 5 marta
    if (error && !hit(`api:log:${client.id}:${error}:${resource}`, 5, 60_000)) return;
    const query = LOG_PARAMS.flatMap((k) => (sp.get(k) ? [`${k}=${sp.get(k)!.slice(0, 40)}`] : [])).join("&") || null;
    try {
      await db.$transaction([
        db.apiRequestLog.create({ data: {
          clientId: client.id, resource, path: `/api/v1${slug ? `/${slug}` : ""}`.slice(0, 200), query, status, error, rows, ip: ip === "unknown" ? null : ip.slice(0, 64),
          origin: originHost(req.headers), userAgent: req.headers.get("user-agent")?.slice(0, 200) || null, ms: Date.now() - t0,
        } }),
        ...(error ? [] : [db.apiClient.update({ where: { id: client.id }, data: { lastUsedAt: new Date() } })]),
      ]);
      return true;
    } catch (e) {
      console.error("[api] jurnal yozilmadi", e instanceof Error ? e.message : e);
      return false;
    }
  };
  const deny = async (code: Code, message?: string, more?: object) => { await log(STATUS[code], code); return fail(code, message, more); };

  if (client.revokedAt) return deny("REVOKED");
  if (!client.active) return deny("PAUSED");
  if (client.expiresAt && client.expiresAt.getTime() <= t0) return deny("EXPIRED");
  if (!ipAllowed(ip, client.allowedIps)) return deny("BAD_IP");
  if (!hit(`api:rate:${client.id}`, client.ratePerMin, 60_000)) return deny("RATE");

  if (slug === "") {
    await log(200, null);
    return Response.json({ ok: true, client: client.name, scopes: client.scopes, resources: openResources(client).map((r) => ({ path: `/api/v1/${r.key}`, label: r.label })) }, { headers: HEADERS });
  }
  const def = RESOURCES.find((r) => r.key === slug);
  if (!def) return deny("NOT_FOUND");
  if (!client.scopes.includes(def.scope)) return deny("NO_SCOPE", `${API_ERROR.NO_SCOPE}: ${scopeLabel(def.scope)}`, { scope: def.scope });
  if (def.heavy && !hit(`api:heavy:${client.id}`, HEAVY_PER_MIN, 60_000)) return deny("RATE", `Bu bo'lim daqiqasiga ${HEAVY_PER_MIN} martagacha`);

  try {
    const page = await fetchResource(def.key, parseQuery(sp, def), (s) => client.scopes.includes(s));
    // Jurnalsiz ma'lumot berilmaydi: kim nima olganini direktor har doim ko'rishi kerak
    if (!(await log(200, null, page.data.length))) return fail("INTERNAL");
    return Response.json({ ok: true, data: page.data, next: page.next, ...page.extra }, { headers: HEADERS });
  } catch (e) {
    if (e instanceof BadParam) return deny("BAD_PARAM", e.message);
    console.error(`[api] ${slug}`, e);
    return deny("INTERNAL");
  }
}

export const openResources = (c: Pick<ApiClient, "scopes">) => RESOURCES.filter((r) => c.scopes.includes(r.scope));

/** Eski jurnal yozuvlari — eslatmalar aylanishida (`lib/reminders.ts`). */
export async function pruneApiLogs(now = new Date()): Promise<number> {
  return (await db.apiRequestLog.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - LOG_KEEP_DAYS * 86_400_000) } } })).count;
}
