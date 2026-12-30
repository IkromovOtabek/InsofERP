import { db } from "@/lib/db";
import { FACE_ONLY_NOTE, faceOnlyOn, faceOnlySince } from "@/lib/hr/face-only";
import { audit } from "@/lib/audit";
import { DEFAULT_SHIFT, dayUtc, markOf, shiftProblem, toMinutes, today } from "@/lib/davomat";
import { lateText, lateToStore } from "@/lib/attendance-time";
import { dayPlan, plansFor } from "@/lib/hr/shifts";
import { notifyLateAfter } from "@/lib/attendance-late";
import type { AttendanceStatus, Prisma } from "@/generated/prisma";
import type { FaceInput } from "@/lib/face-verify";
import { joinBrigade, leaveBrigade } from "@/lib/hr/group-membership";

/**
 * Sex (ishlab chiqarish) tarkibi va uning davomati — veb bosh sahifa, kunlik hisobot va
 * mobil "Sex" ekrani shu bitta joydan o'qiydi.
 *
 * Kim sex xodimi:
 *   · direktor biror ishlab chiqarish brigadasiga taqsimlagan xodim (`Employee.brigadeId`);
 *   · brigadir (brigadaning `leaderId` si);
 *   · lavozimi ishlab chiqarish bo'limiga tegishli — "Ishlab chiqarish", "Ish boshqaruvchi",
 *     "Brigadir" yoki `WorkPosition.department` = PRODUCTION/SUPERVISOR (Operator, Betonchi...).
 * Oxirgi guruhdan brigadaga biriktirilmaganlari — "taqsimlanmagan": direktor ularni brigadaga beradi.
 */

const DEPT_LABELS = ["ishlab chiqarish", "ish boshqaruvchi", "brigadir"];
const PROD_DEPTS = ["PRODUCTION", "SUPERVISOR", "BRIGADIER"];
export const UNASSIGNED = "Taqsimlanmagan";

export type StaffMember = {
  id: string; fullName: string; position: string; phone: string | null;
  brigadeId: string | null; brigade: string | null; leads: boolean;
  /** Qo'shimcha brigadalari (asosiysi — `brigadeId`): shu brigadalar kartasida ham ko'rinadi */
  extraBrigadeIds: string[];
  status: AttendanceStatus | null; checkIn: string | null; checkOut: string | null; note: string | null;
};

const norm = (s: string) => s.trim().toLowerCase();

/** Ishlab chiqarish bo'limiga tegishli lavozim nomlari (kichik harfda). */
async function productionPositions() {
  const work = await db.workPosition.findMany({ where: { department: { in: PROD_DEPTS } }, select: { name: true } });
  return new Set([...DEPT_LABELS, ...work.map((w) => norm(w.name))]);
}

/** Sex xodimlari va tanlangan kundagi davomati (standart — bugun). Tartib: brigada, keyin ism. */
export async function productionStaff(iso = today()) {
  const [positions, employees, brigades, attendance] = await Promise.all([
    productionPositions(),
    db.employee.findMany({
      where: { isActive: true, firedAt: null },
      select: { id: true, fullName: true, position: true, phone: true, brigadeId: true, brigades: { where: { isActive: true }, select: { id: true } }, extraBrigades: { where: { isActive: true }, select: { id: true } } },
      orderBy: { fullName: "asc" },
    }),
    db.brigade.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.attendance.findMany({ where: { date: dayUtc(iso) }, select: { employeeId: true, status: true, checkIn: true, checkOut: true, note: true } }),
  ]);
  const brigadeName = new Map(brigades.map((b) => [b.id, b.name]));
  const att = new Map(attendance.map((a) => [a.employeeId, a]));

  const members: StaffMember[] = employees
    .filter((e) => (e.brigadeId && brigadeName.has(e.brigadeId)) || e.brigades.length > 0 || e.extraBrigades.length > 0 || positions.has(norm(e.position)))
    .map((e) => {
      // Brigadir o'zi boshqaradigan brigadada sanaladi, agar direktor boshqasiga bermagan bo'lsa
      const bid = e.brigadeId && brigadeName.has(e.brigadeId) ? e.brigadeId : e.brigades[0]?.id ?? e.extraBrigades[0]?.id ?? null;
      const a = att.get(e.id);
      return {
        id: e.id, fullName: e.fullName, position: e.position, phone: e.phone,
        brigadeId: bid, brigade: bid ? brigadeName.get(bid)! : null, leads: e.brigades.length > 0,
        extraBrigadeIds: e.extraBrigades.map((b) => b.id).filter((id) => id !== bid),
        status: a?.status ?? null, checkIn: a?.checkIn ?? null, checkOut: a?.checkOut ?? null, note: a?.note ?? null,
      };
    })
    .sort((a, b) => (a.brigade ?? "￿").localeCompare(b.brigade ?? "￿") || Number(b.leads) - Number(a.leads) || a.fullName.localeCompare(b.fullName));

  const cnt = (st: AttendanceStatus) => members.filter((m) => m.status === st).length;
  const groups = [...brigades.map((b) => ({ id: b.id as string | null, name: b.name })), { id: null, name: UNASSIGNED }]
    .map((g) => {
      const list = members.filter((m) => m.brigadeId === g.id || (g.id !== null && m.extraBrigadeIds.includes(g.id)));
      return { ...g, members: list, total: list.length, present: list.filter((m) => m.status === "PRESENT").length };
    })
    .filter((g) => g.total > 0 || g.id !== null);

  return {
    iso,
    members,
    groups,
    brigades,
    total: members.length,
    present: cnt("PRESENT"),
    absent: cnt("ABSENT"),
    sick: cnt("SICK"),
    leave: cnt("LEAVE"),
    dayoff: cnt("DAYOFF"),
    notMarked: members.filter((m) => !m.status).length,
    unassigned: members.filter((m) => !m.brigadeId).length,
  };
}
export type ProductionStaff = Awaited<ReturnType<typeof productionStaff>>;

