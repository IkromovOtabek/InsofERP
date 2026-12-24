import { handleRepairUpdate } from "@/lib/remont/bot";
import { botEnabled } from "@/lib/remont/tg";
import { receiveUpdate } from "@/lib/telegram/receive";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Remont boti webhook'i (`REMONT_BOT_TOKEN`); o'rnatish: `npm run remont:webhook -- https://<domen>`. */
export const POST = (req: Request) => receiveUpdate(req, botEnabled(), handleRepairUpdate);
