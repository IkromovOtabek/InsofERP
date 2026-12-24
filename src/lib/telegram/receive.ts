import { timingSafeEqual } from "node:crypto";
import { NextResponse, after } from "next/server";
import { isTestMode } from "@/lib/test-mode";
import type { TgUpdate } from "./api";

/**
 * Telegram webhook'ini qabul qilish (ERP boti va remont boti). Ochiq endpoint — himoya: setWebhook'da berilgan maxfiy token
 * (TELEGRAM_WEBHOOK_SECRET) har so'rovda sarlavhada keladi.
 *
 * Telegram javobni ~60 soniya kutadi va kechiksa update'ni qayta yuboradi, shuning uchun
 * darhol 200 qaytarib, ishlov berishni after() ichida bajaramiz.
 */
export async function receiveUpdate(req: Request, enabled: boolean, handle: (u: TgUpdate) => Promise<unknown>) {
  // Sir sozlanmagan bo'lsa endpoint ishlamaydi: aks holda istalgan kishi botga soxta update yuborardi
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "TELEGRAM_WEBHOOK_SECRET sozlanmagan" }, { status: 503 });
  // Sir bot holatidan OLDIN tekshiriladi: begona so'rov botning yoqilgan-yoqilmaganini ham bilmasin.
  // Doimiy vaqtli solishtirish — javob vaqtidan sirni belgima-belgi taxmin qilib bo'lmasin
  const got = Buffer.from(req.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const want = Buffer.from(secret);
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  // Test rejimida bot tokeni bo'lmaydi (real Telegram taqiqlangan), lekin update'lar ishlanadi —
  // javoblar `lib/telegram/api.ts` da jurnalga yoziladi, Telegram'ga ketmaydi
  if (!enabled && !isTestMode()) return NextResponse.json({ error: "BOT_DISABLED" }, { status: 503 });

  let update: TgUpdate;
  try { update = (await req.json()) as TgUpdate; } catch { return NextResponse.json({ error: "BAD_JSON" }, { status: 400 }); }
  // `null`, massiv, raqam — update emas (handleUpdate `u.message` da yiqilardi)
  if (!update || typeof update !== "object" || Array.isArray(update)) return NextResponse.json({ error: "BAD_UPDATE" }, { status: 400 });

  after(async () => {
    try { await handle(update); } catch (e) { console.error("[telegram][webhook]", e); }
  });
  return NextResponse.json({ ok: true });
}
