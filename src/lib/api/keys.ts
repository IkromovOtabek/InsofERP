import { createHash, randomBytes } from "node:crypto";
import { BlockList, isIP } from "node:net";

/** Tashqi API kaliti: bazada faqat sha256 va oxirgi 4 belgi, ochiq kalit bir marta ko'rsatiladi. */
export const hashApiKey = (k: string) => createHash("sha256").update(k).digest("hex");
export const newApiKey = () => `insof_${randomBytes(32).toString("base64url")}`;
export const API_KEY_RE = /^Bearer (insof_[\w-]{43})$/i;

/** IPv4-mapped IPv6 («::ffff:1.2.3.4») — oddiy IPv4 */
export const plainIp = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");

/** «1.2.3.4» yoki «1.2.3.0/24» (IPv6 ham). Yaroqsiz bo'lsa false. */
export function validIpRule(rule: string): boolean {
  const [ip, bits, extra] = rule.split("/");
  const v = isIP(ip);
  if (!v || extra !== undefined) return false;
  return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) >= (v === 4 ? 8 : 32) && Number(bits) <= (v === 4 ? 32 : 128));
}

/** Ro'yxat bo'sh — istalgan IP. */
export function ipAllowed(rawIp: string, rules: string[]): boolean {
  if (!rules.length) return true;
  const ip = plainIp(rawIp), v = isIP(ip);
  if (!v) return false;
  const list = new BlockList();
  for (const r of rules) {
    const [a, bits] = r.split("/");
    const t = isIP(a) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(a, t); else list.addSubnet(a, Number(bits), t);
  }
  return list.check(ip, v === 6 ? "ipv6" : "ipv4");
}
