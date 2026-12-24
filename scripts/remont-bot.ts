/**
 * Remont nazorati boti (`REMONT_BOT_TOKEN`).
 *   npm run remont:bot                               # lokal: long polling
 *   npm run remont:webhook -- https://erp.domen.uz   # server: webhook o'rnatish
 *   npm run remont:webhook                           # holat
 */
import { loadEnv } from "./env";
loadEnv();

import { getMe, getUpdates, getWebhookInfo, setMyCommands, setWebhook, TelegramError } from "../src/lib/telegram/api";
import { handleRepairUpdate } from "../src/lib/remont/bot";
import { REPAIR_COMMANDS, repairToken } from "../src/lib/remont/tg";

async function main() {
  const token = repairToken();
  if (!token) { console.error("REMONT_BOT_TOKEN yo'q. @BotFather dan yangi bot oching va tokenni .env ga yozing."); process.exit(1); }
  const [mode, base] = process.argv.slice(2);
  const me = await getMe(token);

  if (mode === "webhook") {
    if (!base) {
      const info = await getWebhookInfo(token);
      console.log(`Bot: @${me.username}\nWebhook: ${info.url || "o'rnatilmagan"}\nNavbatdagi update: ${info.pending_update_count}${info.last_error_message ? `\nOxirgi xato: ${info.last_error_message}` : ""}`);
      return;
    }
    if (!base.startsWith("https://")) { console.error("Telegram faqat HTTPS manzilni qabul qiladi."); process.exit(1); }
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!secret) { console.error("TELEGRAM_WEBHOOK_SECRET yo'q (.env). Yarating: openssl rand -hex 24"); process.exit(1); }
    const url = `${base.replace(/\/+$/, "")}/api/telegram/remont`;
    await setWebhook(url, secret, token);
    await setMyCommands(REPAIR_COMMANDS, token);
    console.log(`@${me.username}: webhook o'rnatildi: ${url}`);
    return;
  }

  // Serverda webhook ishlab turgan botni tasodifan uzib qo'ymaslik uchun
  const { url } = await getWebhookInfo(token);
  if (url) { console.error(`Bu bot serverga ulangan (${url}). Lokal sinov uchun boshqa bot tokenini ishlating.`); process.exit(1); }
  await setMyCommands(REPAIR_COMMANDS, token);
  console.log(`Remont boti ishga tushdi: @${me.username}. To'xtatish: Ctrl+C`);
  let offset = 0;
  for (;;) {
    try {
      for (const u of await getUpdates(offset, 30, token)) {
        offset = u.update_id + 1;
        handleRepairUpdate(u).catch((e) => console.error("[remont]", e));
      }
    } catch (e) {
      if (e instanceof TelegramError && e.code === 409) { console.error("Bot boshqa joyda ham ishlayapti (409)."); process.exit(1); }
      console.error("[getUpdates]", e instanceof Error ? e.message : e);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
