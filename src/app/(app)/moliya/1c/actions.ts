"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAction } from "@/lib/auth";
import { parseForm, validDate, zOpt, zStr, type ActionState } from "@/lib/action";
import { markOneCDone, saveOneCConfig, saveOneCMap, setPartyInn, skipOneC, unmarkOneC, unskipOneC, type OneCResult } from "@/lib/onec/admin";
import { syncOneC } from "@/lib/onec/sync";

/** 1C bo'limi — `moliya.onec` (buxgalteriya). Har amaldan keyin navbat darhol qayta solishtiriladi. */
async function finish(r: OneCResult, note?: string): Promise<ActionState> {
  if ("error" in r) return { error: r.error };
  await syncOneC();
  revalidatePath("/moliya/1c");
  return { ok: true, note: r.note ?? note };
}

const configSchema = z.object({
  enabled: z.string().optional().transform((v) => v === "on"),
  startDate: zOpt.refine((v) => !v || validDate(v), "Sana noto'g'ri"),
});
export async function saveConfigAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  const r = parseForm(configSchema, fd);
  if ("error" in r) return r;
  // Zavod vaqti bo'yicha kun boshi (server TZ — Asia/Tashkent)
  return finish(await saveOneCConfig({ enabled: r.data.enabled, startDate: r.data.startDate ? new Date(`${r.data.startDate}T00:00:00`) : null }, s.userId), "Saqlandi");
}

const mapSchema = z.object({ key: zStr(), account: zOpt, name: zOpt, needParty: z.string().optional().transform((v) => v === "on") });
export async function saveMapAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  const r = parseForm(mapSchema, fd);
  if ("error" in r) return r;
  return finish(await saveOneCMap({ ...r.data, account: r.data.account ?? "" }, s.userId), "Saqlandi");
}

export async function syncAction(): Promise<ActionState> {
  await requireAction("moliya", "onec");
  const r = await syncOneC();
  revalidatePath("/moliya/1c");
  if (!r) return { ok: true, note: "Hozir solishtirilyapti" };
  const n = r.created + r.updated + r.removed;
  return { ok: true, note: n ? `Yangi ${r.created}, o'zgargan ${r.updated}, olib tashlangan ${r.removed}` : "O'zgarish yo'q" };
}

export async function skipAction(id: string, sig: string, reason: string): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  return finish(await skipOneC(id, sig, reason, s.userId));
}
export async function unskipAction(id: string, sig: string): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  return finish(await unskipOneC(id, sig, s.userId));
}
export async function doneAction(id: string, sig: string): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  return finish(await markOneCDone(id, sig, s.userId));
}
export async function undoneAction(id: string, sig: string): Promise<ActionState> {
  const s = await requireAction("moliya", "onec");
  return finish(await unmarkOneC(id, sig, s.userId));
}

const innSchema = z.object({ type: z.enum(["customer", "supplier"]), id: zStr(), inn: zStr("INN kiriting") });
/** INN mijoz / yetkazuvchi kartasiga yoziladi — shu kartani tahrirlash huquqi ham kerak. */
export async function setInnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAction("moliya", "onec");
  const r = parseForm(innSchema, fd);
  if ("error" in r) return r;
  const s = r.data.type === "customer" ? await requireAction("customers", "edit") : await requireAction("stock", "suppliers");
  const res = await finish(await setPartyInn(r.data.type, r.data.id, r.data.inn, s.userId), "Saqlandi");
  revalidatePath(r.data.type === "customer" ? "/customers" : "/suppliers");
  return res;
}
