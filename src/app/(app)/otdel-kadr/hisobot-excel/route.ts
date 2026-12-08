import { NextResponse, type NextRequest } from "next/server";
import { canExportExcel } from "@/lib/perm-buttons";
import { requirePage, requireRoles } from "@/lib/page-guard";
import { hrReportXlsx } from "@/lib/hr/reports";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /otdel-kadr/hisobot-excel?oy=YYYY-MM — kadr hisoboti (12 oy, lavozimlar, bo'shatish sabablari). */
export async function GET(req: NextRequest) {
  const s = await requirePage("/otdel-kadr");
  if (!canExportExcel(s, "/otdel-kadr")) return new NextResponse("Excel yuklab olish ruxsati yo'q", { status: 403 });
  await requireRoles(["HR"], { module: "employees" });
  const { file, name } = await hrReportXlsx(req.nextUrl.searchParams.get("oy"));
  return new NextResponse(new Uint8Array(file), {
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}"`, "content-length": String(file.length), "cache-control": "no-store" },
  });
}
