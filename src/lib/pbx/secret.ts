import { db } from "@/lib/db";
import { makeVault } from "@/lib/smm/vault";
import { pbxConfig } from "./onlinepbx";

/**
 * Brauzer telefoni (onlinePBX WebRTC — FreeSWITCH Verto, `wss://<domen>:8082`): ichki raqam paroli bazada shifrlangan.
 * Parol faqat egasining brauzeriga (`/api/pbx/phone`) beriladi; sahifalarda va audit jurnalida ko'rinmaydi.
 * Manzil boshqacha bo'lsa — `ONLINEPBX_WEBRTC_HOST` / `ONLINEPBX_WEBRTC_PORT`.
 */
const vault = makeVault("insof-pbx", "pbx-webrtc-secret-v1");
export const sealPbxSecret = vault.seal;

export type PhoneCreds = { url: string; login: string; password: string; ext: string; domain: string; name: string };

export async function phoneCreds(userId: string): Promise<PhoneCreds | null> {
  const cfg = pbxConfig();
  if (!cfg) return null;
  const u = await db.user.findUnique({ where: { id: userId }, select: { pbxExt: true, pbxSecret: true, fullName: true } });
  const password = vault.unseal(u?.pbxSecret);
  if (!u?.pbxExt || !password) return null;
  const host = (process.env.ONLINEPBX_WEBRTC_HOST ?? "").trim() || cfg.domain;
  const port = Number(process.env.ONLINEPBX_WEBRTC_PORT ?? "") || 8082;
  return { url: `wss://${host}:${port}`, login: `${u.pbxExt}@${cfg.domain}`, password, ext: u.pbxExt, domain: cfg.domain, name: u.fullName };
}
