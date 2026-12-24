import { NextResponse } from "next/server";
import { handleUpdate } from "@/lib/telegram/bot";
import { botEnabled } from "@/lib/telegram/api";
import { receiveUpdate } from "@/lib/telegram/receive";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** ERP boti webhook'i. */
export const POST = (req: Request) => receiveUpdate(req, botEnabled(), handleUpdate);

/** Tirikligini tekshirish uchun. */
export function GET() {
  return NextResponse.json({ ok: true, bot: botEnabled(), configured: !!process.env.TELEGRAM_WEBHOOK_SECRET });
}
