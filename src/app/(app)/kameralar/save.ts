import { clock, isoDay } from "./tz";

/** Fayl nomi: `kamera_nomi_YYYY-MM-DD_HH-mm-ss` (Toshkent vaqti). O'zbekcha harflar saqlanadi, fayl tizimi olmaydiganlari tashlanadi. */
export const fileName = (cam: string, ms: number, ext: string) =>
  `${cam.replace(/['’ʻʼ`]/g, "").replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || "kamera"}_${isoDay(ms)}_${clock(ms).replace(/:/g, "-")}.${ext}`;

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Ko'rinib turgan kadr → PNG. false — hali kadr yo'q. */
export async function snapshot(video: HTMLVideoElement | null | undefined, cam: string, ms: number): Promise<boolean> {
  if (!video?.videoWidth || video.readyState < 2) return false;
  const c = document.createElement("canvas");
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext("2d")?.drawImage(video, 0, 0);
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
  c.width = c.height = 0; // Safari kanvas xotirasini darhol bo'shatsin
  if (!blob) return false;
  saveBlob(blob, fileName(cam, ms, "png"));
  return true;
}