/**
 * Bir xodimning davomat yozuvi bo'yicha navbat (tranzaksiya oxirigacha): bir vaqtda kelgan ikki "Keldi"
 * (ikki marta bosish, rahbar skaneri + xodimning o'zi) ketma-ket bajariladi — ikkinchisi birinchisining natijasini ko'radi.
 */
export async function lockEmployeeAttendance(tx: Prisma.TransactionClient, employeeId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"attendance:" + employeeId}))`;
}

/** Hozirgi soat "HH:MM" (server mahalliy vaqti). */
export const nowHHMM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

type Mark = {
  status: AttendanceStatus; checkIn?: string | null; checkOut?: string | null; note?: string | null;
  /** "Keldi" yuz bilan tasdiqlangan — kadr fayli (`uploads/employees/`). Qo'lda belgilashda berilmaydi va o'zgarmaydi. */
  facePhoto?: string;
  /** Model ishonchi (0–100) — faqat `facePhoto` bilan birga. */
  faceConfidence?: number;
  /** true — yozishdan oldin (qulf ostida) bugun allaqachon "Keldi" bo'lsa, yozilmaydi (`already` qaytadi). */
  onlyIfNotPresent?: boolean;
  /** Direktor «faqat Face ID» xodimini ham qo'lda tuzatadi (`canMarkAttendance`). */
  fixFaceOnly?: boolean;
};

/**
 * Sex davomatini belgilash — ishlab chiqarish boshlig'i faqat o'z sexining xodimini belgilaydi
 * (otdel kadr tabelidagi yozuvning aynan o'zi: `employeeId + date`).
 * Soat faqat "Keldi" da saqlanadi; kelgan soati berilmasa — hozirgi vaqt.
 */
export async function markProductionAttendance(userId: string, employeeId: string, m: Mark, iso = today()): Promise<{ error: string; already?: boolean } | { ok: true; text: string }> {
  const staff = await productionStaff(iso);
  const e = staff.members.find((x) => x.id === employeeId);
  if (!e) return { error: "Xodim sex tarkibida emas — direktor avval brigadaga taqsimlashi kerak" };
  // AUP («faqat Face ID» komandasi): faqat yuz kadri bilan (mobil `att.face`), qo'lda belgi / ketdi yo'q
  if (!m.facePhoto && !m.fixFaceOnly && faceOnlyOn(await faceOnlySince([employeeId]), employeeId, iso)) return { error: `${e.fullName}: ${FACE_ONLY_NOTE}` };
  const present = m.status === "PRESENT";
  const checkIn = present ? (m.checkIn?.trim() || e.checkIn || nowHHMM()) : null;
  const checkOut = present ? (m.checkOut === undefined ? e.checkOut : m.checkOut?.trim() || null) : null;
  if (checkIn && toMinutes(checkIn) === null) return { error: "Kelgan vaqt noto'g'ri — SS:DD ko'rinishida yozing" };
  if (checkOut && toMinutes(checkOut) === null) return { error: "Ketgan vaqt noto'g'ri — SS:DD ko'rinishida yozing" };
  const tooLong = shiftProblem(checkIn, checkOut);
  if (tooLong) return { error: `${e.fullName}: ${tooLong}` };
  const date = dayUtc(iso);
  // Kechikish — xodim kartasidagi smena bo'yicha (o'zi belgilagandagi qoida bilan bir xil), tabel va ish haqi uchun saqlanadi
  // Smena grafigidagi shu kun (katak bo'lmasa — kartadagi ish grafigi)
  const plan = await dayPlan(employeeId, iso);
  const lateMinutes = present ? lateToStore(checkIn, plan.start) : null;
  const data = {
    status: m.status, checkIn, checkOut, note: m.note === undefined ? e.note : m.note?.trim() || null, markedById: userId, lateMinutes,
    ...(m.facePhoto ? { facePhoto: m.facePhoto, faceVerifiedAt: new Date(), faceConfidence: m.faceConfidence ?? null } : {}),
  };
  const written = await db.$transaction(async (tx) => {
    await lockEmployeeAttendance(tx, employeeId);
    if (m.onlyIfNotPresent) {
      const cur = await tx.attendance.findUnique({ where: { employeeId_date: { employeeId, date } }, select: { status: true } });
      if (cur?.status === "PRESENT") return false;
    }
    const a = await tx.attendance.upsert({ where: { employeeId_date: { employeeId, date } }, create: { employeeId, date, ...data }, update: data });
    await audit(tx, userId, "UPDATE", "Attendance", a.id, e.status ? { status: e.status, checkIn: e.checkIn, checkOut: e.checkOut } : undefined, { xodim: e.fullName, ...data, ...(m.facePhoto ? { yuz: "tasdiqlandi" } : {}) });
    return true;
  });
  if (!written) return { error: `${e.fullName} bugun allaqachon "Keldi" deb belgilangan`, already: true };
  notifyLateAfter(userId, { employeeId, checkIn, lateMinutes, iso });
  return { ok: true, text: `${e.fullName} — ${markOf(m.status).label.toLowerCase()}${checkIn ? ` ${checkIn}` : ""}${checkOut ? `–${checkOut}` : ""}${lateMinutes ? ` (${lateText(lateMinutes)} kechikdi)` : ""}` };
}

/**
 * "Keldi" — yuz bilan (mobil `att.face`). Kamera kadri xodimning ERP'dagi Face ID namunasi bilan (yo'q bo'lsa —
 * faqat `FACE_AI_FALLBACK=true` da profil surati bilan AI orqali) solishtiriladi (`lib/face-verify.ts`); mos kelsa kadr saqlanib davomat yoziladi, aks holda hech narsa yozilmaydi —
 * faqat auditda urinish qoladi (kim, kimni, nima sababdan o'tmadi).
 */
export async function markAttendanceByFace(
  userId: string, employeeId: string, input: FaceInput, iso = today(), opts: { nonce?: unknown } = {},
): Promise<{ error: string; code?: string; status?: number } | { ok: true; text: string; confidence: number }> {
  const { removeEmployeeFile } = await import("@/lib/uploads");
  const { FACE_ENROLL_WHERE, faceVerifyAvailable, saveFacePhoto, verifyFaceRequest } = await import("@/lib/face-verify");
  if (!(await faceVerifyAvailable(employeeId))) return { error: `Xodimning yuzi Face ID'da ro'yxatga olinmagan — otdel kadr ${FACE_ENROLL_WHERE} bo'limida ro'yxatga olsin yoki davomatni direktor qo'lda belgilaydi` };
  const staff = await productionStaff(iso);
  const e = staff.members.find((x) => x.id === employeeId);
  if (!e) return { error: "Xodim sex tarkibida emas — direktor avval brigadaga taqsimlashi kerak" };
  if (e.status === "PRESENT") return { error: `${e.fullName} bugun allaqachon "Keldi" deb belgilangan` };
  // Challenge (nonce; majburiyligi MOBILE_FACE_NONCE_REQUIRED bilan), jonlilik topshirig'i (`frames`;
  // MOBILE_FACE_LIVENESS_REQUIRED bilan majburiy) va yuz — `verifyFaceRequest`
  const r = await verifyFaceRequest(employeeId, `${e.fullName} ning`, input, opts.nonce, { userId });
  if (!r.ok) {
    if (r.mismatch || r.code === "LIVENESS_FAILED") {
      await audit(db, userId, "UPDATE", "Attendance", employeeId, undefined, { xodim: e.fullName, yuz: r.mismatch ? "tasdiqlanmadi" : "jonlilik o'tmadi", ishonch: r.confidence, sabab: r.reason });
    }
    // Eski xulq: kadr mos kelmasa/ishlamasa — kodsiz 400 (ilova matnni ko'rsatadi); boshqalari — aniq kod bilan
    return r.code === "FACE_MISMATCH" || r.code === "FACE_ERROR" ? { error: r.error } : { error: r.error, code: r.code, status: r.status };
  }
  const photo = r.photo;
  // Kadr metadata'siz (EXIF/GPS) qayta kodlanib saqlanadi
  const saved = await saveFacePhoto(employeeId, photo);
  if ("error" in saved) return { error: saved.error };
  // Parallel ikkinchi "Keldi" qulf ostida ko'radi va yozmaydi — kadri diskda yetim qolmasin
  const m = await markProductionAttendance(userId, employeeId, { status: "PRESENT", facePhoto: saved.stored, faceConfidence: r.confidence, onlyIfNotPresent: true }, iso)
    .catch(async (err) => { await removeEmployeeFile(saved.stored); throw err; });
  if ("error" in m) { await removeEmployeeFile(saved.stored); return m; }
  return { ok: true, text: `${m.text} · yuz tasdiqlandi (${r.confidence}%)`, confidence: r.confidence };
}

