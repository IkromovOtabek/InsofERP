import { resolve4, resolve6, reverse } from "node:dns/promises";
import { plainIp } from "./keys";

/**
 * So'rov qaysi domendan kelayotgani. Serverdan serverga so'rovda domen yuborilmaydi — faqat IP aniq ma'lum.
 * Shuning uchun: hamkor aytgan domenning IP'lari (DNS) haqiqiy IP bilan solishtiriladi, IP'ning o'z nomi (PTR) ham olinadi.
 */
const soft = <T,>(p: Promise<T>, empty: T): Promise<T> => Promise.race([p.catch(() => empty), new Promise<T>((r) => setTimeout(() => r(empty), 1500))]);

export type IpOrigin = { host: string | null; matches: boolean };

export async function originsOf(domain: string | null, ips: string[]): Promise<{ resolved: boolean; byIp: Map<string, IpOrigin> }> {
  const [a4, a6, hosts] = await Promise.all([
    domain ? soft(resolve4(domain), []) : [], domain ? soft(resolve6(domain), []) : [],
    Promise.all(ips.map((ip) => soft(reverse(plainIp(ip)), []))),
  ]);
  const known = new Set([...a4, ...a6]);
  return { resolved: known.size > 0, byIp: new Map(ips.map((ip, i) => [ip, { host: hosts[i][0] ?? null, matches: known.has(plainIp(ip)) }])) };
}
