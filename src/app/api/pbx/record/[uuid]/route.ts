import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { db } from "@/lib/db";
import { recordUrl } from "@/lib/pbx/onlinepbx";
import { canSeeCall } from "@/lib/crm/scope";

/**
 * Qo'ng'iroq yozuvi (onlinePBX): «Yozuvlarni tinglash» huquqi (`crm.records`) bor xodim uchun — onlinePBX'ning vaqtinchalik mp3 havolasiga yo'naltiradi.
 * Faqat bazada bor qo'ng'iroq (begona uuid bilan boshqa yozuvlarni olib bo'lmaydi).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ uuid: string }> }) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Kirish kerak" }, { status: 401 });
  if (!canDo(s, "crm", "records")) return NextResponse.json({ error: "Yozuvni tinglash huquqi yo'q" }, { status: 403 });
  const { uuid } = await params;
  const call = await db.crmCall.findUnique({ where: { uuid }, select: { id: true, talkSec: true } });
  if (!call || call.talkSec <= 0 || !(await canSeeCall(s, call.id))) return NextResponse.json({ error: "Yozuv yo'q" }, { status: 404 });
  const url = await recordUrl(uuid);
  if (!url) return NextResponse.json({ error: "Yozuv topilmadi (onlinePBX'da saqlanmagan yoki muddati o'tgan)" }, { status: 404 });
  return NextResponse.redirect(url, { headers: { "Cache-Control": "private, no-store" } });
}
