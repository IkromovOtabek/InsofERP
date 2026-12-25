import { Building2, Gauge, Landmark, Layers, Package, Plug, ScrollText, Send, ShieldCheck, UserRound, UserX, Users, Warehouse } from "lucide-react";

/** Sozlamalar tablari — `/settings` va alohida sahifali tablar (`href` bo'lsa, masalan Telegram bot) bir xil qatorni ko'rsatadi */
export const SETTINGS_TABS = [
  ["account", "Mening hisobim", UserRound],
  ["company", "Zavod rekvizitlari", Building2],
  ["limits", "Limitlar", Gauge],
  ["products", "Beton markalari", Package],
  ["materials", "Xomashyo", Layers],
  ["warehouses", "Skladlar", Warehouse],
  ["accounts", "Kassa / hisoblar", Landmark],
  ["users", "Foydalanuvchilar", Users],
  ["permissions", "Ruxsatlar", ShieldCheck],
  ["telegram", "Telegram bot", Send],
  ["api", "API ulanishlar", Plug],
  ["deletions", "Hisob so'rovlari", UserX],
  ["audit", "Audit jurnali", ScrollText],
] as const;

export const settingsTabHref = (k: string) => (k === "telegram" ? "/settings/telegram-bot" : k === "api" ? "/settings/api" : `/settings?tab=${k}`);
