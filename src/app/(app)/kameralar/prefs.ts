"use client";

import { useSyncExternalStore } from "react";

/** Devor ko'rinishi shu brauzerda eslab qolinadi: katak soni va kameralar tartibi */
export type WallPrefs = { size: 1 | 4 | 9 | 16; order: string[] };
const KEY = "insof:kamera-devor";
const DEFAULT: WallPrefs = { size: 4, order: [] };

let saved: WallPrefs | null = null;
const listeners = new Set<() => void>();
function read(): WallPrefs {
  if (saved) return saved;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<WallPrefs> | null;
    saved = {
      size: ([1, 4, 9, 16] as const).find((n) => n === v?.size) ?? DEFAULT.size,
      order: Array.isArray(v?.order) ? v.order.filter((x) => typeof x === "string") : [],
    };
  } catch { saved = DEFAULT; } // localStorage yopiq — sozlama shu sahifa ochiq turguncha
  return saved;
}
export function savePrefs(next: WallPrefs) {
  saved = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* xotirada qoladi */ }
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** Serverda va birinchi chizishda — sukut holat (hydration farqi bo'lmasin), keyin saqlangani */
export const useWallPrefs = () => useSyncExternalStore(subscribe, read, () => DEFAULT);