/** Ketgan vaqtini qo'yish (faqat kelgan xodimga). */
export async function markProductionCheckout(userId: string, employeeId: string, opts: { fixFaceOnly?: boolean } = {}, at = nowHHMM(), iso = today()) {
  const staff = await productionStaff(iso);
  const e = staff.members.find((x) => x.id === employeeId);
  if (!e) return { error: "Xodim sex tarkibida emas" } as const;
  if (e.status !== "PRESENT") return { error: "Avval \"Keldi\" deb belgilang" } as const;
  return markProductionAttendance(userId, employeeId, { status: "PRESENT", checkIn: e.checkIn, checkOut: at, fixFaceOnly: opts.fixFaceOnly }, iso);
}

/**
 * Belgilanmagan sex xodimlarini (yoki faqat berilgan brigadalarnikini) "Keldi" qilish — kelgan vaqti hozir (yoki smena boshi, agar undan oldin bo'lsa).
 * `skipFaceId` — Face ID namunasi bor xodimlar o'tkazib yuboriladi (brigadir: ular faqat yuz bilan "Keldi"); soni `skipped` da.
 */
export async function markAllPresent(userId: string, iso = today(), brigadeIds?: string[], opts: { skipFaceId?: boolean } = {}) {
  const staff = await productionStaff(iso);
  // Brigadir faqat o'z brigadasini belgilaydi
  let left = staff.members.filter((m) => !m.status && (!brigadeIds || (m.brigadeId != null && brigadeIds.includes(m.brigadeId))));
  let skipped = 0;
  if (opts.skipFaceId && left.length) {
    const withFace = new Set((await db.faceTemplate.findMany({ where: { employeeId: { in: left.map((m) => m.id) } }, select: { employeeId: true }, distinct: ["employeeId"] })).map((t) => t.employeeId));
    skipped = left.filter((m) => withFace.has(m.id)).length;
    left = left.filter((m) => !withFace.has(m.id));
  }
  // AUP («faqat Face ID» komandasi) — «Hammasi keldi» ularni belgilamaydi
  if (left.length) {
    const fo = await faceOnlySince(left.map((m) => m.id));
    const n = left.length;
    left = left.filter((m) => !faceOnlyOn(fo, m.id, iso));
    skipped += n - left.length;
  }
  if (!left.length) return { ok: true, count: 0, skipped } as const;
  const now = nowHHMM();
  const checkIn = iso === today() ? ((toMinutes(now) ?? 0) < (toMinutes(DEFAULT_SHIFT.checkIn) ?? 0) ? DEFAULT_SHIFT.checkIn : now) : DEFAULT_SHIFT.checkIn;
  const date = dayUtc(iso);
  const plans = await plansFor(left.map((m) => m.id), iso);
  const lateOf = (id: string) => lateToStore(checkIn, plans.get(id)?.start ?? DEFAULT_SHIFT.checkIn);
  await db.$transaction(async (tx) => {
    for (const m of left) {
      const lateMinutes = lateOf(m.id);
      await tx.attendance.upsert({
        where: { employeeId_date: { employeeId: m.id, date } },
        create: { employeeId: m.id, date, status: "PRESENT", checkIn, markedById: userId, lateMinutes },
        update: { status: "PRESENT", checkIn, markedById: userId, lateMinutes },
      });
    }
    await audit(tx, userId, "UPDATE", "Attendance", iso, undefined, { sex: "hammasi keldi", soni: left.length, checkIn, ...(skipped ? { faceIdOtkazildi: skipped } : {}) });
  });
  notifyLateAfter(userId, left.map((m) => ({ employeeId: m.id, checkIn, lateMinutes: lateOf(m.id), iso })));
  return { ok: true, count: left.length, skipped } as const;
}

