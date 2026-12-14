"use server";

import { revalidatePath } from "next/cache";
import { requirePage } from "@/lib/page-guard";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { rateStaff } from "@/lib/bi/staff";
import type { ActionState } from "@/lib/action";

/** «Hozir baholash» — bugungi baholarni qayta hisoblaydi (kechki avtomatik baholash ham shu kunnikini almashtirmaydi) */
export async function rateStaffNow(): Promise<ActionState> {
  const s = await requirePage("/bi-tahlil/xodimlar");
  const r = await rateStaff();
  await audit(db, s.userId, "CREATE", "StaffRating", r.day.toISOString().slice(0, 10), undefined, { rated: r.rated, byAi: r.byAi, manual: true });
  revalidatePath("/bi-tahlil/xodimlar", "layout");
  return { ok: true, note: r.byAi ? `${r.rated} xodim baholandi (AI)` : `${r.rated} xodim baholandi — AI ulanmagan, formula bo'yicha` };
}
