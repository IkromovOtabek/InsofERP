import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { notifyAfter, notifyEmployees } from "@/lib/notify";

/**
 * Brigadir biriktirish — yagona joy (veb "Brigadalar" sahifasi ham, mobil "Xodimlar" ham).
 *
 * Qoida: brigadir — Xodimlar ro'yxatidagi odam; bitta xodim bir vaqtda bitta brigadaga
 * brigadir bo'ladi (yangisiga biriktirilsa eskisidan olinadi), bitta brigadaning esa
 * bitta brigadiri bo'ladi (boshqasi turgan bo'lsa almashtiriladi — javobda aytiladi).
 *
 * Sessiya/ruxsat tekshiruvi va `revalidatePath` — chaqiruvchida.
 */
export type LeaderResult = {
  brigadeId?: string;
  /** Biriktirilgan brigada nomi. */
  brigadeName?: string;
  /** Brigada shu amalda yangi ochildimi. */
  created?: boolean;
  /** Almashtirilgan eski brigadir (bo'lsa). */
  replaced?: string | null;
  /** Xodim brigadirlikdan olingan eski brigada (bo'lsa). */
  freed?: string | null;
  error?: string;
};

type Assign = {
  employeeId: string;
  /** Mavjud brigada — yoki `newBrigade` beriladi. */
  brigadeId?: string;
  newBrigade?: { name: string; phone?: string | null; note?: string | null };
};

export async function setBrigadeLeader(input: Assign, userId: string): Promise<LeaderResult> {
  const emp = await db.employee.findUnique({ where: { id: input.employeeId }, include: { brigades: true } });
  if (!emp) return { error: "Xodim topilmadi" };
  if (!emp.isActive) return { error: "Nofaol xodim brigadir bo'lmaydi" };

  const name = input.newBrigade?.name?.trim();
  if (!input.brigadeId && !name) return { error: "Brigada tanlanmagan" };

  // Mavjud brigada — faol bo'lsin; yangisi — nomi takrorlanmasin
  const target = input.brigadeId
    ? await db.brigade.findUnique({ where: { id: input.brigadeId }, include: { leader: true } })
    : null;
  if (input.brigadeId && !target) return { error: "Brigada topilmadi" };
  if (target && !target.isActive) return { error: "Brigada nofaol — avval yoqing" };
  if (!target) {
    const dup = await db.brigade.findFirst({ where: { name: { equals: name!, mode: "insensitive" } } });
    if (dup) return { error: `"${dup.name}" nomli brigada allaqachon bor — ro'yxatdan tanlang` };
  }
  if (target?.leaderId === emp.id) return { error: `${emp.fullName} allaqachon ${target.name} brigadiri` };

  // Xodim boshqa brigadada brigadir bo'lsa — o'sha bo'shaydi (bitta odam bitta brigadaga)
  const old = emp.brigades.filter((b) => b.id !== target?.id);

  const res = await db.$transaction(async (tx) => {
    const brigade = target
      ? await tx.brigade.update({ where: { id: target.id }, data: { leaderId: emp.id } })
      : await tx.brigade.create({
          data: {
            name: name!,
            leaderId: emp.id,
            phone: input.newBrigade?.phone?.trim() || emp.phone || undefined,
            note: input.newBrigade?.note?.trim() || undefined,
          },
        });
    if (target) await audit(tx, userId, "UPDATE", "Brigade", brigade.id, { leaderId: target.leaderId }, { leaderId: emp.id });
    else await audit(tx, userId, "CREATE", "Brigade", brigade.id, undefined, brigade);

    for (const b of old) {
      await tx.brigade.update({ where: { id: b.id }, data: { leaderId: null } });
      await audit(tx, userId, "UPDATE", "Brigade", b.id, { leaderId: emp.id }, { leaderId: null });
    }
    return brigade;
  });
  // Yangi brigadir ilovada o'z topshiriqlarini ko'radi — tayinlanganini bilsin
  notifyAfter(() => notifyEmployees([emp.id], {
    type: "BRIGADE_LEADER", title: `Siz brigadir etib tayinlandingiz — ${res.name}`, body: "Topshiriqlar va smena ilovadagi «Topshiriqlarim» bo'limida",
  }));

  return {
    brigadeId: res.id,
    brigadeName: res.name,
    created: !target,
    replaced: target?.leader && target.leader.id !== emp.id ? target.leader.fullName : null,
    freed: old.map((b) => b.name).join(", ") || null,
  };
}

