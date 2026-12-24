import { readFile } from "fs/promises";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { pathAllowed } from "@/lib/nav";
import { KIND_MIME, repairPhotoPath, type FileKind } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/** GET /remont/surat/[name] — hisobot fotosi (Google jadvaldagi havola ham shu): faqat remont bo'limini ko'radiganlarga. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const s = await getSession();
  if (!s || !pathAllowed("/remont", s.role, s.perms)) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { name } = await params;
  const p = repairPhotoPath(name);
  if (!p || !(await db.repairReport.count({ where: { photos: { has: name } } }))) return NextResponse.json({ error: "Surat topilmadi" }, { status: 404 });
  let body: Buffer;
  try { body = await readFile(p); } catch { return NextResponse.json({ error: "Fayl diskda topilmadi" }, { status: 404 }); }
  return new NextResponse(new Uint8Array(body), {
    headers: { "Content-Type": KIND_MIME[p.slice(p.lastIndexOf(".") + 1) as FileKind] ?? "image/jpeg", "Content-Length": String(body.length), "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