/**
 * Direktor: xodimning ASOSIY brigadasini almashtiradi (null — sexdan chiqaradi / taqsimlanmagan). Qo'shimcha brigadalari va
 * komandasi o'zgarmaydi; yangi asosiy brigada qo'shimchalar ichida bo'lsa — u yerdan olinadi.
 */
export async function assignEmployeeBrigade(userId: string, employeeId: string, brigadeId: string | null) {
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, brigadeId: true, isActive: true, extraBrigades: { select: { id: true } } } });
  if (!e || !e.isActive) return { error: "Xodim topilmadi" } as const;
  if (brigadeId && !(await db.brigade.findFirst({ where: { id: brigadeId, isActive: true }, select: { id: true } }))) return { error: "Brigada topilmadi" } as const;
  if (e.brigadeId === brigadeId) return { ok: true } as const;
  const wasExtra = !!brigadeId && e.extraBrigades.some((b) => b.id === brigadeId);
  await db.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: employeeId }, data: { brigadeId, ...(wasExtra ? { extraBrigades: { disconnect: { id: brigadeId! } } } : {}) } });
    await audit(tx, userId, "UPDATE", "Employee", employeeId, { brigadeId: e.brigadeId }, { brigadeId, xodim: e.fullName, ...(wasExtra ? { qoshimchadanAsosiyga: true } : {}) });
  });
  return { ok: true } as const;
}

