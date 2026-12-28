import { z } from "zod";
import { hub, type TaskError } from "./hub";

/**
 * Zavod dasturiga vazifalar (`hub.call`) va ularning natijasi. Dastur boshqa kompyuterda ishlaydi — har natija shakli,
 * uzunligi va surati shu yerda tekshiriladi. Qurilma paroli (`secret`) brauzerda shifrlangan holda o'tib ketadi.
 */
const text = (n: number) => z.string().max(4000).transform((s) => s.slice(0, n));
const orNull = <T extends z.ZodTypeAny>(t: T) => t.nullish().transform((v) => (v ?? null) as z.output<T> | null);
const flag = orNull(z.boolean());
const size = orNull(z.number().int().min(0).max(20_000));
export const streamInfo = orNull(z.object({ codec: orNull(text(20)), width: size, height: size }));
export const recorderId = z.string().regex(/^[\w-]{1,40}$/);
/** JPEG base64 (640px): boshi yoki belgilari noto'g'ri bo'lsa surat tashlab yuboriladi; uzilgan kanalda maydonning o'zi kelmaydi */
const shot = z.unknown().optional().transform((v) => (typeof v === "string" && v.length <= 400_000 && v.startsWith("/9j/") && /^[A-Za-z0-9+/]+={0,2}$/.test(v) ? v : undefined));

const found = z.array(z.object({
  host: text(60), port: z.number().int().min(1).max(65_535), kind: z.enum(["hikvision", "dahua", "onvif"]).nullable().catch(null),
  model: orNull(text(120)), added: z.boolean().catch(false), far: z.boolean().catch(false),
})).max(300);
const device = z.object({
  token: z.string().min(1).max(200), brand: text(40), model: text(120).nullish().transform((v) => v ?? ""),
  serial: orNull(text(80)), firmware: orNull(text(80)), type: z.enum(["nvr", "dvr", "camera"]).catch("camera"), duplicate: orNull(text(120)),
  channels: z.array(z.object({
    ch: z.number().int().min(0).max(9999), name: text(120), online: flag, main: streamInfo, sub: streamInfo, ptz: flag, audio: flag, shot,
  })).max(256),
});

const RESULT = {
  qidir: found,
  tekshir: device,
  qosh: z.object({ id: recorderId, count: z.number().int().min(0).max(1000) }),
  ochir: z.literal(true),
  ptz: z.literal(true),
  yozuvlar: z.array(z.object({ from: z.number(), to: z.number() })).max(5000),
};
type Type = keyof typeof RESULT;
const TIMEOUT: Record<Type, number> = { qidir: 45_000, tekshir: 60_000, qosh: 30_000, ochir: 20_000, ptz: 6_000, yozuvlar: 25_000 };

export type FoundDevice = z.output<typeof found>[number];
export type CheckedDevice = z.output<typeof device>;

export async function runTask<T extends Type>(agentId: string, type: T, data: unknown): Promise<{ ok: z.output<(typeof RESULT)[T]> } | TaskError> {
  const r = await hub.call(agentId, type, data, TIMEOUT[type]);
  if ("error" in r) return r;
  const p = RESULT[type].safeParse(r.ok);
  if (p.success) return { ok: p.data as z.output<(typeof RESULT)[T]> };
  console.error(`[kamera] «${type}» natijasi noto'g'ri:`, p.error.issues[0]?.path.join("."), p.error.issues[0]?.code);
  return { error: "Zavoddagi kamera dasturi tushunarsiz javob berdi" };
}
