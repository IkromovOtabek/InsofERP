import { db } from "@/lib/db";
import { makeVault } from "@/lib/smm/vault";
import { pbx, pbxConfig } from "./onlinepbx";

/**
 * Brauzer telefoni (onlinePBX WebRTC — FreeSWITCH Verto). Ulanish ma'lumoti onlinePBX API'dan olinadi:
 * `user/get.json` `{ num, fields: "num,webrtc" }` → `webrtc: { host: "pbxNNN.onpbx.ru:8082", user: "102", password }`
 * (SIP parolidan farqli, amoCRM vidjeti ham shuni ishlatadi). Login — `<user>@<domen>`. Parol xodimga hech qayerda ko'rinmaydi:
 * faqat egasining brauzeriga `/api/pbx/phone` orqali beriladi. API ishlamasa — sozlamada qo'lda kiritilgan parol (eski usul).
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
  cache.set(ext, { at: Date.now(), v });
  return v;
}

export async function phoneCreds(userId: string): Promise<PhoneCreds | null> {
  const cfg = pbxConfig();
  if (!cfg) return null;
  const u = await db.user.findUnique({ where: { id: userId }, select: { pbxExt: true, pbxSecret: true, fullName: true } });
  if (!u?.pbxExt) return null;
  const w = await webrtcFor(u.pbxExt);
  if (w) {
    const host = (process.env.ONLINEPBX_WEBRTC_HOST ?? "").trim() || (w.host.includes(":") ? w.host : `${w.host}:8082`);
    return { url: `wss://${host}`, login: `${w.user}@${cfg.domain}`, password: w.password, ext: u.pbxExt, domain: cfg.domain, name: u.fullName };
  }
  const password = vault.unseal(u.pbxSecret);
  if (!password) return null;
  const host = (process.env.ONLINEPBX_WEBRTC_HOST ?? "").trim() || cfg.domain;
  const port = Number(process.env.ONLINEPBX_WEBRTC_PORT ?? "") || 8082;
  return { url: `wss://${host}:${port}`, login: `${u.pbxExt}@${cfg.domain}`, password, ext: u.pbxExt, domain: cfg.domain, name: u.fullName };
}