/**
 * Brigadaga xodim qo'shish («+ Xodim qo'shish»): boshqa brigadadan chiqarilmaydi — asosiy brigadasi bo'lmasa asosiy,
 * bo'lsa qo'shimcha a'zo bo'ladi (bir vaqtda bir nechta brigadada ishlaydi).
 */
export async function addEmployeeToBrigade(userId: string, employeeId: string, brigadeId: string) {
  const [e, b] = await Promise.all([
    db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, isActive: true, firedAt: true } }),
    db.brigade.findFirst({ where: { id: brigadeId, isActive: true }, select: { id: true, name: true } }),
  ]);
  if (!e || !e.isActive || e.firedAt) return { error: "Xodim topilmadi" } as const;
  if (!b) return { error: "Brigada topilmadi" } as const;
  const how = await db.$transaction(async (tx) => {
    const r = await joinBrigade(tx, employeeId, brigadeId);
    if (r !== "already") await audit(tx, userId, "UPDATE", "Employee", employeeId, undefined, { brigada: b.name, azolik: r === "primary" ? "asosiy" : "qo'shimcha", xodim: e.fullName });
    return r;
  });
  return { ok: true, how } as const;
}

/** Xodimni shu brigadadan chiqarish (boshqa brigadalari qoladi; asosiysidan chiqsa — qo'shimchasi asosiyga ko'tariladi). */
export async function removeEmployeeFromBrigade(userId: string, employeeId: string, brigadeId: string) {
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, brigadeId: true } });
  if (!e) return { error: "Xodim topilmadi" } as const;
  const r = await db.$transaction(async (tx) => {
    const x = await leaveBrigade(tx, employeeId, brigadeId);
    if (x.left) await audit(tx, userId, "UPDATE", "Employee", employeeId, { brigadeId: e.brigadeId, chiqdi: brigadeId }, { brigadeId: x.brigadeId, xodim: e.fullName });
    return x;
  });
  if (!r.left) return { error: `${e.fullName} bu brigadada emas — sahifani yangilang` } as const;
  return { ok: true } as const;
}
