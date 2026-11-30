import { EventEmitter } from "node:events";

/**
 * Qo'ng'iroq jonli holati o'zgardi (webhook yoki sinxron) — `/api/pbx/stream` ochiq ulanishlariga darhol xabar beradi.
 * Korxona bitta Node jarayonida ishlaydi, shuning uchun jarayon ichidagi emitter yetarli; dev HMR'da bitta nusxa qolsin — globalThis.
 */
const g = globalThis as unknown as { __pbxBus?: EventEmitter };
export const pbxBus = g.__pbxBus ?? (g.__pbxBus = new EventEmitter().setMaxListeners(0));

export const pbxChanged = () => { pbxBus.emit("change"); };
