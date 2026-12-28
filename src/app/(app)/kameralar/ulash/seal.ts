/** RSA-OAEP-2048 + SHA-256 shu hajmdan ko'pini shifrlay olmaydi (UTF-8 bayt) */
const MAX_BYTES = 190;
export type Target = { host: string; port: number; https: boolean; kind: string; at: number };

export const canSeal = () => typeof crypto !== "undefined" && !!crypto.subtle;

/**
 * Qurilma login-parolini zavod kompyuterining ochiq kaliti bilan shifrlaydi: ERP serveri faqat shifrlangan matnni ko'radi.
 * `label` shifrni shu manzil va vaqtga bog'laydi — boshqa manzilga yuborilsa yoki qayta ishlatilsa dastur ochmaydi.
 * Shifrlab bo'lmasa xato tashlaydi — ochiq holda hech qachon yuborilmaydi.
 */
export async function seal(publicKey: string, secret: { user: string; pass: string; url?: string }, t: Target): Promise<string> {
  if (!canSeal()) throw new Error("Bu brauzer parolni shifrlay olmaydi");
  const enc = new TextEncoder(), data = enc.encode(JSON.stringify(secret));
  if (data.length > MAX_BYTES) throw new Error(secret.url ? "Havola juda uzun — qisqaroq havola kiriting" : "Login va parol juda uzun");
  const key = await crypto.subtle.importKey("spki", Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const label = enc.encode(`insof1|${t.host}|${t.port}|${t.https ? 1 : 0}|${t.kind}|${t.at}`);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP", label }, key, data));
  data.fill(0);
  return btoa(String.fromCharCode(...out));
}
