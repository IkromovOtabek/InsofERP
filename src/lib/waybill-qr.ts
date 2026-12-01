import { qrKey, qrKeyValid } from "./qr-key";

/**
 * TTN (yuk xati) chop etilgan qog'ozidagi QR — ommaviy `/yx/<id>?k=<kalit>` sahifasi (login yo'q). Kalit — `lib/qr-key.ts`
 * (maqsad «waybill-qr»): chop etilgan QR'lar shu kalit bilan ochiladi, maqsad nomini o'zgartirmang.
 */
export const waybillQrValid = (id: string, k: string | undefined | null) => qrKeyValid("waybill-qr", id, k);
export const waybillPublicPath = (id: string) => `/yx/${encodeURIComponent(id)}?k=${qrKey("waybill-qr", id)}`;
