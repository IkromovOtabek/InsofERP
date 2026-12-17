"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAction } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { parseForm, zOpt, zStr, type ActionState } from "@/lib/action";
import { joinBrigade, joinTeam, leaveTeam } from "@/lib/hr/group-membership";

/*
 * Otdel kadr → «Komanda va brigadalar»: komanda (svarshiklar va h.k.) — ishlab chiqarish brigadasidan alohida,
 * faqat tarkib, brigadir va kassa hisob-kitobi (Kirim-Chiqim → «Hodimlar bilan hisob-kitob»). Har amal AuditLog'da.
 */

const teamSchema = z.object({
  name: zStr("Komanda nomini yozing").pipe(z.string().max(80, "Nom 80 belgidan oshmasin")),
  leaderId: zOpt,
  phone: zOpt.pipe(z.string().max(40).nullable()),
  note: zOpt.pipe(z.string().max(300, "Izoh 300 belgidan oshmasin").nullable()),
});

export async function saveTeam(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("employees", "teams", ["HR"]);
  const r = parseForm(teamSchema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const memberIds = [...new Set(fd.getAll("memberIds").map(String).filter(Boolean))];
  const leaderId = r.data.leaderId;
  // Brigadir ham komanda a'zosi bo'ladi
  if (leaderId && !memberIds.includes(leaderId)) memberIds.push(leaderId);
  const dup = await db.team.findFirst({ where: { name: { equals: r.data.name, mode: "insensitive" }, ...(id && { id: { not: id } }) }, select: { id: true } });
  if (dup) return { error: `«${r.data.name}» nomli komanda bor`, field: "name" };
  if (memberIds.length) {
    const n = await db.employee.count({ where: { id: { in: memberIds } } });
    if (n !== memberIds.length) return { error: "Tanlangan xodimlardan biri topilmadi" };
  }
  // «Davomat faqat Face ID» sanasi — faqat direktor o'zgartiradi (boshqalarda maydon yuborilmaydi va e'tiborsiz)
  let faceOnly: Date | null | undefined;
  if (s.role === "DIRECTOR" && fd.has("faceOnlySince")) {
    const v = String(fd.get("faceOnlySince") ?? "").trim();
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { error: "Face ID sanasi noto'g'ri", field: "faceOnlySince" };
    faceOnly = v ? new Date(`${v}T00:00:00Z`) : null;
  }
  await db.$transaction(async (tx) => {
    const before = id ? await tx.team.findUnique({ where: { id }, include: { members: { select: { id: true } }, extraMembers: { select: { id: true } } } }) : null;
    if (id && !before) throw new Error("Komanda topilmadi");
    const data = { name: r.data.name, leaderId, phone: r.data.phone, note: r.data.note, ...(faceOnly !== undefined ? { faceOnlySince: faceOnly } : {}) };
    const t = id ? await tx.team.update({ where: { id }, data }) : await tx.team.create({ data });
    // Xodim bir vaqtda bir nechta komanda va brigadada ishlaydi: komandaga qo'shilgan xodim boshqa guruhidan chiqmaydi —
    // asosiy komandasi bo'lmasa asosiy, bo'lsa qo'shimcha a'zo (`lib/hr/group-membership.ts`)
    const cur = new Set([...(before?.members ?? []), ...(before?.extraMembers ?? [])].map((m) => m.id));
    const removed = [...cur].filter((x) => !memberIds.includes(x));
    for (const e of removed) await leaveTeam(tx, e, t.id);
    const extra: string[] = [];
    for (const e of memberIds.filter((x) => !cur.has(x))) if ((await joinTeam(tx, e, t.id)) === "extra") extra.push(e);
    await audit(tx, s.userId, id ? "UPDATE" : "CREATE", "Team", t.id, before ?? undefined, { ...t, memberIds, ...(extra.length ? { qoshimchaAzo: extra } : {}) });
  });
  revalidatePath("/otdel-kadr");
  return { ok: true, note: id ? "Komanda saqlandi" : `«${r.data.name}» komandasi ochildi` };
}

/** Komandani yopish / qayta ochish (o'chirilmaydi — kassa yozuvlari unga bog'langan bo'lishi mumkin). */
export async function setTeamActive(id: string, isActive: boolean): Promise<ActionState> {
  const s = await requireAction("employees", "teams", ["HR"]);
  const r = await db.team.updateMany({ where: { id, isActive: !isActive }, data: { isActive } });
  if (!r.count) return { error: "Komanda topilmadi yoki holati allaqachon o'zgargan" };
  await audit(db, s.userId, "STATUS_CHANGE", "Team", id, { isActive: !isActive }, { isActive });
  revalidatePath("/otdel-kadr");
  return { ok: true };
}

/**
 * Komandani o'chirish — kassa yozuvi bog'lanmagan bo'lsa. A'zolar komandasiz qoladi (tabel/oylik o'z guruhi bo'yicha),
 * oldingi holat AuditLog'da. Kassa yozuvi bor komanda o'chirilmaydi — «Komandani yopish».
 */
export async function deleteTeam(id: string): Promise<ActionState> {
  const s = await requireAction("employees", "teams", ["HR"]);
  const t = await db.team.findUnique({ where: { id }, include: { members: { select: { id: true } }, extraMembers: { select: { id: true } }, _count: { select: { cashTxs: true } } } });
  if (!t) return { error: "Komanda topilmadi" };
  if (t._count.cashTxs) return { error: `«${t.name}» o'chirilmaydi — ${t._count.cashTxs} ta kassa yozuvi bog'langan. Ishlatilmasin desangiz komandani yoping` };
  await db.$transaction(async (tx) => {
    await tx.team.delete({ where: { id } }); // a'zolar: teamId → null (SetNull), qo'shimcha a'zolik bog'lami o'chadi
    await audit(tx, s.userId, "DELETE", "Team", id, t, undefined);
  });
  revalidatePath("/otdel-kadr"); revalidatePath("/ish-haqi");
  return { ok: true, note: `«${t.name}» o'chirildi` };
}

/**
 * Komandani brigadaga aylantirish (PB zavod kabi: oklad + ishlab chiqarish ulushi): shu nomli brigada ochiladi (fond
 * a'zolarga teng bo'linadi — Brigadalar sahifasida o'zgartiriladi), a'zolar va brigadiri brigadaga o'tadi, komanda
 * yopiladi (o'chirilmaydi — kassa yozuvlari bog'langan bo'lishi mumkin). Davomat va tabel soatlari o'zgarmaydi.
 */
export async function teamToBrigade(id: string): Promise<ActionState> {
  const s = await requireAction("employees", "teams", ["HR"]);
  const team = await db.team.findUnique({ where: { id }, include: { members: { where: { firedAt: null }, select: { id: true, fullName: true } }, extraMembers: { where: { firedAt: null }, select: { id: true, fullName: true } } } });
  if (!team || !team.isActive) return { error: "Komanda topilmadi yoki yopilgan" };
  if (await db.brigade.findFirst({ where: { name: { equals: team.name, mode: "insensitive" } }, select: { id: true } })) return { error: `«${team.name}» nomli brigada bor — komanda nomini o'zgartiring` };
  const ids = team.members.map((m) => m.id);
  const res = await db.$transaction(async (tx) => {
    // Shartli: shu orada yopilgan bo'lsa — ikki marta aylantirilmasin
    const closed = await tx.team.updateMany({ where: { id, isActive: true }, data: { isActive: false, leaderId: null } });
    if (!closed.count) return null;
    const b = await tx.brigade.create({ data: { name: team.name, leaderId: team.leaderId, phone: team.phone, note: team.note, equalSplit: true } });
    // Asosiy a'zolar komandadan brigadaga o'tadi (boshqa brigadasi bo'lsa — u qo'shimchaga tushadi), qo'shimchalar — qo'shimcha bo'lib
    for (const m of team.members) {
      await leaveTeam(tx, m.id, id);
      const e = await tx.employee.findUniqueOrThrow({ where: { id: m.id }, select: { brigadeId: true } });
      await tx.employee.update({ where: { id: m.id }, data: { brigadeId: b.id, ...(e.brigadeId ? { extraBrigades: { connect: { id: e.brigadeId } } } : {}) } });
    }
    for (const m of team.extraMembers) { await leaveTeam(tx, m.id, id); await joinBrigade(tx, m.id, b.id); }
    await audit(tx, s.userId, "CREATE", "Brigade", b.id, undefined, { ...b, komandadan: team.name, azolar: team.members.map((m) => m.fullName) });
    await audit(tx, s.userId, "STATUS_CHANGE", "Team", id, { isActive: true }, { isActive: false, brigadagaAylandi: b.id });
    return b;
  });
  if (!res) return { error: "Komanda holati o'zgargan — sahifani yangilang" };
  revalidatePath("/otdel-kadr"); revalidatePath("/brigades"); revalidatePath("/ish-haqi");
  return { ok: true, note: `«${team.name}» brigadaga aylandi — ${ids.length} a'zo, fond teng bo'linadi` };
}
