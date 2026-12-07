import { db } from "@/lib/db";
import { toLatin } from "@/lib/translit";

/**
 * Kassa yozuvidagi erkin matndan (Kimga / izoh: «Oxunboboev Botir», «Утеганов А ойлик хисобидан») xodimni topish.
 * Kassa Excel importi (`lib/cash-import.ts`) va bir martalik `scripts/xodim-kassa-boglash.ts` shu qoidani ishlatadi.
 *
 * Qoida: matn lotinga o'tkaziladi, familiya (FIO birinchi so'zi yoki alias) unli/qo'sh harf farqlariga chidamli shaklda
 * solishtiriladi (Oxunboboev ≈ AXUNBABAYEV, Raimdjanov ≈ RAIMJANOV). Yonidagi so'z ism bosh harfiga mos kelsa — «aniq»;
 * faqat familiya mos kelsa yoki ikki xodim bir xil darajada mos kelsa — «taxminiy» (avtomatik bog'lanmaydi).
 */

export type EmployeeIndex = { surname: string; first: string; id: string; name: string }[];
export type EmployeeHit = { id: string; name: string; sure: boolean; others: string[] };

const STOP = new Set(["oylik", "xisobidan", "hisobidan", "karz", "qarz", "kaytarildi", "kaytardi", "qaytarildi", "qaytardi", "brigada", "aka", "opa", "oyligidan", "shtrafga", "ta", "brigadr", "uchun", "avans"]);

const words = (s: string | null | undefined) =>
  toLatin(s ?? "").toLowerCase().replace(/[ʻʼ`‘’']/g, "").replace(/[^a-z]+/g, " ").split(" ").filter(Boolean);

/** Familiya kaliti: h→x, q→k, -yev→-ev, dj→j, qo'sh harf bitta, barcha unlilar bir xil (yozilishdagi farqlar yo'qolsin). */
const key = (w: string) =>
  w.replace(/h/g, "x").replace(/q/g, "k").replace(/yev/g, "ev").replace(/iy/g, "i").replace(/dj/g, "j").replace(/ts/g, "s")
    .replace(/(.)\1/g, "$1").replace(/[aoueiy]/g, "a");

function ratio(a: string, b: string): number {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n]! / Math.max(m, n);
}

export async function loadEmployeeIndex(): Promise<EmployeeIndex> {
  const emps = await db.employee.findMany({ select: { id: true, fullName: true, nameAliases: { select: { name: true } } } });
  const out: EmployeeIndex = [];
  for (const e of emps) for (const nm of [e.fullName, ...e.nameAliases.map((a) => a.name)]) {
    const ws = words(nm);
    if (ws[0] && ws[0].length >= 4) out.push({ surname: key(ws[0]), first: ws[1] ?? "", id: e.id, name: e.fullName });
  }
  return out;
}

export function matchEmployee(idx: EmployeeIndex, ...texts: (string | null | undefined)[]): EmployeeHit | null {
  const ws = words(texts.filter(Boolean).join(" ")).filter((w) => !STOP.has(w));
  const best = new Map<string, { score: number; name: string; initial: boolean }>();
  ws.forEach((w, i) => {
    if (w.length < 4) return;
    const k = key(w);
    const near = [...ws.slice(Math.max(0, i - 2), i), ...ws.slice(i + 1, i + 3)];
    for (const e of idx) {
      const r = ratio(k, e.surname);
      if (r < 0.84) continue;
      const initial = !!e.first && near.some((x) => x[0] === e.first[0]);
      const score = r + (initial ? 1 : 0);
      if (score > (best.get(e.id)?.score ?? 0)) best.set(e.id, { score, name: e.name, initial });
    }
  });
  if (!best.size) return null;
  const list = [...best.entries()].sort((a, b) => b[1].score - a[1].score);
  const [topId, top] = list[0]!;
  const ambiguous = list.length > 1 && list[1]![1].score >= top.score - 0.05;
  return { id: topId, name: top.name, sure: top.initial && top.score >= 1.9 && !ambiguous, others: list.slice(1, 3).map((x) => x[1].name) };
}
