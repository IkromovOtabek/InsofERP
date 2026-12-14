import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { pathAllowed } from "@/lib/nav";
import { fmsLivePoints } from "@/lib/fms";

export const dynamic = "force-dynamic";

/** FMS GPS-trekerlarining oxirgi joylashuvi — «GPS / Monitoring» xaritasi 15 s da o'qiydi (`lib/fms.ts`). */
export async function GET() {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!pathAllowed("/logistika/monitoring", s.role, s.perms) && !pathAllowed("/logistika/gps-fms", s.role, s.perms)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  return NextResponse.json({ points: await fmsLivePoints() });
}
