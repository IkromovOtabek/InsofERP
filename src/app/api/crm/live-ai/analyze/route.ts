import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { hit } from "@/lib/rate-limit";
import { canSeeClient } from "@/lib/crm/scope";
import { liveAiOptions, liveAnalyze, type LiveLine } from "@/lib/crm/live-ai";

/** Jonli yordamchi: suhbatning oxirgi qatorlari → maslahat va narx hisobi (`lib/crm/live-ai.ts`). Daqiqasiga ≤ 8 tahlil */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Kirish kerak" }, { status: 401 });
  if (!canDo(s, "crm", "calls")) return NextResponse.json({ error: "Ruxsat yo'q" }, { status: 403 });
  const opts = await liveAiOptions();
  if (!opts) return NextResponse.json({ error: "Jonli yordamchi o'chiq" }, { status: 409 });
  if (!hit(`live-ai:${s.userId}`, 8, 60_000)) return NextResponse.json({ error: "Juda ko'p so'rov" }, { status: 429 });

  const b = (await req.json().catch(() => null)) as { lines?: unknown; phone?: unknown } | null;
  const lines: LiveLine[] = Array.isArray(b?.lines)
    ? (b.lines as unknown[]).flatMap((l) => {
        const o = l as { who?: unknown; text?: unknown };
        return typeof o?.text === "string" && o.text.trim() ? [{ who: o.who === "op" ? "op" as const : "cl" as const, text: o.text.slice(0, 600) }] : [];
      }).slice(-60)
    : [];
  if (!lines.length) return NextResponse.json({ error: "Matn yo'q" }, { status: 400 });
  const phone = typeof b?.phone === "string" ? b.phone.slice(0, 32) : null;
  try {
    return NextResponse.json({ analysis: await liveAnalyze({ lines, phone, opts, canSee: (id) => canSeeClient(s, id) }) });
  } catch (e) {
    console.error("[live-ai]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Tahlil bo'lmadi" }, { status: 502 });
  }
}
