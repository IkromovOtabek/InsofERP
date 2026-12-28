import { db } from "@/lib/db";
import { dateRu } from "@/lib/format";
import { chatOf, closePending, isoToDate, monthRange, OPEN, repairStats, tashkentHour, tashkentIso, taskInclude, usersWith } from "./core";
import { extraButton, postTask, refreshPost, surelyNotSent } from "./post";
import { dayText, monthText, reminderText } from "./report-text";
import { syncSheet } from "./sheets";
import { botEnabled, registerCommands, sendMessage } from "./tg";

/*
 * Avtomatik xabarlar (Toshkent vaqti), har daqiqalik tekshiruv:
 *   08:00 — bugungi va oldingi kunlardan qolgan ochiq vazifalar guruhga; 16:00 — yakunlanmaganlar; 18:00 — kunlik hisobot; oyning 1-sanasi 08:00 — o'tgan oy statistikasi.
 * Server o'sha paytda o'chiq bo'lsa — yoqilgach yuboriladi (eslatma 18:00 gacha, qolganlari kun oxirigacha).
 * Takrorlanmaslik: har xabar YUBORISHDAN OLDIN bazada band qilinadi (`RepairTask.postedAt`, `RepairNotice.key`);
 * ikki jarayon bir bazada ishlasa (deploy payti) — advisory lock.
 */

const LOCK_KEY = 7_402_061;
const MORNING = 8, REMIND = 16, EVENING = 18;

/** Bir martalik xabar. Telegram aniq olmagan bo'lsa band qilish bekor qilinadi va keyingi daqiqada qayta uriniladi. */
async function once(key: string, send: () => Promise<unknown>): Promise<void> {
  const r = await db.repairNotice.createMany({ data: [{ key }], skipDuplicates: true });
  if (!r.count) return;
  try { await send(); } catch (e) {
    console.error("[remont]", key, e instanceof Error ? e.message : e);
    // 400/403 — chat yopiq yoki bot chiqarib yuborilgan: har daqiqada qayta urinishdan foyda yo'q
    const code = (e as { code?: number }).code;
    if (surelyNotSent(e) && code !== 400 && code !== 403) await db.repairNotice.deleteMany({ where: { key } });
  }
}

export async function remontTick(now = new Date()): Promise<void> {
  await db.$transaction(async (tx) => {
    const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}) AS ok`;
    if (!ok) return;
    for (const id of await closePending()) await refreshPost(id);
    if (botEnabled()) await notices(now);
    await syncSheet(now);
  }, { timeout: 10 * 60_000, maxWait: 10_000 });
}

async function notices(now: Date) {
  const iso = tashkentIso(now), hour = tashkentHour(now), day = isoToDate(iso);
  const group = (await db.repairSettings.findUnique({ where: { id: "main" }, select: { groupChatId: true } }))?.groupChatId ?? null;

  if (hour >= MORNING && group) {
    const tasks = await db.repairTask.findMany({ where: { date: day, postedAt: null, status: { not: "CANCELLED" } }, orderBy: { no: "asc" }, select: { id: true } });
    // Bajarilmay qolganlar har kuni bir marta qayta chiqadi: shu kuni (Toshkent) hali yuborilmagan ochiq vazifalar
    const midnight = new Date(`${iso}T00:00:00+05:00`);
    const left = await db.repairTask.findMany({ where: { date: { lt: day }, status: { in: OPEN }, OR: [{ postedAt: null }, { postedAt: { lt: midnight } }] }, orderBy: [{ date: "asc" }, { no: "asc" }], select: { id: true, postedAt: true } });
    if (tasks.length || left.length) await once(`ertalab:${iso}`, () => sendMessage(group, [`🔧 *Kunlik remont — ${dateRu(day)}*`, `Bugungi vazifalar: ${tasks.length} ta`, left.length ? `⚠️ Oldingi kunlardan qolgan: ${left.length} ta` : "", "\nIsh tugagach foto yoki videoni shu vazifa xabariga *javob (reply)* qilib yuboring.", "Rejada yo'q ish qilinsa, pastdagi tugmani bosing yoki /qoshimcha deb yozing."].filter(Boolean).join("\n"), { inline: extraButton }));
    for (const t of [...tasks.map((x) => ({ id: x.id, postedAt: null })), ...left]) {
      // Telegram rad etsa (masalan daqiqalik limit) — qolganlari keyingi daqiqada, tartib buzilmaydi
      try { await postTask(t.id, group, now, t.postedAt); } catch (e) { console.error("[remont] vazifa yuborilmadi", e instanceof Error ? e.message : e); break; }
    }
  }

  if (hour >= REMIND && hour < EVENING) {
    const open = await db.repairTask.findMany({ where: { date: { lte: day }, status: { in: OPEN } }, orderBy: [{ date: "asc" }, { no: "asc" }], include: taskInclude });
    if (open.length) {
      if (group) await once(`eslatma:${iso}:guruh`, () => sendMessage(group, reminderText(open, iso, true)));
      for (const id of new Set(open.map((t) => t.assigneeId))) {
        const chat = await chatOf(id);
        if (chat) await once(`eslatma:${iso}:${chat}`, () => sendMessage(chat, `${reminderText(open.filter((t) => t.assigneeId === id), iso, false)}\n\nHisobot yuborish: /remont`));
      }
    }
  }

  if (hour >= EVENING) {
    const s = await repairStats(day, day, now);
    const old = await db.repairTask.count({ where: { date: { lt: day }, status: { in: OPEN } } });
    if (s.all.total || old) await broadcast(`kechki:${iso}`, group, dayText(day, s, old));
  }

  if (iso.endsWith("-01") && hour >= MORNING) {
    const ym = new Date(day.getTime() - 86_400_000).toISOString().slice(0, 7);
    const { from, to } = monthRange(ym);
    const s = await repairStats(from, to, now);
    if (s.all.total) await broadcast(`oylik:${ym}`, group, monthText(`${ym.slice(5)}.${ym.slice(0, 4)}`, s));
  }
}

/** Guruhga va «hisobotlarni olish» ruxsati bor foydalanuvchilarga (rahbariyat, bosh mexanik). */
async function broadcast(key: string, group: string | null, text: string) {
  if (group) await once(`${key}:guruh`, () => sendMessage(group, text));
  for (const u of await usersWith("digest")) await once(`${key}:${u.chatId}`, () => sendMessage(u.chatId, text));
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let commandsSet = false; // «/» ro'yxati har ishga tushishda bir marta yangilanadi (deploydan keyin qo'lda buyruq kerak bo'lmasin)

export function startRemontWatch(intervalMs = 60_000) {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    if (!commandsSet && botEnabled()) {
      commandsSet = true;
      registerCommands().catch((e) => { commandsSet = false; console.error("[remont] buyruqlar ro'yxati", e instanceof Error ? e.message : e); });
    }
    remontTick().catch((e) => console.error("[remont]", e)).finally(() => { running = false; });
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 30_000).unref?.();
}
