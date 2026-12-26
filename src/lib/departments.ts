import { db } from "./db";
import { audit } from "./audit";
import { parsePerms, type Perms } from "./auth";
import { applyAccessMany, describePerms } from "./perm-template";
import { guessDepartment, isAssignableDept } from "./orgchart";
import { clashesWithDepartment } from "./positions";
import { Prisma, type Role, type WorkPosition } from "@/generated/prisma";

/**
 * Ruxsatli bo'limlar (`Department`) — direktor yaratadi: nom + tizim bo'limi (rol) asosi + modul ruxsatlari.
 * Biriktirilgan lavozimga rol va ruxsat NUSXALANADI (`WorkPosition.loginRole`/`perms`), shuning uchun login ochish,
 * bosh sahifa, mobil va import mantig'i o'zgarmaydi — hammasi lavozim shablonidan o'qiydi.
 */

const permsJson = (p: Perms) => (Object.keys(p).length ? p : Prisma.DbNull);
const samePerms = (a: Perms, b: Perms) => {
  const key = (p: Perms) => JSON.stringify(Object.keys(p).sort().map((k) => [k, Array.isArray(p[k]) ? [...(p[k] as string[])].sort() : p[k]]));
  return key(a) === key(b);
};
/** Biriktirilgan lavozim tuzilmada ham bo'lim asosi tagida turadi (otdel kadr boshqa joy belgilamagan bo'lsa). */
const orgPlace = (cur: string | null, role: Role) => (!cur && isAssignableDept(role) ? { department: role as string } : {});

/** Shu lavozimlardagi faol login egalari (User.id). */
export async function positionHolders(names: string[]): Promise<string[]> {
  if (!names.length) return [];
  const list = await db.employee.findMany({
    where: { OR: names.map((n) => ({ position: { equals: n, mode: "insensitive" as const } })), isActive: true, user: { isActive: true } },
    select: { userId: true },
  });
  return list.flatMap((e) => (e.userId ? [e.userId] : []));
}

type NewPosition = { name: string; note?: string | null; loginRole?: Role | null; perms?: Perms; departmentId?: string | null };

export const cleanName = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 120);

/** Nom band emasmi — lavozim uchun (tizim bo'limi nomi yoki mavjud lavozim). */
export async function positionNameProblem(name: string): Promise<string | null> {
  if (!name) return "Lavozim nomini yozing";
  if (clashesWithDepartment(name)) return `«${name}» — bo'lim lavozimi, ro'yxatdan tanlang`;
  const dup = await db.workPosition.findFirst({ where: { name: { equals: name, mode: "insensitive" } }, select: { name: true, isActive: true } });
  return dup ? `«${dup.name}» lavozimi allaqachon bor${dup.isActive ? " — ro'yxatdan tanlang" : " (yashirilgan — Ishchi lavozimlar da qaytaring)"}` : null;
}

