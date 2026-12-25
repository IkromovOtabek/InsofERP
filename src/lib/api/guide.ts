import { DEFAULT_DAYS, DEFAULT_LIMIT, HEAVY_MAX_DAYS, HEAVY_PER_MIN, MAX_DAYS, MAX_LIMIT, RESOURCES, SCOPES } from "./scopes";

/** Hamkor dasturchisiga beriladigan qo'llanma — faqat unga ochilgan bo'limlar. Kalit yozilmaydi (alohida beriladi). */
export function guideText(c: { name: string; scopes: string[]; ratePerMin: number; allowedIps: string[] }, origin: string): string {
  const open = RESOURCES.filter((r) => c.scopes.includes(r.scope));
  const fields = SCOPES.filter((s) => s.field && c.scopes.includes(s.key));
  const example = open.find((r) => r.period) ?? open[0];
  return [
    `Insof ERP API: ${c.name}`, "",
    `Manzil: ${origin}/api/v1`,
    "Usul: faqat GET. Javob: JSON (UTF-8). Vaqtlar ISO 8601, UTC.",
    "Sarlavha: Authorization: Bearer <kalit>",
    "Kalitni serverda saqlang: brauzer kodi yoki ilova ichiga qo'ymang.", "",
    "Tekshirish:", `curl -H "Authorization: Bearer <kalit>" ${origin}/api/v1`, "",
    "Ochiq bo'limlar:",
    ...(open.length ? open.map((r) => `- GET /api/v1/${r.key} | ${r.label}${r.period ? ` | davr: ${r.period}` : ""}${r.updated ? " | updated_since bor" : ""}${r.heavy ? ` | daqiqasiga ${HEAVY_PER_MIN} martagacha${r.period ? `, davr ${HEAVY_MAX_DAYS} kungacha` : ""}` : ""}`) : ["- hali yo'q"]),
    ...(fields.length ? ["", "Qo'shimcha ochilgan maydonlar:", ...fields.map((f) => `- ${f.label}`)] : []), "",
    "Filtrlar:",
    `- from, to: 2026-12-01 ko'rinishida, Toshkent kuni. Berilmasa oxirgi ${DEFAULT_DAYS} kun, ko'pi bilan ${MAX_DAYS} kun`,
    "- updated_since: 2026-12-25T10:00:00Z. Shu paytdan beri o'zgarganlar (from/to o'rniga)",
    `- limit: 1 dan ${MAX_LIMIT} gacha, odatda ${DEFAULT_LIMIT}`,
    "- cursor: keyingi sahifa. Oldingi javobdagi next qiymati; null bo'lsa tugagan",
    ...(example ? ["", "Misol:", `curl -H "Authorization: Bearer <kalit>" "${origin}/api/v1/${example.key}${example.period ? "?from=2026-12-01&to=2026-12-25&limit=100" : ""}"`] : []), "",
    'Javob: {"ok":true,"data":[...],"next":null}',
    'Xato: {"ok":false,"error":{"code":"NO_SCOPE","message":"..."}}',
    "Kodlar: 400 filtr noto'g'ri, 401 kalit noto'g'ri yoki uzilgan, 403 ruxsat yoki IP yopiq, 429 juda ko'p so'rov (60 soniya kuting)", "",
    `Tezlik: daqiqasiga ${c.ratePerMin} ta so'rov.${c.allowedIps.length ? ` Faqat shu IP'lardan: ${c.allowedIps.join(", ")}` : ""}`,
  ].join("\n");
}