/** Xodimni brigadirlikdan olish — brigada o'chmaydi, faqat brigadirsiz qoladi. */
export async function clearBrigadeLeader(employeeId: string, userId: string, brigadeId?: string): Promise<LeaderResult> {
  const emp = await db.employee.findUnique({ where: { id: employeeId }, include: { brigades: true } });
  if (!emp) return { error: "Xodim topilmadi" };
  const list = brigadeId ? emp.brigades.filter((b) => b.id === brigadeId) : emp.brigades;
  if (list.length === 0) return { error: "Bu xodim brigadir emas" };

  await db.$transaction(async (tx) => {
    for (const b of list) {
      await tx.brigade.update({ where: { id: b.id }, data: { leaderId: null } });
      await audit(tx, userId, "UPDATE", "Brigade", b.id, { leaderId: emp.id }, { leaderId: null });
    }
  });
  return { freed: list.map((b) => b.name).join(", ") };
}

/** Brigada rekvizitlari (veb «Brigadalar» formasi va mobil «Brigadani tahrirlash» — bir xil maydonlar). */
/** `isBru` — BRU (beton qorishma uzeli); berilmasa o'zgarmaydi (mobil formada yo'q). */
export type BrigadeData = { name: string; leaderId: string | null; phone: string | null; note: string | null; isBru?: boolean;
  /** Brigada varag'ida fond a'zolarga teng bo'linadi (Ish haqi → Tabel) */
  equalSplit?: boolean;
  /** Boshqa nomlari (`nameKey` ko'rinishida): Excel tabel varag'i nomi, BRU uchun Realizatsiyadagi «Ortilgan joy». undefined — o'zgarmaydi */
  aliases?: string[] };

/**
 * Brigada ochish (`id` = null) yoki tahrirlash — yagona joy (veb `brigades/actions.ts` ham, mobil ilova ham).
 * Ruxsat (`tasks` → `brigade`) va `revalidatePath` — chaqiruvchida.
 */
export async function saveBrigade(id: string | null, d: BrigadeData, userId: string): Promise<{ error: string } | { ok: true; id: string }> {
  // Brigadir — mavjud va ishlayotgan xodim (eskirgan id FK xatosi — 500 berardi; bo'shagan xodim brigadir bo'lmasin)
  if (d.leaderId && !(await db.employee.count({ where: { id: d.leaderId, isActive: true, firedAt: null } }))) {
    return { error: "Brigadir topilmadi yoki ishdan bo'shagan — ro'yxatdan qayta tanlang" };
  }
  const saved = await db.$transaction(async (tx) => {
    if (id) {
      const before = await tx.brigade.findUniqueOrThrow({ where: { id } });
      const after = await tx.brigade.update({ where: { id }, data: d });
      await audit(tx, userId, "UPDATE", "Brigade", id, before, after);
      return after.id;
    }
    const b = await tx.brigade.create({ data: d });
    await audit(tx, userId, "CREATE", "Brigade", b.id, undefined, b);
    return b.id;
  });
  return { ok: true, id: saved };
}

/**
 * Brigadani o'chirish — faqat tarixi yo'q bo'lsa (xato kiritilgan / takror karta). Ishlab chiqarish, tabel, sklad, zayavka, reys
 * yoki kassa yozuvi bor brigada o'chirilmaydi (hujjatlar o'zgarmasin) — «Nofaol qilish». A'zolar brigadasiz qoladi, ish grafigi
 * o'chadi; oldingi holat AuditLog'da.
 */
