/**
 * Eski kassa transport chiqimlarini mashinaga bog'lash — bir martalik. Kassada «Mashina» maydoni (2026-12-17) bo'lmagan
 * paytda yozilgan transport chiqimlari Hisob varag'ida «Mashina yo'q» qatorida turibdi; izohda / kontragentda davlat
 * raqami (to'liq yoki uning 3 raqamli qismi, masalan «592 benzin») yozilgan bo'lsa — o'sha mashinaga bog'lanadi.
 * Qoida kassa importidagi «Mashina» ustuni bilan bir xil (`vehicleMatcher`, `lib/cash-entry.ts`).
 *
 *   ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx scripts/kassa-mashina-boglash.ts          (faqat ro'yxat)
 *   ENV_FILE=/var/www/insof-erp/tenants/<slug>.env npx tsx scripts/kassa-mashina-boglash.ts --yes    (yozish)
 *   ... --dan 2026-11-01   — shu sanadan (sukut: 2026-11-01, logistika alohida hisobi boshlangan kun)
 *
 * Faqat aniq hollar: matnda bitta mashina topilsa. Bir nechta mashina (masalan «538, 648, 092 zapravka») yoki hech biri —
 * tegilmaydi, ro'yxatda alohida chiqadi (kerak bo'lsa kassada qo'lda tanlanadi). Raqamdan keyin darhol harf bo'lsa
 * («600l», «14dan») — raqam emas, miqdor deb olinadi. Hujjatga bog'langan (refType) va mashinasi bor yozuvga tegilmaydi.
 * Har o'zgarish AuditLog'ga UPDATE. Oldin pg_dump zaxira oling.
 */
import { loadEnv } from "./env";
loadEnv();

async function main() {
  const { db } = await import("@/lib/db");
  const { auditMany } = await import("@/lib/audit");
  const { vehicleMatcher } = await import("@/lib/cash-entry");
  const { transportCashNames } = await import("@/lib/logistics-finance");
  const { money } = await import("@/lib/format");
  const { dbLabel } = await import("./demo-guard");
  const confirmed = process.argv.includes("--yes");
  const i = process.argv.indexOf("--dan");
  const since = i > 0 && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[i + 1] ?? "") ? new Date(`${process.argv[i + 1]}T00:00:00`) : new Date(2026, 10, 1);

  const [names, vehicles] = await Promise.all([transportCashNames(), db.vehicle.findMany({ select: { id: true, plate: true } })]);
  const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
  const match = vehicleMatcher(vehicles);
  const txs = await db.cashTransaction.findMany({
    where: { cancelledAt: null, type: "EXPENSE", refType: null, vehicleId: null, date: { gte: since }, OR: [{ category: { in: names } }, { subCategory: { in: names } }] },
    orderBy: { date: "asc" },
    select: { id: true, date: true, amount: true, category: true, subCategory: true, counterparty: true, note: true },
  });

  // Matndagi nomzodlar: to'liq raqam (harf + raqam, kamida 5 belgi) va alohida turgan 3 raqam (orqasidan harf yopishmagan)
  const candidates = (text: string): Set<string> => {
    const found = new Set<string>();
    const norm = text.toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/g, "");
    for (const v of vehicles) { const k = v.plate.toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/g, ""); if (k.length >= 5 && norm.includes(k)) found.add(v.id); }
    if (found.size) return found;
    for (const m of text.matchAll(/(?<![\d.,])(\d{3})(?![\d.,]*\d)(?![A-Za-zА-Яа-яЁёʻ'])/g)) {
      const id = match(m[1]);
      if (id) found.add(id);
      else if (id === null) found.add(`?${m[1]}`);
    }
    return found;
  };

  const fmtD = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const line = (t: (typeof txs)[number]) => `${fmtD(t.date)}  ${money(Number(t.amount)).padStart(16)}  ${[t.subCategory ?? t.category, t.counterparty, t.note].filter(Boolean).join(" · ").slice(0, 90)}`;
  const hits: { tx: (typeof txs)[number]; vehicleId: string }[] = [];
  const many: { tx: (typeof txs)[number]; c: string[] }[] = [];
  let noneSum = 0, none = 0;
  for (const t of txs) {
    const c = [...candidates(`${t.note ?? ""} ${t.counterparty ?? ""}`)];
    if (c.length === 1 && !c[0]!.startsWith("?")) hits.push({ tx: t, vehicleId: c[0]! });
    else if (c.length) many.push({ tx: t, c });
    else { none++; noneSum += Number(t.amount); }
  }

  console.log(`Baza: ${dbLabel()}. ${fmtD(since)} dan mashinasiz transport chiqimi: ${txs.length} ta, ${money(txs.reduce((s, t) => s + Number(t.amount), 0))}\n`);
  console.log(`BOG'LANADI — ${hits.length} ta, ${money(hits.reduce((s, h) => s + Number(h.tx.amount), 0))}:`);
  for (const h of hits) console.log(`  ${line(h.tx)}  →  ${plate.get(h.vehicleId)}`);
  console.log(`\nNOANIQ (bir nechta mashina) — ${many.length} ta, tegilmaydi:`);
  for (const m of many) console.log(`  ${line(m.tx)}  →  ${m.c.map((x) => (x.startsWith("?") ? `${x.slice(1)} (bir nechta)` : plate.get(x))).join(", ")}`);
  console.log(`\nRAQAM YO'Q — ${none} ta, ${money(noneSum)}: «Mashina yo'q» da qoladi (yoqilg'isi oy bo'yicha zapravkalarga taqsimlanadi)`);
  if (!hits.length) return;
  if (!confirmed) { console.log("\nYozish uchun --yes bilan qayta ishga tushiring."); return; }

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi — AuditLog uchun foydalanuvchi kerak");
  const done = await db.$transaction(async (tx) => {
    const changed: { id: string; before: unknown; after: unknown }[] = [];
    for (const h of hits) {
      // Shartli: oraliqda qo'lda mashina tanlangan / bekor qilingan bo'lsa — tegilmaydi
      const r = await tx.cashTransaction.updateMany({ where: { id: h.tx.id, vehicleId: null, refType: null, cancelledAt: null }, data: { vehicleId: h.vehicleId } });
      if (r.count) changed.push({ id: h.tx.id, before: { vehicleId: null }, after: { vehicleId: h.vehicleId, plate: plate.get(h.vehicleId), via: "kassa-mashina-boglash" } });
    }
    await auditMany(tx, director.id, "UPDATE", "CashTransaction", changed);
    return changed.length;
  }, { timeout: 60_000 });
  console.log(`\nYozildi: ${done} ta yozuv mashinaga bog'landi.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
