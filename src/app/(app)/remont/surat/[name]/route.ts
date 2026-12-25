import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { pathAllowed } from "@/lib/nav";
import { serveMediaFile } from "@/lib/smm/media";
import { isRepairVideo, KIND_MIME, repairMediaPath, type FileKind } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/** GET /remont/surat/[name] — hisobot fotosi yoki videosi (Google jadvaldagi havola ham shu): faqat remont bo'limini ko'radiganlarga. */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const s = await getSession();
  if (!s || !pathAllowed("/remont", s.role, s.perms)) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { name } = await params;
  const p = repairMediaPath(name);
  if (!p || !(await db.repairReport.count({ where: { photos: { has: name } } }))) return NextResponse.json({ error: "Fayl topilmadi" }, { status: 404 });
  const mime = isRepairVideo(name) ? "video/mp4" : KIND_MIME[name.slice(name.lastIndexOf(".") + 1) as FileKind] ?? "image/jpeg";
  return serveMediaFile(p, mime, req, "private, max-age=86400");
}
