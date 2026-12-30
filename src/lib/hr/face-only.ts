import type { Prisma, Role } from "@/generated/prisma";
import { db } from "@/lib/db";

/**
 * «Faqat Face ID» davomati (Otabek 2026-12-08): komandada `faceOnlySince` belgilangan bo'lsa (AUP), shu sanadan boshlab
 * uning a'zolari (asosiy komanda yoki qo'shimcha komanda) davomati faqat yuz bilan yoziladi — kiosk (`face-id.ts`) yoki
 * xodimning o'zi telefonda yuz bilan (`self-attendance.ts`; «hududdan tashqarida» ruxsati berilgan bo'lsa — joy rasmi bilan tashqarida ham).
 * Qo'lda yo'llar yopiq: otdel kadr kunlik belgilash, Ish haqi → Tabel katagi va Excel importi, sex / brigadir belgilashi
 * (yuz kadrisiz), «Hammasi keldi». Ta'til / kasallik / dam olish — tasdiqlangan ariza orqali (`requests.ts`) qoladi.
 * Sanadan oldingi kunlar odatdagidek tuzatiladi.
 * Istisno — direktor (Otabek 2026-12-23): kunlik davomat va tabel katagini qo'lda tuzatadi (`canFixFaceOnly`); Excel importi unga ham yopiq.
 */

export const FACE_ONLY_NOTE = "davomati faqat Face ID orqali — qo'lda faqat direktor tuzatadi";

/** «Faqat Face ID» xodimining davomatini qo'lda tuzatish — faqat direktor. */
export const canFixFaceOnly = (who: { role: Role }) => who.role === "DIRECTOR";

/**
 * Davomatni qo'lda belgilash (keldi / ketdi / kelmadi, tabel soati, Excel importi) — faqat direktor (Otabek 2026-12-30).
 * Yuz bilan o'tish (kiosk, xodimning telefoni, rahbar skaneri) va tasdiqlangan ta'til/kasallik arizasi bunga kirmaydi.
 */
export const canMarkAttendance = (who: { role: Role }) => who.role === "DIRECTOR";
export const MARK_ONLY_DIRECTOR = "Davomatni qo'lda faqat direktor belgilaydi — xodim Face ID orqali o'tadi";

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
