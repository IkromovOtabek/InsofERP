import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";

/**
 * «Faqat Face ID» davomati (Otabek 2026-12-08): komandada `faceOnlySince` belgilangan bo'lsa (AUP), shu sanadan boshlab
 * uning a'zolari (asosiy komanda yoki qo'shimcha komanda) davomati faqat yuz bilan yoziladi — kiosk (`face-id.ts`) yoki
 * xodimning o'zi telefonda yuz bilan (`self-attendance.ts`; «hududdan tashqarida» ruxsati berilgan bo'lsa — joy rasmi bilan tashqarida ham).
 * Qo'lda yo'llar yopiq: otdel kadr kunlik belgilash, Ish haqi → Tabel katagi va Excel importi, sex / brigadir belgilashi
 * (yuz kadrisiz), «Hammasi keldi». Ta'til / kasallik / dam olish — tasdiqlangan ariza orqali (`requests.ts`) qoladi.
 * Sanadan oldingi kunlar odatdagidek tuzatiladi.
 */

export const FACE_ONLY_NOTE = "davomati faqat Face ID orqali — qo'lda belgilab / tuzatib bo'lmaydi";

type Tx = Prisma.TransactionClient | typeof db;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Xodim → «faqat Face ID» boshlangan sana (YYYY-MM-DD; bir nechta komandada — eng ertasi). Cheklovsizlar kirmaydi. */
export async function faceOnlySince(employeeIds: string[], tx: Tx = db): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!employeeIds.length) return out;
  const rows = await tx.employee.findMany({
    where: { id: { in: employeeIds }, OR: [{ team: { faceOnlySince: { not: null } } }, { extraTeams: { some: { faceOnlySince: { not: null } } } }] },
    select: { id: true, team: { select: { faceOnlySince: true } }, extraTeams: { where: { faceOnlySince: { not: null } }, select: { faceOnlySince: true } } },
  });
  for (const r of rows) {
    const dates = [r.team?.faceOnlySince, ...r.extraTeams.map((t) => t.faceOnlySince)].filter((d): d is Date => !!d).map(iso).sort();
    if (dates[0]) out.set(r.id, dates[0]);
  }
  return out;
}

/** Shu kun qo'lda yozish yopiqmi. */
export const faceOnlyOn = (since: Map<string, string>, employeeId: string, day: string) => {
  const s = since.get(employeeId);
  return !!s && day >= s;
};
