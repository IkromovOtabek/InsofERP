import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { hub } from "./hub";

/** Kamera dasturi kaliti: bazada faqat sha256, ochiq kalit — o'rnatish faylida (zavod kompyuterida). */
export const hashKey = (k: string) => createHash("sha256").update(k).digest("hex");
export const newKey = () => `ik_${randomBytes(32).toString("base64url")}`;

/** Dastur ochiq kalitining izi: base64 matnining sha256'i. Ekranda birinchi 16 belgisi — «ab12 cd34 …» (zavod kompyuteri ham shuni ko'rsatadi). */
export const publicKeyHash = (spki: string) => createHash("sha256").update(spki).digest("hex");
export const keyPrint = (hash: string) => hash.slice(0, 16).match(/.{4}/g)!.join(" ");

const g = globalThis as typeof globalThis & { __insofKameraKeys?: Map<string, { id: string | null; at: number }> };
const cache = g.__insofKameraKeys ??= new Map<string, { id: string | null; at: number }>();
/** Video bo'laklari sekundiga bir necha marta keladi — kalit bazadan 15 soniyada bir tekshiriladi */
const TTL = 15_000;
export const forgetKeys = () => cache.clear();

const seenSaved = new Map<string, number>();

/** So'rovni yuborgan dastur id'si yoki null (noto'g'ri/uzilgan kalit). */
export async function agentFrom(req: Request): Promise<string | null> {
  const key = req.headers.get("authorization")?.match(/^Bearer (ik_[\w-]{43})$/)?.[1];
  if (!key) return null;
  const h = hashKey(key), now = Date.now();
  let c = cache.get(h);
  if (!c || now - c.at > TTL) {
    const a = await db.cameraAgent.findFirst({ where: { keyHash: h, active: true }, select: { id: true } });
    if (cache.size > 200) cache.clear(); // tasodifiy kalitlar bilan xotira to'ldirilmasin
    cache.set(h, c = { id: a?.id ?? null, at: now });
  }
  if (!c.id) return null;
  hub.touch(c.id);
  if (now - (seenSaved.get(c.id) ?? 0) > 5 * 60_000) {
    seenSaved.set(c.id, now);
    await db.cameraAgent.updateMany({ where: { id: c.id }, data: { lastSeenAt: new Date() } });
  }
  return c.id;
}

export const denied = () => new Response(null, { status: 401 });

/** Dastur xato matnida havola bo'lsa (`rtsp://login:parol@…`) — login va parol ekranga ham, jurnalga ham chiqmasin.
 * Avval kesiladi: megabaytlab `/` kelsa regex butun jarayonni qotirib qo'yardi. */
export const hideLogin = (s: string) => s.slice(0, 2000).replace(/\/\/\S*@/g, "//");

/** Tanani chegaradan oshirmay o'qish: katta so'rov xotirani to'ldirmasin. */
export async function readBody(req: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return new Uint8Array(0);
  // `Content-Length` bo'lmasa (bo'laklab yuborish) ham chegaradan oshgan zahoti to'xtaydi
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { void reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const b = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { b.set(p, at); at += p.length; }
  return b;
}
