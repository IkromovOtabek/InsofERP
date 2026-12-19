import { db } from "@/lib/db";
import { makeVault } from "@/lib/smm/vault";
import { pbx, pbxConfig } from "./onlinepbx";

/**
 * Brauzer telefoni (onlinePBX WebRTC — FreeSWITCH Verto). Ulanish ma'lumoti onlinePBX API'dan olinadi:
 * `user/get.json` `{ num, fields: "num,webrtc" }` → `webrtc: { host: "pbxNNN.onpbx.ru:8082", user: "102", password }`
 * (SIP parolidan farqli, amoCRM vidjeti ham shuni ishlatadi). Login — `<user>@<domen>`. Parol faqat serverda qoladi. API ishlamasa — sozlamada qo'lda kiritilgan parol (eski usul).
 */
const vault = makeVault("insof-pbx", "pbx-webrtc-secret-v1");
export const sealPbxSecret = vault.seal;

export type PhoneCreds = { url: string; login: string; password: string; ext: string; domain: string; name: string };

type Wrtc = { host: string; user: string; password: string };
const g = globalThis as unknown as { __pbxWrtc?: Map<string, { at: number; v: Wrtc | null }> };
const cache = (g.__pbxWrtc ??= new Map());

/** onlinePBX'dan ichki raqamning WebRTC ma'lumoti (5 daqiqa keshlanadi) */
async function webrtcFor(ext: string): Promise<Wrtc | null> {
  const hit = cache.get(ext);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v;
  let v: Wrtc | null = null;
  try {
    const d = await pbx<unknown>("user/get.json", { num: ext, fields: "num,webrtc" });
    const u = (Array.isArray(d) ? d[0] : d) as { webrtc?: Partial<Wrtc> } | undefined;
    const w = u?.webrtc;
    if (w?.host && w.user && w.password) v = { host: String(w.host), user: String(w.user), password: String(w.password) };
  } catch { /* API vaqtincha ishlamasa — qo'lda kiritilgan parol */ }
  if (v) cache.set(ext, { at: Date.now(), v });
  return v;
}

export async function phoneCreds(userId: string): Promise<PhoneCreds | null> {
  const cfg = pbxConfig();
  if (!cfg) return null;
  const u = await db.user.findUnique({ where: { id: userId }, select: { pbxExt: true, pbxSecret: true, fullName: true } });
  if (!u?.pbxExt) return null;
  const w = await webrtcFor(u.pbxExt);
  const password = w?.password || vault.unseal(u.pbxSecret);
  if (!password) throw new Error("Ichki raqam uchun ulanish ma'lumoti olinmadi");
  const override = (process.env.ONLINEPBX_WEBRTC_HOST ?? "").trim();
  const host = override || w?.host || cfg.domain;
  // API javobidan olingan host faqat onlinePBX domenida bo'lishi mumkin.
  if (!override && !/^[a-z0-9-]+\.onpbx\.ru(:\d{1,5})?$/i.test(host)) throw new Error("onlinePBX manzili noto'g'ri");
  const url = new URL(`wss://${host}`);
  if (!host.includes(":")) url.port = (process.env.ONLINEPBX_WEBRTC_PORT ?? "").trim() || "8082";
  return { url: url.href, login: `${w?.user ?? u.pbxExt}@${cfg.domain}`, password, ext: u.pbxExt, domain: cfg.domain, name: u.fullName };
}
