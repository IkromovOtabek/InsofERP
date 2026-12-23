/**
 * Katak matni — son, summa, sana yoki telefonmi: «1 234 000», «−4 000 so'm», «12,5 m³», «+998 90 123 45 67», «15.11.2026 14:05».
 * Bunday katak ikki qatorga bo'linmaydi (`Td`, `SheetTd`); oddiy matn — so'zlar orasidan o'raladi.
 */
const NUM = /^[-+−±]?\d[\d .,:/+%×−-]*( ?[^\s\d]{1,5})?$/;
export const isNumText = (v: unknown): boolean => {
  const t = typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number") ? v.join("") : "";
  return t !== "" && t.length <= 28 && NUM.test(t);
};

/** Matn ichidagi sonlarni bo'linmas qiladi: «kirim 21 600 000 so'm» — minglik oralig'i bo'linmas bo'shliq bo'ladi. */
export const glueNums = (s: string) => s.replace(/(\d) (?=\d{3}(?!\d))/g, "$1\u00a0");

/** Katak ichidagi matn: element bo'lmagan qismlaridagi sonlar bo'linmaydi (`glueNums`), elementlar o'zicha qoladi. */
export const glueText = <T,>(v: T): T => {
  if (typeof v === "string") return glueNums(v) as T;
  return Array.isArray(v) ? (v.map((x: unknown) => (typeof x === "string" ? glueNums(x) : x)) as T) : v;
};
