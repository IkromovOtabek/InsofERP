import { toLatin } from "@/lib/translit";

/** Ism → solishtirish kaliti: lotin, kichik harf, apostroflar bir xil, bo'shliq bitta. */
export function nameKey(name: string): string {
  // Unlidan keyingi «ye» kirildan «e» bo'lib o'tadi («Тухтаев» → tuxtaev, lotinda «Tuxtayev») — ikkalasi bir xil kalit
  return toLatin(name).toLowerCase().replace(/[ʻʼ‘’`´]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/([aeiou'])y(?=e)/g, "$1").replace(/\s+/g, " ").trim();
}
