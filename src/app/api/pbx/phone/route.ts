import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { phoneCreds } from "@/lib/pbx/secret";

/** Brauzer telefoni uchun ulanish ma'lumoti — faqat o'zining ichki raqami (parol bilan), keshlanmaydi */
export async function GET() {
  const s = await getSession();
  if (!s) return NextResponse.json({ creds: null }, { status: 401 });
  if (!canDo(s, "crm", "calls")) return NextResponse.json({ creds: null }, { status: 403 });
  return NextResponse.json({ creds: await phoneCreds(s.userId) }, { headers: { "Cache-Control": "private, no-store" } });
}
