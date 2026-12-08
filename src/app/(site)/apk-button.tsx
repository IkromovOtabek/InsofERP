"use client";

import { useEffect, useState } from "react";

const BASE = "/api/public/app/android";

type UAData = { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }> };

/**
 * Telefon aniq 64-bit ARM bo'lsa — `arm64`, aks holda `null` (universal fayl beriladi).
 *
 * Shubha bo'lsa doim universal: u har qanday Android'da o'rnatiladi, faqat biroz kattaroq.
 * Noto'g'ri «64-bit» deyish esa eski telefonda «Приложение не установлено» xatosiga olib keladi.
 * - Eski brauzerlar User-Agent'da protsessorni yozadi: aarch64/arm64 — 64-bit; armv7l/armv8l — 32-bit.
 * - Yangi Chrome UA'ni qisqartirgan, uning o'rniga `userAgentData.getHighEntropyValues` (bitness).
 */
async function detect64(): Promise<boolean> {
  const ua = navigator.userAgent;
  if (/armv7|armv8l|armeabi|i[3-6]86/i.test(ua)) return false;
  if (/aarch64|arm64/i.test(ua)) return true;
  const uad = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
  if (!uad?.getHighEntropyValues) return false;
  try {
    const v = await uad.getHighEntropyValues(["architecture", "bitness"]);
    return v.bitness === "64" && (!v.architecture || v.architecture === "arm");
  } catch {
    return false;
  }
}

/**
 * «Android uchun yuklab olish» havolasi: sahifa ochilganda telefon tekshiriladi va havola mos faylga
 * qaratiladi. JS ishlamasa ham havola ishlaydi — server standart bo'yicha universal faylni beradi.
 */
export function ApkLink({ className, children }: { className?: string; children: React.ReactNode }) {
  const [href, setHref] = useState(BASE);
  useEffect(() => {
    let alive = true;
    void detect64().then((is64) => alive && setHref(is64 ? `${BASE}?abi=arm64` : BASE));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <a href={href} download className={className}>
      {children}
    </a>
  );
}
