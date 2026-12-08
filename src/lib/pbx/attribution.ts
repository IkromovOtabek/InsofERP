import { db } from "@/lib/db";

/**
 * Umumiy ichki raqam (bitta onlinePBX telefoni bir nechta xodimda): qo'ng'iroq kimniki ekanini aniqlash.
 * onlinePBX faqat ichki raqamni beradi. Shuning uchun xodim ERP'dan qo'ng'iroq qilganda yoki brauzer telefonida javob berganda
 * «niyat» (`CrmCallIntent`) yoziladi va onlinePBX qo'ng'irog'i shu tashqi raqam + vaqt bo'yicha o'sha xodimga bog'lanadi.
 * Topilmasa — mijozning mas'uli (shu raqamdagi xodimlardan bo'lsa), bo'lmasa — hech kimga (umumiy navbat).
 */

const tailOf = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-9);
/** Niyatdan qo'ng'iroq boshlanishigacha kutiladigan oraliq: oldin 5 daqiqa, keyin 1 daqiqa (soat farqi) */
const BEFORE_MS = 5 * 60_000;
const AFTER_MS = 60_000;

export async function noteCallIntent(userId: string, phone: string | null | undefined, direction: "OUT" | "IN"): Promise<void> {
  const tail = tailOf(phone);
  if (tail.length < 9) return;
  await db.crmCallIntent.create({ data: { userId, tail, direction } });
  // Eskilari (1 kundan oldingi) tozalanadi — jadval o'smasin
  if (Math.random() < 0.05) await db.crmCallIntent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
}

/**
 * Qo'ng'iroq egasi. `ext` bitta xodimda bo'lsa — o'sha (avvalgidek). Bir nechtasida bo'lsa — niyat, keyin mijoz mas'uli.
 * O'tkazib yuborilgan qo'ng'iroqda niyat qaralmaydi (hech kim javob bermagan).
 */
export async function resolveCallUser(p: {
  ext: string | null; phone: string | null; direction: string; startedAt: Date; customerId?: string | null;
}): Promise<string | null> {
  if (!p.ext) return null;
  const users = await db.user.findMany({ where: { pbxExt: p.ext }, orderBy: { isActive: "desc" }, select: { id: true, isActive: true } });
  if (users.length <= 1) return users[0]?.id ?? null;
  const ids = users.filter((u) => u.isActive).map((u) => u.id);

  const tail = tailOf(p.phone);
  if (tail.length === 9 && p.direction !== "MISSED") {
    const it = await db.crmCallIntent.findFirst({
      where: {
        tail, userId: { in: ids }, direction: p.direction === "OUT" ? "OUT" : "IN",
        createdAt: { gte: new Date(p.startedAt.getTime() - BEFORE_MS), lte: new Date(p.startedAt.getTime() + AFTER_MS + 30 * 60_000) },
      },
      orderBy: { createdAt: "desc" }, select: { userId: true },
    });
    if (it) return it.userId;
  }
  if (p.customerId) {
    const c = await db.customer.findUnique({ where: { id: p.customerId }, select: { ownerId: true } });
    if (c?.ownerId && ids.includes(c.ownerId)) return c.ownerId;
  }
  return null;
}
