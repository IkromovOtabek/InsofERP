import { nameKey } from "@/lib/hr/name-key";

/**
 * «Kimga» (chiqim oluvchisi) — klient va serverda umumiy, bazaga tegmaydigan qism.
 * Kalit: "b:<id>" — brigada, "e:<id>" — xodim, "r:<id>" — erkin oluvchi, "v:<id>" — transport
 * (`lib/stock-issue.ts#parseIssueTarget`). Ro'yxat tartibi hamma joyda bir xil: bizning brigadalar → barcha xodimlar →
 * tizimda yo'q nomlar; transportlar — faqat chiqim formasida «Avto zapchast» kategoriyasi tanlanganda, eng tepada.
 * Haydovchilar — chiqim formasida brigadalardan keyin alohida guruh («01A123BC · F.I.O.»), kaliti xodimniki ("e:<id>"):
 * berilgani dispetcherga bildirishnoma bo'lib boradi (`lib/driver-stock.ts`).
 */

export type TargetGroups = {
  /** Faol brigadalar (brigadir ismi bilan) — ro'yxatda birinchi */
  brigades: { id: string; name: string; leader: string | null; /** Boshqa nomlari (`nameKey`) — «Toxir BRU» → BRU-2 */ aliases?: string[]; isBru?: boolean }[];
  /** Ishlayotgan xodimlar — ikkinchi */
  employees: { id: string; name: string; position: string }[];
  /** Tizimda yo'q nomlar (shofyorlar, Traktor, Mexanik…) — oxirida */
  recipients: { id: string; name: string }[];
  /**
   * O'z parkimiz transportlari ("v:<id>") — «Yangi chiqim» formasida avto zapchast uchun va Excel importida raqami
   * bo'yicha («Mashina 468») topish uchun. Logistikaga xarajat yozilmaydi.
   */
  vehicles?: { id: string; plate: string; label: string }[];
  /**
   * Faol haydovchilar ("e:<id>" — xodim sifatida yoziladi), mashina raqami bilan — faqat «Yangi chiqim» formasi beradi.
   * Ro'yxatda brigadalardan keyin «Haydovchilar» guruhi; xodimlar guruhida takrorlanmaydi.
   */
  drivers?: { id: string; name: string; plate: string | null }[];
};

/** Nomi BRU: «BRU (umumiy)», «Toxir BRU» — oluvchi bo'lsa ham BRU'lar qatorida, «Komanda» deb ko'rsatiladi. */
export const isBruName = (name: string) => /(^|[^\p{L}])(bru|rbu|бру|рбу)([^\p{L}]|$)/iu.test(name);

/** Matndagi mashina raqamlari: «Mashina 996 — HOWO» → 996, «Miksir 10 135 SBA» → 135, «10996VAA» → 996. */
export const plateNums = (s: string) =>
  (s.toUpperCase().replace(/(\d)\s+(?=\d)/g, "$1").match(/\d+/g) ?? []).filter((x) => x.length === 3 || x.length === 5).map((x) => x.slice(-3));

/** Nomdagi raqam bo'yicha mashina: «Mashina 468 — Mikser» → 10468HCA. Raqam bir nechta mashinaga mos kelsa — undefined. */
export function vehicleByNumber<T extends { plate: string }>(vehicles: T[], name: string): T | undefined {
  const nums = new Set(plateNums(name)), hits = vehicles.filter((v) => plateNums(v.plate).some((n) => nums.has(n)));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Select'dagi eng pastki band — «Qo'lda kiritish»: yangi oluvchi oynasini ochadi, qiymat sifatida yuborilmaydi. */
export const NEW_RECIPIENT = "__new__";

/** Brigada yorlig'i «Kimga» ro'yxatida: «1-brigada — Ilxom» (brigadir bo'lsa; nomida ismi bo'lsa — takrorlanmaydi). */
export const brigadeLabel = (b: { name: string; leader: string | null }) =>
  (b.leader && !normTargetName(b.name).includes(normTargetName(b.leader)) ? `${b.name} — ${b.leader}` : b.name);

/** Haydovchi yorlig'i «Kimga» ro'yxatida: «01A123BC · Aliyev Vali» (mashinasi bo'lmasa — faqat F.I.O.). */
export const driverLabel = (d: { name: string; plate: string | null }) => (d.plate ? `${d.plate} · ${d.name}` : d.name);

/** Kalit bo'yicha ko'rinadigan nom; ro'yxatda yo'q (nofaol) bo'lsa null. */
export function targetName(g: TargetGroups, key: string): string | null {
  const m = /^([berv]):(.+)$/.exec(key);
  if (!m) return null;
  if (m[1] === "v") return g.vehicles?.find((x) => x.id === m[2])?.plate ?? null;
  if (m[1] === "b") { const b = g.brigades.find((x) => x.id === m[2]); return b ? brigadeLabel(b) : null; }
  if (m[1] === "e") {
    const d = g.drivers?.find((x) => x.id === m[2]);
    return d ? driverLabel(d) : g.employees.find((x) => x.id === m[2])?.name ?? null;
  }
  return g.recipients.find((x) => x.id === m[2])?.name ?? null;
}

/** Nomni solishtirish uchun: kichik harf, bitta probel, tire turlari bir xil («Brigada 1 — Ilxom» = «brigada 1 - ilxom»). */
export const normTargetName = (s: string) => s.toLowerCase().replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();

/**
 * Excel'dagi «Kimga» matni → kalit, shu tartibda: brigada (nomi, «nomi — brigadir» yoki brigadir ismi) → xodim → oluvchi →
 * brigadaning boshqa nomi yoki mashina raqami (o'tkazilgan eski oluvchilar).
 * Topilmasa null (server yangi oluvchi yaratadi).
 */
export function matchTarget(g: TargetGroups, name: string): { key: string; kind: "brigade" | "employee" | "recipient" | "vehicle"; label: string } | null {
  const k = normTargetName(name);
  if (!k) return null;
  const b = g.brigades.find((x) => normTargetName(x.name) === k || normTargetName(brigadeLabel(x)) === k || (!!x.leader && normTargetName(x.leader) === k))
    ?? g.brigades.find((x) => x.isBru && x.aliases && (nameKey(x.name) === nameKey(name) || x.aliases.includes(nameKey(name))));
  if (b) return { key: `b:${b.id}`, kind: "brigade", label: brigadeLabel(b) };
  const e = g.employees.find((x) => normTargetName(x.name) === k);
  if (e) return { key: `e:${e.id}`, kind: "employee", label: e.name };
  const r = g.recipients.find((x) => normTargetName(x.name) === k);
  if (r) return { key: `r:${r.id}`, kind: "recipient", label: r.name };
  const old = g.brigades.find((x) => x.aliases?.includes(nameKey(name)));
  if (old) return { key: `b:${old.id}`, kind: "brigade", label: brigadeLabel(old) };
  const v = vehicleByNumber(g.vehicles ?? [], name);
  if (v) return { key: `v:${v.id}`, kind: "vehicle", label: v.label };
  return null;
}
