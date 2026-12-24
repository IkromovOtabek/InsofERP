import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { hit } from "@/lib/rate-limit";
import { liveAiReady } from "@/lib/crm/live-ai";
import { SttBalanceError, SttError, transcribe } from "@/lib/telegram/stt";

/**
 * Jonli yordamchi: brauzer telefonidan ~8 soniyalik ovoz bo'lagi (operator yoki mijoz tomoni) → matn.
 * Faqat qo'ng'iroq qila oladigan xodim, yoqilgan korxonada; bo'lak ≤ 2 MB; daqiqasiga ≤ 30 bo'lak (ikki tomon × 8 s ≈ 15).
 */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Kirish kerak" }, { status: 401 });
  if (!canDo(s, "crm", "calls")) return NextResponse.json({ error: "Ruxsat yo'q" }, { status: 403 });
  if (!(await liveAiReady())) return NextResponse.json({ error: "Jonli yordamchi o'chiq" }, { status: 409 });
  if (!hit(`live-stt:${s.userId}`, 30, 60_000)) return NextResponse.json({ error: "Juda ko'p so'rov" }, { status: 429 });

  const fd = await req.formData().catch(() => null);
  const file = fd?.get("audio");
  if (!(file instanceof Blob) || file.size < 500) return NextResponse.json({ text: "" });
  if (file.size > 2 * 1024 * 1024) return NextResponse.json({ error: "Bo'lak juda katta" }, { status: 413 });
  const mime = file.type || "audio/webm";
  const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
  try {
    const r = await transcribe(new Uint8Array(await file.arrayBuffer()), { path: `seg.${ext}`, mime, mixed: true });
    return NextResponse.json({ text: r.text.slice(0, 2000) });
  } catch (e) {
    // Jim bo'lak — xato emas
    if (e instanceof SttError && /matn ajratilmadi/.test(e.message)) return NextResponse.json({ text: "" });
    // Balans tugagan — jurnalga `stt.ts` bir marta yozadi
    if (e instanceof SttBalanceError) return NextResponse.json({ error: e.message }, { status: 402 });
    console.error("[live-stt]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Ovoz matnga o'girilmadi" }, { status: 502 });
  }
}