export async function deleteBrigade(id: string, userId: string): Promise<{ error: string } | { ok: true; name: string }> {
  const b = await db.brigade.findUnique({ where: { id }, include: { _count: { select: {
    items: true, stockItems: true, tasks: true, moves: true, stockMoves: true, ownedMoves: true, defects: true, sheetHours: true,
    sheetOutputs: true, sheetMonths: true, issues: true, autoReceipts: true, cashTxs: true, bruItems: true, loadItems: true, bruTrips: true,
    members: true, extraMembers: true, salesShares: true,
  } } } });
  if (!b) return { error: "Brigada topilmadi" };
  const c = b._count;
  const used: [number, string][] = [
    [c.items + c.stockItems + c.bruItems + c.loadItems, "zayavka qatori"], [c.tasks, "topshiriq"], [c.bruTrips, "reys"],
    [c.stockMoves + c.ownedMoves + c.moves + c.issues + c.autoReceipts, "sklad yozuvi"], [c.defects, "brak"],
    [c.sheetHours + c.sheetOutputs + c.sheetMonths, "tabel yozuvi"], [c.cashTxs, "kassa yozuvi"],
    [c.salesShares, "BRU sotuv taqsimoti"],
  ];
  const has = used.filter(([n]) => n > 0).map(([n, t]) => `${n} ta ${t}`);
  if (has.length) return { error: `«${b.name}» o'chirilmaydi — tarixi bor (${has.join(", ")}). Ishlatilmasin desangiz «Nofaol qilish»ni bosing` };
  await db.$transaction(async (tx) => {
    const before = await tx.brigade.findUniqueOrThrow({ where: { id }, include: { members: { select: { id: true } }, extraMembers: { select: { id: true } } } });
    await tx.brigadeShift.deleteMany({ where: { brigadeId: id } });
    await tx.brigade.delete({ where: { id } }); // a'zolar: brigadeId → null (SetNull), qo'shimcha a'zolik bog'lami o'chadi
    await audit(tx, userId, "DELETE", "Brigade", id, before, undefined);
  });
  return { ok: true, name: b.name };
}

/** Faol BRU lar (zayavkada beton qatori, reysda BRU tanlovi). */
export const activeBrus = () =>
  db.brigade.findMany({ where: { isActive: true, isBru: true, archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } });

/** Faol brigadalar (BRU emas) — Yangi zayavkada dona qatorining ortish joyi. */
export const activeLoadBrigades = () =>
  db.brigade.findMany({ where: { isActive: true, isBru: false }, orderBy: { name: "asc" }, select: { id: true, name: true } });

/** Brigadir tanlash ro'yxati uchun — faol brigadalar, brigadiri bilan. */
export const activeBrigades = () =>
  db.brigade.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, include: { leader: true } });

/**
 * Login qilgan brigadirning brigadalari. Zanjir: User → Employee (`userId`) → Brigade (`leaderId`).
 * Ishlab chiqarish brigada tayinlaganda topshiriq shu brigadaga yoziladi — brigadir ilovada
 * (va vebdagi "Mening topshiriqlarim" sahifasida) aynan shu ro'yxat bo'yicha ko'radi.
 */
export const myBrigades = (userId: string) =>
  db.brigade.findMany({ where: { isActive: true, leader: { userId } }, orderBy: { name: "asc" }, select: { id: true, name: true } });

/** Xodim hozir biror faol brigadaning brigadiri bo'lsa — login berishda rol shundan taxmin qilinadi. */
export const isBrigadeLeader = async (employeeId: string) =>
  !!(await db.brigade.findFirst({ where: { leaderId: employeeId, isActive: true }, select: { id: true } }));
