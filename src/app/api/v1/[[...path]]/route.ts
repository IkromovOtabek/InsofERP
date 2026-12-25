import type { NextRequest } from "next/server";
import { handleApi } from "@/lib/api/gate";

export const dynamic = "force-dynamic";

/** Tashqi xizmatlar API'si — faqat o'qish. Kalit va ruxsatlar: Sozlamalar → API ulanishlar (`lib/api/gate.ts`). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ path?: string[] }> }) {
  return handleApi(req, (await params).path ?? []);
}
