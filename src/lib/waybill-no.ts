/**
 * TTN (yuk xati) raqamining ko'rinishi: naqd — «N-1021», perechisleniye — «P-1021» (2026-12-30). Harf bazaga yozilmaydi:
 * `Waybill.no` toza raqam bo'lib qoladi, harf har safar to'lov turidan olinadi — eski yuk xatlari ham shunday ko'rinadi, to'lov
 * turi o'zgarsa harf ham o'zgaradi. Qarz va skladlararo yuk xatida harf yo'q.
 */
export const waybillPrefix = (payGroup: string, toWarehouseId?: string | null) =>
  (toWarehouseId ? "" : payGroup === "CASH" ? "N-" : payGroup === "BANK" ? "P-" : "");

/** Qo'lda harfi bilan yozilgan raqam («N-1021», «p1021») — toza raqam. Boshqa ko'rinishlar («ТТН-751») o'zgarmaydi. */
export const bareWaybillNo = (no: string) => no.trim().replace(/^[NPНП]\s*-?\s*(?=\d+$)/i, "");

export const waybillNoText = (w: { no: string; payGroup: string; toWarehouseId?: string | null }) => {
  const no = bareWaybillNo(w.no);
  return /^\d/.test(no) ? waybillPrefix(w.payGroup, w.toWarehouseId) + no : no;
};
