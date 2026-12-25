/**
 * Skladlararo TTN (`lib/waybill-transfer.ts`) sklad yozuvlari: `type = "TRANSFER"`, `refId = Waybill.id`. Tomon `refType` dan
 * bilinadi (qaytarish yozuvi ham o'sha tomonda) — bitta sklad ko'rilganda kelgan yuk Kirim, ketgani Chiqim bo'lib tursin.
 */
export const WB_OUT_REF = "WaybillOut";
export const WB_IN_REF = "WaybillIn";
export const isWaybillMove = (refType: string | null) => refType === WB_OUT_REF || refType === WB_IN_REF;
