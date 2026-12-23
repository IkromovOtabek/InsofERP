"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAction } from "@/lib/auth";
import { parseForm, type ActionState } from "@/lib/action";
import { archiveTechUnit, saveTechUnit, setTechState, techStateSchema, techUnitSchema } from "@/lib/tech-sheet";

const PATH = "/logistika/tex-sozlik";
const refresh = () => { revalidatePath("/logistika", "layout"); revalidatePath("/drivers"); revalidatePath("/dashboard"); };

export async function setTechStateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "service");
  const r = parseForm(techStateSchema, fd);
  if ("error" in r) return { error: r.error };
  const res = await setTechState(r.data, s.userId);
  if ("error" in res) return { error: res.error };
  refresh();
  return { ok: true };
}

export async function saveTechUnitAction(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await requireAction("logistika", "service");
  const r = parseForm(techUnitSchema, fd);
  if ("error" in r) return { error: r.error, field: r.field };
  const res = await saveTechUnit(id, r.data, s.userId);
  if ("error" in res) return { error: res.error };
  refresh();
  if (id) redirect(PATH);
  return { ok: true };
}

export async function archiveTechUnitAction(id: string): Promise<ActionState> {
  const s = await requireAction("logistika", "service");
  const res = await archiveTechUnit(id, s.userId);
  if ("error" in res) return { error: res.error };
  refresh();
  redirect(PATH);
}
