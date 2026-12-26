import { cn } from "@/lib/utils";

/**
 * Mashina davlat raqami — O'zbekiston raqam belgisi ko'rinishida: hudud kodi | raqam | bayroq UZ. Ekranda raqam
 * chiqadigan hamma joyda shu ishlatiladi (forma tanlovi va matn xabaridan tashqari).
 *
 * Bayroq, «UZ» va oraliqlar CSS'da (`.uz-plate`, globals.css): element matni bazadagi raqamning o'zi («10468HCA») bo'lib
 * qoladi — Excel eksporti, nusxa olish va sahifada qidirish avvalgidek ishlaydi. Hook yo'q — server va klientda bir xil.
 */
export type PlateSize = "sm" | "md" | "lg";
const SIZE: Record<PlateSize, string> = { sm: "", md: "uz-plate-md", lg: "uz-plate-lg" };

/** Kirill harfda terilgan raqam ham taniladi (uzunligi o'zgarmaydi) */
const CYR: Record<string, string> = { А: "A", В: "B", С: "C", Е: "E", Н: "H", К: "K", М: "M", О: "O", Р: "P", Т: "T", Х: "X", У: "Y" };
const latin = (s: string) => s.replace(/[АВСЕНКМОРТХУ]/g, (c) => CYR[c]!);

/** «10468HCA» → ["10", "468", "HCA"], «01A123BC» → ["01", "A", "123", "BC"], «402» → ["", "402"]; raqamga o'xshamasa — null */
export function plateParts(plate: string): string[] | null {
  const s = latin(plate.toUpperCase().replace(/[\s-]+/g, ""));
  const m = /^(\d{2})(\d{3})([A-Z]{3})$/.exec(s) ?? /^(\d{2})([A-Z])(\d{3})([A-Z]{2})$/.exec(s) ?? /^(\d{2})(\d{4})([A-Z]{2})$/.exec(s);
  if (m) return m.slice(1);
  const own = /^(\d{3,4})([A-Z]{2,3})?$/.exec(s);
  return own ? ["", ...own.slice(1).filter(Boolean)] : null;
}

/** `size`: sm — jadval va ro'yxat, md — kartochka, lg — sahifa sarlavhasi va ko'rsatkich kartasi. */
export function PlateNo({ plate, size = "sm", className }: { plate: string | null | undefined; size?: PlateSize; className?: string }) {
  if (!plate) return null;
  const p = plateParts(plate);
  if (!p) return <span className={className}>{plate}</span>;
  return (
    <span data-no-translit className={cn("uz-plate", SIZE[size], className)}>
      {p[0] && <span className="uz-plate-region">{p[0]}</span>}
      <span className="uz-plate-no">{p.slice(1).map((x, i) => <span key={i}>{x}</span>)}</span>
    </span>
  );
}

/** Bo'shliqsiz to'liq raqam — matn ichida («… · 10468HCA · …»). Bo'shliqli shakl olinmaydi: «12 500 UZS» raqam emas. */
const IN_TEXT = /\b(\d{5}[A-Z]{3}|\d{2}[A-Z]\d{3}[A-Z]{2})\b/;
/** Tayyor matndagi mashina raqamini belgi ko'rinishida chiqaradi, qolgani o'zgarmaydi. */
export function PlateText({ text, size }: { text: string | null | undefined; size?: PlateSize }) {
  if (!text) return null;
  const parts = text.split(IN_TEXT);
  if (parts.length === 1) return text;
  return <>{parts.map((x, i) => (i % 2 ? <PlateNo key={i} plate={x} size={size} /> : x))}</>;
}

/** Xarita oynachasi (Leaflet) uchun — HTML matn. Raqam bo'lmagan qiymatni chaqiruvchi o'zi himoyalaydi (`null` qaytadi). */
export function plateHtml(plate: string | null | undefined): string | null {
  const p = plate ? plateParts(plate) : null;
  if (!p) return null;
  return `<span data-no-translit class="uz-plate">${p[0] ? `<span class="uz-plate-region">${p[0]}</span>` : ""}<span class="uz-plate-no">${p.slice(1).map((x) => `<span>${x}</span>`).join("")}</span></span>`;
}
