import { z } from "zod";
import type { LiveOpts } from "@/lib/crm/live-ai";

/** Birinchi 10 soniya faqat shu ichki raqamdagi mijoz mas'uliga ajratiladi. */
export const OWNER_RING_MS = 10_000;

export function ringWaitMs(ownerId: string | null, userId: string, startedAt: number, now = Date.now()) {
  return !ownerId || ownerId === userId ? 0 : Math.max(0, Math.min(OWNER_RING_MS, startedAt + OWNER_RING_MS - now));
}

// Brauzer erkin JSON-RPC yoki Verto loginini yubora olmaydi. Dialogni server o'zi tuzadi.
const id = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
const sdp = z.string().min(1).max(64_000);
export const phoneRequest = z.object({
  peer: z.string().uuid(),
  command: z.discriminatedUnion("action", [
    z.object({ action: z.literal("call"), id, number: z.string().regex(/^[0-9#*]{1,40}$/), sdp }),
    z.object({ action: z.literal("answer"), id, sdp }),
    z.object({ action: z.literal("bye"), id }),
    z.object({ action: z.literal("hold"), id, held: z.boolean() }),
    z.object({ action: z.literal("dtmf"), id, digit: z.string().regex(/^[0-9*#]$/) }),
  ]),
});
export type PhoneCommand = z.infer<typeof phoneRequest>["command"];
export type PhoneEvent =
  | { type: "connecting"; ext: string; peer: string; liveOpts: LiveOpts | null }
  | { type: "ready" | "ping" | "off" }
  | { type: "error"; message: string; retry: boolean }
  | { type: "invite"; id: string; number: string; sdp: string; backup: boolean }
  | { type: "media" | "answer"; id: string; sdp?: string }
  | { type: "bye"; id: string; cause: string }
  | { type: "dismiss"; id: string };
