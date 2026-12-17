import { matchKey } from "@/lib/excel";

/** TTN solishtirish kaliti: «N-2026-00161», «ТТН-161», «№161», «161» — bitta. */
export const ttnKey = (v: string | null) => matchKey((v ?? "").replace(/^.*-0*(?=\d)/, "")).replace(/^0+(?=\d)/, "");
