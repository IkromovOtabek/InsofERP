import type { Role } from "@/generated/prisma";
import type { Perms } from "./auth";
import { pathAllowed } from "./nav";

/**
 * Bosh sahifa bloklari katalogi (lavozim bo'yicha bosh sahifa, `WorkPosition.homeBlocks`).
 * Har blok bitta bo'limga tegishli (`path`): xodimga shu yo'l yopiq bo'lsa — blok ko'rsatilmaydi va lavozim
 * sozlamasida tanlovda ham chiqmaydi. Ko'rinishi — `app/(app)/dashboard/home-blocks.tsx`.
 * Katta bloklar — bo'limning o'z bosh sahifasi butunligicha; kichiklari — shu yerda yig'ilgan qisqa ko'rinish.
 */
export type HomeBlockDef = { key: string; label: string; group: string; path: string; hint: string };

export const HOME_BLOCKS: HomeBlockDef[] = [
  { key: "crm_due", label: "Aloqa qilish kerak", group: "Sotuv CRM", path: "/crm", hint: "Bugun va muddati o'tgan aloqalar, qo'ng'iroq tugmasi bilan" },
  { key: "crm_tasks", label: "Mening vazifalarim", group: "Sotuv CRM", path: "/crm/vazifalar", hint: "Bajarilmagan CRM vazifalari, muddati bo'yicha" },
  { key: "crm_calls", label: "Bugungi qo'ng'iroqlar", group: "Sotuv CRM", path: "/crm/callcenter", hint: "Chiquvchi, kiruvchi, o'tkazib yuborilgan, gaplashilgan" },
  { key: "crm_deals", label: "Ochiq sdelkalar", group: "Sotuv CRM", path: "/crm/sdelkalar", hint: "Ochiq sdelkalar soni va summasi" },
  { key: "orders_today", label: "Bugungi zayavkalar", group: "Sotuv", path: "/orders", hint: "Bugun yetkaziladigan va bloklangan zayavkalar" },
  { key: "finance_today", label: "Moliya: bugun", group: "Moliya", path: "/payments", hint: "Pul qoldiqlari, kirim-chiqim, sotuv, qarzlar (direktor «Bugun» paneli)" },
  { key: "production", label: "Ishlab chiqarish", group: "Ishlab chiqarish", path: "/production", hint: "Ishlab chiqarish bo'limi bosh sahifasi" },
  { key: "warehouse", label: "Sklad", group: "Sklad", path: "/stock", hint: "Xomashyo holati, brigadaga berilmagan mahsulot" },
  { key: "procurement", label: "Snabjeniye", group: "Sklad", path: "/snabjeniye", hint: "Ta'minot holati, shoshilinch xarid, kritik qoldiq" },
  { key: "logistics", label: "Logistika", group: "Logistika", path: "/logistika/buyurtmalar", hint: "Dispetcher paneli: buyurtmalar, reyslar" },
  { key: "mechanic", label: "Sklad va logistika nazorati", group: "Logistika", path: "/mexanik-sorovlar", hint: "Mexanik bosh sahifasi: zayavkalar, transport" },
  { key: "dispatcher", label: "Haydovchilar va transport", group: "Logistika", path: "/logistika/haydovchilar", hint: "Dispetcher: hujjat muddatlari, texnik xizmat" },
  { key: "hr", label: "Kadrlar", group: "Otdel kadr", path: "/otdel-kadr", hint: "Xodimlar, bugungi davomat, tug'ilgan kunlar" },
];

const BY_KEY = new Map(HOME_BLOCKS.map((b) => [b.key, b]));
export const homeBlock = (key: string) => BY_KEY.get(key);

/** Shu rol/ruxsat bilan ochiladigan bloklar (lavozim sozlamasidagi tanlov va bosh sahifa uchun). */
export function allowedBlocks(role: Role, perms?: Perms): HomeBlockDef[] {
  return HOME_BLOCKS.filter((b) => pathAllowed(b.path, role, perms));
}

/** Saqlangan ro'yxat → ko'rsatiladigan bloklar: noma'lum kalit tashlanadi, ruxsati yopiq bo'lim ko'rsatilmaydi, tartib saqlanadi. */
export function visibleBlocks(keys: string[], role: Role, perms?: Perms): HomeBlockDef[] {
  return keys.map((k) => BY_KEY.get(k)).filter((b): b is HomeBlockDef => !!b && pathAllowed(b.path, role, perms));
}