async function insertPosition(tx: Prisma.TransactionClient, actorId: string, d: NewPosition) {
  const last = await tx.workPosition.findFirst({ orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  const created = await tx.workPosition.create({
    data: {
      name: d.name, note: d.note ?? null, loginRole: d.loginRole ?? null, perms: permsJson(d.perms ?? {}), departmentId: d.departmentId ?? null,
      department: d.loginRole && isAssignableDept(d.loginRole) ? d.loginRole : guessDepartment(d.name),
      sortOrder: (last?.sortOrder ?? 0) + 10,
    },
  });
  await audit(tx, actorId, "CREATE", "WorkPosition", created.id, undefined, { ...created, ruxsat: describePerms(d.perms ?? {}) });
  return created;
}

/** Yangi lavozim (Excel importi va Xodimlar sahifasi). Huquqni chaqiruvchi tekshiradi: rol/ruxsat — faqat direktor. */
export async function createPosition(actorId: string, d: NewPosition): Promise<{ error: string } | { position: WorkPosition }> {
  const bad = await positionNameProblem(d.name);
  if (bad) return { error: bad };
  try {
    return { position: await db.$transaction((tx) => insertPosition(tx, actorId, d)) };
  } catch (e) {
    if (String(e).includes("Unique constraint")) return { error: "Bunday lavozim allaqachon bor" };
    throw e;
  }
}

export type DepartmentInput = {
  name: string; note: string | null; role: Role; perms: Perms;
  /** Biriktiriladigan mavjud lavozimlar (id) va shu bilan birga ochiladigan yangilari (nom) */
  positionIds: string[]; newPositions: string[];
};

/**
 * Bo'limni yaratish / saqlash (faqat direktor — chaqiruvchi tekshiradi). Biriktirilgan lavozimlarga rol va ruxsat
 * ko'chadi, ulardagi login egalariga darhol qo'llanadi (rol almashsa sessiya tugaydi — `applyAccess`). Faqat nom yoki izoh
 * o'zgarsa loginlarga tegilmaydi. Bo'limdan chiqarilgan lavozim oxirgi ruxsatini o'ziniki qilib saqlaydi.
 */
export async function saveDepartmentCore(actorId: string, id: string | null, d: DepartmentInput): Promise<{ error: string } | { id: string; note: string; newPosition?: string }> {
  if (!d.name) return { error: "Bo'lim nomini yozing" };
  if (clashesWithDepartment(d.name)) return { error: `«${d.name}» — tizim bo'limi, boshqa nom bering` };
  const dup = await db.department.findFirst({ where: { name: { equals: d.name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) }, select: { name: true } });
  if (dup) return { error: `«${dup.name}» bo'limi allaqachon bor` };
  const before = id ? await db.department.findUnique({ where: { id }, include: { positions: { select: { id: true, name: true } } } }) : null;
  if (id && !before) return { error: "Bo'lim topilmadi — sahifani yangilang" };
  const fresh = d.newPositions.filter((n, i, a) => a.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i);
  for (const n of fresh) { const bad = await positionNameProblem(n); if (bad) return { error: bad }; }

  const accessChanged = !before || before.role !== d.role || !samePerms(parsePerms(before.perms) ?? {}, d.perms);
  const had = new Set(before?.positions.map((p) => p.id));
  let saved: { id: string; apply: string[]; created: string[] };
  try {
    saved = await db.$transaction(async (tx) => {
      const data = { name: d.name, note: d.note, role: d.role, perms: permsJson(d.perms) };
      const dep = id ? await tx.department.update({ where: { id }, data }) : await tx.department.create({ data });
      const picked = await tx.workPosition.findMany({ where: { id: { in: d.positionIds } } });
      const apply: string[] = [];
      for (const p of picked) {
        if (had.has(p.id) && !accessChanged) continue;
        await tx.workPosition.update({ where: { id: p.id }, data: { departmentId: dep.id, loginRole: d.role, perms: permsJson(d.perms), ...orgPlace(p.department, d.role) } });
        await audit(tx, actorId, "UPDATE", "WorkPosition", p.id,
          { loginRole: p.loginRole, perms: p.perms ?? {}, ruxsat: describePerms(parsePerms(p.perms) ?? {}) },
          { loginRole: d.role, perms: d.perms, ruxsat: describePerms(d.perms), name: p.name, bolim: dep.name });
        apply.push(p.name);
      }
      const off = (before?.positions ?? []).filter((p) => !d.positionIds.includes(p.id));
      if (off.length) await tx.workPosition.updateMany({ where: { id: { in: off.map((p) => p.id) } }, data: { departmentId: null } });
      for (const name of fresh) await insertPosition(tx, actorId, { name, loginRole: d.role, perms: d.perms, departmentId: dep.id });
      await audit(tx, actorId, id ? "UPDATE" : "CREATE", "Department", dep.id,
        before ? { name: before.name, note: before.note, role: before.role, perms: before.perms ?? {}, ruxsat: describePerms(parsePerms(before.perms) ?? {}), lavozimlar: before.positions.map((p) => p.name) } : undefined,
        { name: dep.name, note: dep.note, role: dep.role, perms: d.perms, ruxsat: describePerms(d.perms), lavozimlar: [...picked.map((p) => p.name), ...fresh] });
      return { id: dep.id, apply, created: fresh };
    });
  } catch (e) {
    if (String(e).includes("Unique constraint")) return { error: "Bunday nom allaqachon bor" };
    throw e;
  }
  let note = `«${d.name}» bo'limi saqlandi.`;
  const users = await positionHolders([...saved.apply, ...saved.created]);
  if (users.length) {
    const r = await applyAccessMany(actorId, users, { perms: d.perms, role: d.role }, `bolim:${d.name}`);
    note += ` ${r.changed} ta foydalanuvchiga qo'llandi${r.skipped.length ? `; direktor hisobi o'tkazib yuborildi: ${r.skipped.join(", ")}` : ""}.`;
  }
  return { id: saved.id, note, newPosition: saved.created[0] };
}

/** Bo'limni o'chirish — faqat lavozimi yo'q bo'lsa (lavozim va loginlar egasiz qolmasin). */
export async function deleteDepartmentCore(actorId: string, id: string): Promise<{ error: string } | { note: string }> {
  return db.$transaction(async (tx) => {
    const cur = await tx.department.findUnique({ where: { id }, include: { _count: { select: { positions: true } } } });
    if (!cur) return { error: "Bo'lim topilmadi — sahifani yangilang" };
    if (cur._count.positions) return { error: `«${cur.name}» bo'limida ${cur._count.positions} ta lavozim bor — avval ularni bo'limdan chiqaring` };
    await tx.department.delete({ where: { id } });
    await audit(tx, actorId, "DELETE", "Department", id, { name: cur.name, role: cur.role, perms: cur.perms ?? {} }, undefined);
    return { note: `«${cur.name}» o'chirildi` };
  });
}
