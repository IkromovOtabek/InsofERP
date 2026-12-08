import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { noteCallIntent } from "@/lib/pbx/attribution";

/** Brauzer telefoni: xodim qo'ng'iroq qildi / javob berdi — umumiy ichki raqamda qo'ng'iroqni unga bog'lash uchun (`lib/pbx/attribution.ts`) */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ ok: false }, { status: 401 });
  if (!canDo(s, "crm", "calls") && !canDo(s, "crm", "contact")) return NextResponse.json({ ok: false }, { status: 403 });
  const b = (await req.json().catch(() => null)) as { phone?: unknown; direction?: unknown } | null;
  const phone = typeof b?.phone === "string" ? b.phone.slice(0, 32) : "";
  const direction = b?.direction === "IN" ? "IN" : "OUT";
  await noteCallIntent(s.userId, phone, direction);
  return NextResponse.json({ ok: true });
}
