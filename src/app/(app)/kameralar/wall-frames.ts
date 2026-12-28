/**
 * Devor oqimi (`/api/kamera/devor`) parseri — bitta javobda ko'p kamera, brauzer API'larisiz sof modul.
 * Kadr: [u8 kamera indeksi][u8 tur][u32 BE uzunlik][tana]. Tarmoq bo'laklari kadr chegarasiga to'g'ri kelmaydi:
 * sarlavha ham, tana ham istalgan joyida bo'linishi mumkin.
 */
export const FRAME = { INIT: 1, KEY: 2, NEXT: 3, END: 4, BEAT: 5 } as const;
export type WallFrame = { index: number; type: number; data: Uint8Array<ArrayBuffer> };

const HEAD = 6;
/** Bundan katta «kadr» — oqim buzilgan (sarlavha siljigan): xotira yig'ilmasin, ulanish qayta ochilsin */
export const MAX_FRAME = 16 * 1024 * 1024;

export class WallParser {
  private head = new Uint8Array(HEAD);
  private headLen = 0;
  /** O'qilayotgan kadr tanasi — uzunligi oldindan ma'lum, qayta-qayta nusxalanmaydi */
  private body: Uint8Array<ArrayBuffer> | null = null;
  private bodyLen = 0;

  push(chunk: Uint8Array): WallFrame[] {
    const out: WallFrame[] = [];
    let at = 0;
    while (at < chunk.length) {
      if (!this.body) {
        const n = Math.min(HEAD - this.headLen, chunk.length - at);
        this.head.set(chunk.subarray(at, at + n), this.headLen);
        this.headLen += n; at += n;
        if (this.headLen < HEAD) break;
        const size = new DataView(this.head.buffer).getUint32(2);
        if (size > MAX_FRAME) throw new Error("Devor oqimi buzilgan");
        this.body = new Uint8Array(size);
        this.bodyLen = 0;
      }
      const n = Math.min(this.body.length - this.bodyLen, chunk.length - at);
      this.body.set(chunk.subarray(at, at + n), this.bodyLen);
      this.bodyLen += n; at += n;
      if (this.bodyLen === this.body.length) {
        out.push({ index: this.head[0]!, type: this.head[1]!, data: this.body });
        this.body = null; this.headLen = 0;
      }
    }
    return out;
  }
}

/** 1-tur (bosh) tanasi: [u8 kodek uzunligi][kodek][init bo'lagi] */
export function parseInit(data: Uint8Array<ArrayBuffer>): { codec: string; init: Uint8Array<ArrayBuffer> } {
  const n = data[0] ?? 0;
  return { codec: String.fromCharCode(...data.subarray(1, 1 + n)), init: data.subarray(1 + n) };
}
