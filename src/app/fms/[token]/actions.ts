"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { parseForm } from "@/lib/action";
import { hit, RATE_LIMITED } from "@/lib/rate-limit";
import { connectFmsAccount, fmsInviteValid, FmsError } from "@/lib/fms";

/** `values` — xatoda forma qayta to'ldiriladi (React 19 forma yuborilgach maydonlarni tozalaydi). */
export type ConnectState = { error?: string; ok?: boolean; devices?: { imei: string; name: string; plate: string | null }[]; values?: Record<string, string> } | undefined;

const schema = z.object({
  personName: z.string({ message: "Ismingizni yozing" }).trim().min(3, "Ism va familiyangizni yozing").max(80, "Ism juda uzun"),
  phone: z.string().trim().max(20, "Telefon raqami juda uzun").optional(),
  apiKey: z.string({ message: "API kalitni kiriting" }).trim().min(8, "API kalit juda qisqa").max(200, "API kalit juda uzun")
    .regex(/^[A-Za-z0-9_-]+$/, "API kalitda faqat harf va raqam bo'ladi — bo'sh joysiz nusxalang"),
});

/** Ochiq havola (`/fms/<kalit>`): xodim o'z FMS API kalitini ulaydi. Login yo'q — havola kaliti va IP chegarasi. */
export async function connectFms(token: string, _prev: ConnectState, fd: FormData): Promise<ConnectState> {
  const values = Object.fromEntries(["personName", "phone", "apiKey"].map((k) => [k, String(fd.get(k) ?? "")]));
  if (!(await fmsInviteValid(String(token)))) return { error: "Havola eskirgan — logistikadan yangisini so'rang" };
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "?";
  if (!hit(`fms:ip:${ip}`, 8, 10 * 60_000) || !hit("fms:all", 40, 60_000)) return { error: RATE_LIMITED, values };
  const r = parseForm(schema, fd);
  if ("error" in r) return { error: r.error, values };
  const phone = r.data.phone?.replace(/[^\d+]/g, "") || null;
  try {
    const { devices } = await connectFmsAccount({ personName: r.data.personName, phone, apiKey: r.data.apiKey });
    return { ok: true, devices: devices.map((d) => ({ imei: d.imei, name: d.name, plate: d.plate })) };
  } catch (e) {
    if (e instanceof FmsError) return { error: e.message, values };
    console.error("[fms] ulash", e);
    return { error: "Ulab bo'lmadi — birozdan keyin qayta urinib ko'ring", values };
  }
}
