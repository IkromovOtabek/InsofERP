import { z } from "zod";
import { db } from "@/lib/db";
import { notifyLateAfter } from "@/lib/attendance-late";
import { audit } from "@/lib/audit";
import { hit } from "@/lib/rate-limit";
import { canDo } from "@/lib/permissions";
import { FaceImageError, faceImage } from "@/lib/ai/face";
import { FaceBusyError, faceDescriptor } from "@/lib/face-descriptor";
import { removeEmployeeFile, saveEmployeeFile } from "@/lib/uploads";
import { MAX_SHIFT_MINUTES, dayUtc, hoursText, markOf, toMinutes, today, workedMinutes } from "@/lib/davomat";
import { nowHHMM, productionStaff } from "@/lib/production-staff";
import { earlyBy, nightOpen, openRecord } from "@/lib/self-attendance";
import { lateToStore } from "@/lib/attendance-time";
import { dayPlan } from "@/lib/hr/shifts";
import {
  AUTO_OUT_AFTER_MIN, ENROLL_MAX_SAMPLES, ENROLL_MIN_SAMPLES, FACE_DIM, PHOTO_MAX_TURN, SCAN_PROBES, SNAPSHOT_MAX_CHARS, TURNED_MSG,
  type FaceMode, type FaceScanFail, type FaceScanResult,
} from "@/lib/face-id-const";
import type { Session } from "@/lib/auth";
import type { Prisma } from "@/generated/prisma";

/**
 * Davomat — ERP'ning o'z Face ID skaneri (Bosh sahifa → «Davomat»). Telefonning Face ID'si emas:
 * kamera kadridagi yuzni brauzerdagi neyron tarmoq (face-api: yuz topish → 68 nuqta → ResNet-34) 128 sonli
 * vektorga aylantiradi, server esa uni ro'yxatga olingan xodimlar namunalari bilan solishtiradi.
 *
 * Kim ishlatadi — xodimlarga mas'ul lavozimlar:
 *   · otdel kadr va direktor (yoki direktor `employees → edit` bergan) — hamma xodim, yuzni ro'yxatga oladi;
 *   · ishlab chiqarish boshlig'i / ish boshqaruvchi (`production → report`) — faqat sex xodimlari, ro'yxatga olmaydi.
 *
 * Xavfsizlik:
 *   · namunalar (vektorlar) brauzerga hech qachon qaytarilmaydi — solishtirish faqat shu yerda; skaner faqat
 *     "kim ekan" degan javobni oladi, xodim id'sini o'zi tanlay olmaydi;
 *   · bir urinishda bir nechta ketma-ket kadr vektori keladi, o'rtacha masofa olinadi; eng yaqin ikki xodim
 *     bir-biriga juda yaqin bo'lsa ("aniq emas") — hech narsa yozilmaydi;
 *   · yon turgan yuzdan tanilmaydi — skaner ham, server ham (`PHOTO_MAX_TURN`); zo'rg'a o'xshash (`SOLO_MAX_DISTANCE` dan
 *     uzoq) yuz kamida ikki namunaga mos kelishi shart;
 *   · jonlilik (ko'z yumib ochish) skanerda tekshiriladi — chop etilgan surat bilan o'tib bo'lmaydi;
 *     yozilgan har bir belgining kadri saqlanadi (otdel kadr keyin ko'radi);
 *   · ro'yxatga olishda yuz boshqa xodim kartasidagi yuzga mos kelsa rad etiladi (bir odam — ikki karta);
 *   · mijoz yuborgan vektorga ko'r-ko'rona ishonilmaydi: server dalil-kadrdan vektorni o'zi qayta hisoblaydi
 *     (`lib/face-descriptor.ts`) va u yuborilgan vektorlardan biriga yaqin bo'lishi shart (`PHOTO_PROBE_MAX`) —
 *     aks holda (yoki kadrda yuz topilmasa) hech narsa yozilmaydi;
 *   · moslashuvchan namunalar (`learnFaceSample`) faqat mobil jonlilik ketma-ketligidan, qattiq chegaralar bilan va
 *     qo'lda olingan namunalarga langar qilib qo'shiladi — veb skaner vektorlaridan o'rganilmaydi.
 *
 * Yozuv — HR tabeli va sex davomatidagi aynan o'sha `Attendance` (employeeId + date), manba `FACE_ID`.
 */

export const FACE_SOURCE = "FACE_ID";

/**
 * Bir odam deb qabul qilinadigan eng katta o'rtacha masofa (Evklid). face-api vektorlarida bir odamning
 * turli kadrlari odatda 0,3–0,45, boshqa odamlar 0,6 dan yuqori bo'ladi; 0,6 — kutubxona standarti,
 * davomat uchun qattiqroq olingan (begonani "tanib" qo'yishdan ko'ra qayta skaner qildirgan yaxshi).
 */
export const MATCH_MAX_DISTANCE = 0.48;
/**
 * 1:N tanishda bitta namunaning o'zi shu masofagacha yetarli. Undan uzoqda (`MATCH_MAX_DISTANCE` gacha) xodimning kamida
 * yana bitta namunasi ham chegara ichida bo'lishi shart: ro'yxatda yo'q odam bitta chetki (masalan yon burilgan)
 * namunaga tasodifan yaqin chiqishi mumkin, xodimning o'zi esa bir nechta namunasiga o'xshaydi.
 */
export const SOLO_MAX_DISTANCE = 0.4;
/** Eng yaqin va ikkinchi xodim orasidagi eng kichik farq — kamroq bo'lsa "aniq emas" (o'xshash odamlar). */
export const MATCH_MIN_MARGIN = 0.06;
/** Ro'yxatga olishda boshqa xodimning yuziga shuncha yaqin bo'lsa — bir odam ikki kartada, rad etiladi. */
export const DUPLICATE_DISTANCE = 0.42;
/** Ro'yxatga olish namunalari o'zaro shundan uzoq bo'lmasin — kadrga boshqa odam kirib qolmagan. */
const ENROLL_SELF_MAX = 0.62;
/**
 * Dalil-kadrdan server hisoblagan vektor yuborilgan vektorlarning eng yaqiniga shundan uzoq bo'lmasin. Kadr skanerda
 * birinchi vektor olingan aynan o'sha video kadrdan kesiladi — bir kadr qayta kodlanganda masofa odatda < 0,15.
 */
export const PHOTO_PROBE_MAX = 0.35;
/**
 * Moslashuvchan namuna (`learnFaceSample`): tasdiqlangan tanishda o'z namunasigacha masofa shundan kichik bo'lsa — kadr
 * vektori xodimning namunalariga qo'shiladi (yorug'lik, soqol, yosh o'zgarishiga moslashish). Chegaradan ancha qattiq.
 */
export const ADAPT_MAX_DISTANCE = 0.35;
/** Mavjud namunaga shundan yaqin kadr yangi narsa bermaydi — o'rin band qilmasin. */
const ADAPT_MIN_DISTANCE = 0.12;
/** Bir xodimdagi avtomatik namunalar soni — oshsa eng eskisi almashtiriladi. */
export const ADAPT_MAX_AUTO = 3;
/** Avtomatik namunalar orasidagi eng kichik vaqt — bir kunning kadrlari barcha o'rinni egallamasin (kelish va ketish o'tadi). */
const ADAPT_MIN_INTERVAL_MS = 6 * 3_600_000;

// ───────────────────────── Ruxsat ─────────────────────────

export type FaceScope = "all" | "sex";

/**
 * Skanerdan kim foydalanadi: "all" — hamma xodim (otdel kadr, direktor, Ish boshqaruvchi — `employees.attendance`),
 * "sex" — sex boshliqlari, null — hech kim.
 */
export function faceScope(s: Pick<Session, "role" | "perms">): FaceScope | null {
  if (canDo(s, "employees", "edit", ["HR"]) || canDo(s, "employees", "attendance")) return "all";
  if (canDo(s, "production", "report")) return "sex";
  return null;
}

/**
 * Bugungi skaner jurnali va kadrlari kimga qaysi ko'lamda: hamma xodim — faqat otdel kadr darajasi (direktor, otdel kadr);
 * hammani skanerdan o'tkazadigan Ish boshqaruvchi — o'z sexi; skaner berilgan boshqa xodim — jurnalsiz (ekranda faqat
 * hozir kameraga qaragan odam natijasi). Boshqa xodimlar davomati qoidasi — `lib/permissions.ts` → `canSeeStaffAttendance`.
 */
export function faceLogScope(s: Pick<Session, "role" | "perms">): FaceScope | null {
  const scope = faceScope(s);
  if (scope !== "all" || canEnrollFaces(s)) return scope;
  return canDo(s, "production", "report") ? "sex" : null;
}

/**
 * Yuzni ro'yxatga olish / o'chirish — biometrik ma'lumot, faqat otdel kadr darajasi. Hamma xodimni davomatdan
 * o'tkazadigan Ish boshqaruvchi ham yuz olmaydi (skaner ko'lami bilan bog'liq emas).
 */
export const canEnrollFaces = (s: Pick<Session, "role" | "perms">) => canDo(s, "employees", "edit", ["HR"]);

// ───────────────────────── Vektor ─────────────────────────

const Descriptor = z.array(z.number().finite().min(-2).max(2)).length(FACE_DIM, "Yuz vektori noto'g'ri");
const Snapshot = z.string().max(SNAPSHOT_MAX_CHARS, "Kadr juda katta").regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/, "Kadr JPEG bo'lishi kerak");

export function distance(a: readonly number[], b: readonly number[]) {
  let s = 0;
  for (let i = 0; i < FACE_DIM; i++) { const d = a[i]! - b[i]!; s += d * d; }
  return Math.sqrt(s);
}

/** Masofa → ko'rsatish uchun o'xshashlik foizi (logistik egri: 0,3 ≈ 95%, chegara 0,48 ≈ 70%). */
export const similarity = (d: number) => Math.round(100 / (1 + Math.exp((d - 0.55) * 12)));

export type Candidate = { employeeId: string; descriptors: number[][] };

// ───────────────────────── Namunalar keshi ─────────────────────────

export type TemplateRow = { employeeId: string; descriptor: number[]; active: boolean; /** moslashuvchan (avtomatik) namuna */ auto: boolean };
type TemplateCache = { sig: string; at: number; rows: TemplateRow[] };
/** Kesh muddati — imzo o'zgarmasa ham shundan keyin qayta o'qiladi (ehtiyot uchun). */
const TEMPLATE_TTL_MS = 60_000;
const TC = globalThis as unknown as { __insofFaceTemplates?: TemplateCache };

/**
 * Barcha yuz namunalari (128 sonli vektorlar) — qisqa muddatli kesh bilan: har skaner/tekshiruvda butun jadval
 * o'qilmasin. Har chaqiruvda arzon "imzo" so'rovi (namunalar soni, eng yangi namuna vaqti, faol xodimlarnikining soni)
 * olinadi: namuna qo'shilsa/o'chirilsa yoki xodim bo'shatilsa imzo o'zgaradi va kesh darhol yangilanadi.
 * `active` — xodim faol va bo'shatilmagan.
 */
export async function faceTemplates(): Promise<TemplateRow[]> {
  const [s] = await db.$queryRaw<{ n: number; at: Date | null; act: number }[]>`
    SELECT count(*)::int AS n, max(t."createdAt") AS at,
           (count(*) FILTER (WHERE e."isActive" AND e."firedAt" IS NULL))::int AS act
    FROM "FaceTemplate" t JOIN "Employee" e ON e.id = t."employeeId"`;
  const sig = `${s?.n ?? 0}:${s?.at ? new Date(s.at).getTime() : 0}:${s?.act ?? 0}`;
  const c = TC.__insofFaceTemplates;
  if (c && c.sig === sig && Date.now() - c.at < TEMPLATE_TTL_MS) return c.rows;
  const rows = (await db.faceTemplate.findMany({ select: { employeeId: true, descriptor: true, auto: true, employee: { select: { isActive: true, firedAt: true } } } }))
    .filter((r) => r.descriptor.length === FACE_DIM)
    .map((r) => ({ employeeId: r.employeeId, descriptor: r.descriptor, active: r.employee.isActive && !r.employee.firedAt, auto: r.auto }));
  TC.__insofFaceTemplates = { sig, at: Date.now(), rows };
  return rows;
}

/** Namunalar o'zgardi (ro'yxatga olish / o'chirish) — kesh darhol bekor. */
export function invalidateFaceTemplates() { TC.__insofFaceTemplates = undefined; }

/** Faol (bo'shatilmagan) xodimlarning namunalari, xodim bo'yicha guruhlangan. */
async function candidates(excludeEmployeeId?: string): Promise<Candidate[]> {
  const by = new Map<string, number[][]>();
  for (const r of await faceTemplates()) {
    if (!r.active || r.employeeId === excludeEmployeeId) continue;
    by.set(r.employeeId, [...(by.get(r.employeeId) ?? []), r.descriptor]);
  }
  return [...by].map(([employeeId, descriptors]) => ({ employeeId, descriptors }));
}

/**
 * Solishtirish namunasi (probe) — bitta kadr vektorining variantlari: veb skanerda `[asl]` (brauzer vektori), mobilda
 * `[asl, ko'zgu-aksi]` (server kadrdan o'zi hisoblaydi, `faceVariants`). Kadrdan namunagacha masofa — variantlarning
 * eng kichigi: namuna orqa kamerada, tanish old kamerada (ba'zi telefonlarda old kamera kadri ko'zgu-aks) bo'lsa ham
 * o'sha odam tanilsin.
 */
export type Probe = number[][];
/**
 * Xodim bo'yicha yig'ish usuli:
 *   · "mean" — har probe'ga eng yaqin namuna, probe'lar bo'yicha o'rtacha (veb skaner: brauzer bir urinishda bir xil
 *     holatdagi 3 ketma-ket video kadr yuboradi — o'rtacha shovqinni kamaytiradi);
 *   · "min" — barcha probe, variant va namunalar bo'yicha eng kichik masofa (mobil: probe'lar faqat to'g'ri qaragan
 *     1–2 kadr va ularning ko'zgu-aksi — o'rtacha olinsa "noto'g'ri yo'nalishdagi" variant natijani buzardi; kadrlar
 *     bir odamniki ekani va jonlilik alohida tekshirilgan, chegara va "aniq emas" qoidasi xuddi shu yig'ish bilan).
 */
export type Aggregate = "mean" | "min";
export type Ranked = { employeeId: string; d: number; /** eng yaqin masofa ko'zgu-aks variantida chiqdi */ mirror: boolean };

type Best = { d: number; mirror: boolean; /** eng yaqin chiqqan variant vektori */ v: number[] | null };

/** Bitta probe → namunalar: eng kichik masofa, u ko'zgu-aks variantidami va o'sha variant. */
function probeBest(probe: Probe, templates: number[][]): Best {
  const r: Best = { d: Infinity, mirror: false, v: null };
  probe.forEach((v, i) => {
    for (const t of templates) { const x = distance(v, t); if (x < r.d) { r.d = x; r.mirror = i > 0; r.v = v; } }
  });
  return r;
}

/** Barcha probe va variantlar bo'yicha eng yaqini ("min" yig'ish). */
function nearest(probes: Probe[], templates: number[][]): Best {
  return probes.map((p) => probeBest(p, templates)).reduce((m, x) => (x.d < m.d ? x : m), { d: Infinity, mirror: false, v: null });
}

/** Har xodim uchun probe'lar bo'yicha masofa (`Aggregate`). O'sish tartibida. */
export function rank(probes: Probe[], list: Candidate[], agg: Aggregate = "mean"): Ranked[] {
  return list
    .map((c) => {
      if (agg === "min") {
        const best = nearest(probes, c.descriptors);
        return { employeeId: c.employeeId, d: best.d, mirror: best.mirror };
      }
      const per = probes.map((p) => probeBest(p, c.descriptors));
      return { employeeId: c.employeeId, d: per.reduce((sum, x) => sum + x.d, 0) / per.length, mirror: per.some((x) => x.mirror) };
    })
    .sort((a, b) => a.d - b.d);
}

/** Xodimning nechta namunasi (har biri alohida, `rank` bilan bir xil yig'ish) `MATCH_MAX_DISTANCE` ichida. */
const supporting = (probes: Probe[], c: Candidate, agg?: Aggregate) =>
  c.descriptors.filter((t) => rank(probes, [{ employeeId: c.employeeId, descriptors: [t] }], agg)[0]!.d <= MATCH_MAX_DISTANCE).length;

/** `best`/`second` — eng yaqin va ikkinchi xodimgacha masofa (diagnostika, xabardagi o'xshashlik foizi). */
export type Match =
  | { kind: "empty" }
  | { kind: "none"; best: number | null; second: number | null; mirror: boolean }
  | { kind: "ambiguous"; ids: [string, string]; d: number; second: number; mirror: boolean }
  | { kind: "match"; employeeId: string; d: number; second: number | null; mirror: boolean };

/**
 * 1:N tanish — barcha faol xodimlar namunalari orasidan. `exclude` — shu xodimning saqlangan namunalari olinmaydi,
 * `extra` — qo'shimcha (hali saqlanmagan) nomzodlar: ro'yxatga olishni tasdiqlashda eski namunalar o'rniga yangilari.
 */
export async function matchFace(probes: Probe[], opts: { agg?: Aggregate; exclude?: string; extra?: Candidate[] } = {}): Promise<Match> {
  const list = [...(await candidates(opts.exclude)), ...(opts.extra ?? [])];
  if (!list.length || !probes.length) return { kind: "empty" };
  const [a, b] = rank(probes, list, opts.agg);
  const second = b?.d ?? null;
  if (!a || a.d > MATCH_MAX_DISTANCE) return { kind: "none", best: a?.d ?? null, second, mirror: a?.mirror ?? false };
  if (b && b.d - a.d < MATCH_MIN_MARGIN) return { kind: "ambiguous", ids: [a.employeeId, b.employeeId], d: a.d, second: b.d, mirror: a.mirror };
  if (a.d > SOLO_MAX_DISTANCE && supporting(probes, list.find((c) => c.employeeId === a.employeeId)!, opts.agg) < 2) {
    return { kind: "none", best: a.d, second, mirror: a.mirror };
  }
  return { kind: "match", employeeId: a.employeeId, d: a.d, second, mirror: a.mirror };
}

/** data-URL → tekshirilgan, qayta kodlangan JPEG fayli (sharp: faqat JPEG/PNG/WEBP, metadata tashlanadi). */
async function snapshotFile(dataUrl: string): Promise<File> {
  const raw = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const img = await faceImage(raw);
  return new File([new Uint8Array(Buffer.from(img.base64, "base64"))], "yuz.jpg", { type: "image/jpeg" });
}

/**
 * Dalil-kadr va yuborilgan vektorlar bir yuzmi: server kadrdan vektorni o'zi hisoblaydi (brauzerdagi bilan bir xil
 * model) va eng yaqin yuborilgan vektorgacha masofani oladi. Kadrda yuz topilmasa yoki masofa katta bo'lsa — rad:
 * skript bilan boshqa odamning vektorini va o'zining kadrini yuborib bo'lmaydi.
 */
async function photoMatchesProbes(dataUrl: string, probes: number[][]): Promise<{ ok: true; d: number } | { ok: false; error: string }> {
  const raw = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  let v: Awaited<ReturnType<typeof faceDescriptor>>;
  try { v = await faceDescriptor(raw); } catch (e) {
    if (e instanceof FaceImageError || e instanceof FaceBusyError) return { ok: false, error: e.message };
    console.error("[face-id] kadr vektori hisoblanmadi:", (e as Error).message);
    return { ok: false, error: "Yuz tekshiruvi vaqtincha ishlamadi — qayta urining" };
  }
  if (!v) return { ok: false, error: "Kadrda yuz topilmadi — kameraga to'g'ri qarab, yorug' joyda qayta urining" };
  const d = Math.min(...probes.map((p) => distance(v!.descriptor, p)));
  if (!(d <= PHOTO_PROBE_MAX)) return { ok: false, error: "Kadr va yuz ma'lumoti bir-biriga mos emas — qayta urining" };
  if (Math.abs(v.nose - 0.5) > PHOTO_MAX_TURN) return { ok: false, error: TURNED_MSG };
  return { ok: true, d };
}

async function saveSnapshot(employeeId: string, dataUrl: string): Promise<string | null> {
  try {
    const saved = await saveEmployeeFile(employeeId, await snapshotFile(dataUrl), { imageOnly: true });
    return saved && !("error" in saved) ? saved.stored : null;
  } catch (e) {
    // Kadr saqlanmasa ham davomat yoziladi — u faqat dalil; sababi server logida
    console.error("[face-id] kadr saqlanmadi:", (e as Error).message);
    return null;
  }
}

// ───────────────────────── Skaner: kim keldi / ketdi ─────────────────────────

const ScanBody = z.object({
  probes: z.array(Descriptor).min(1).max(SCAN_PROBES + 2),
  photo: Snapshot,
  mode: z.enum(["auto", "in", "out"]),
});

const fail = (code: FaceScanFail["code"], error: string, employee?: FaceScanFail["employee"]): FaceScanFail => ({ ok: false, code, error, ...(employee ? { employee } : {}) });

/**
 * Kelgandan beri o'tgan daqiqa. `workedMinutes` teng vaqtni (08:12 → 08:12) tungi smena deb 24 soat hisoblaydi —
 * skaner oldida bir daqiqada qayta turish odatiy, shuning uchun bugungi yozuvda oddiy ayirma; kechagisida — tungi smena.
 */
function sinceCheckIn(checkIn: string | null, now: string, sameDay: boolean): number | null {
  if (!sameDay) return workedMinutes(checkIn, now);
  const a = toMinutes(checkIn), b = toMinutes(now);
  return a === null || b === null ? null : Math.max(0, b - a);
}

/** Skaner/ro'yxatga olishni bajaruvchi: veb sessiya yoki mobil foydalanuvchi (ECO) — `userId` audit uchun. */
export type FaceActor = { userId: string; role: Session["role"]; perms?: Session["perms"] };

/** Skaner ruxsati va urinishlar chegarasi — veb skaner va mobil kiosk uchun umumiy. */
export function scanGate(s: FaceActor): { ok: true; scope: FaceScope } | { ok: false; fail: FaceScanFail } {
  const scope = faceScope(s);
  if (!scope) return { ok: false, fail: fail("FORBIDDEN", "Davomat skaneri sizning lavozimingiz uchun ochilmagan") };
  // Navbatda turgan 30–40 kishi bir daqiqada o'tadi; skript bilan urinishga qarshi chegara
  if (!hit(`face-scan:${s.userId}`, 60, 60_000)) return { ok: false, fail: fail("RATE_LIMITED", "Juda ko'p urinish — bir daqiqadan keyin davom eting") };
  return { ok: true, scope };
}

export async function scanFace(s: Session, raw: unknown): Promise<FaceScanResult> {
  const g = scanGate(s);
  if (!g.ok) return g.fail;
  const p = ScanBody.safeParse(raw);
  if (!p.success) return fail("BAD_REQUEST", p.error.issues[0]?.message ?? "Ma'lumot noto'g'ri");
  const { probes, photo, mode } = p.data;

  const m = await matchFace(probes.map((p) => [p]));
  // Server tekshiruvi (kadr ↔ vektor) — faqat kimdir topilganda (bo'sh bazada/tanilmaganda hisob keraksiz)
  if (m.kind === "match" || m.kind === "ambiguous") {
    const pc = await photoMatchesProbes(photo, probes);
    if (!pc.ok) return fail("PHOTO_MISMATCH", pc.error);
  }
  return recordScan(s, g.scope, m, mode, (employeeId) => saveSnapshot(employeeId, photo));
}

/**
 * Tanish natijasi → davomat yozuvi (keldi / ketdi / allaqachon). `savePhoto` — dalil-kadrni saqlaydi (veb: data-URL,
 * mobil: tasdiqlangan kamera kadri); faqat haqiqatan yozilganda chaqiriladi.
 */
export async function recordScan(s: FaceActor, scope: FaceScope, m: Match, mode: FaceMode, savePhoto: (employeeId: string) => Promise<string | null>): Promise<FaceScanResult> {
  if (m.kind === "empty") return fail("NO_TEMPLATES", "Hali hech kimning yuzi ro'yxatga olinmagan — otdel kadr «Yuzlarni ro'yxatga olish» bo'limida xodimlarni qo'shadi");
  if (m.kind === "none") {
    const near = m.best != null ? ` (eng yaqin o'xshashlik ${similarity(m.best)}%)` : "";
    return fail("NO_MATCH", `Yuz tanilmadi${near} — ro'yxatga olinmagan yoki kadr sifatsiz. Yaqinroq kelib, kameraga to'g'ri qarang`);
  }
  if (m.kind === "ambiguous") {
    const names = await db.employee.findMany({ where: { id: { in: m.ids } }, select: { fullName: true } });
    return fail("AMBIGUOUS", `Aniq emas (${names.map((n) => n.fullName).join(" yoki ")}, o'xshashlik ${similarity(m.d)}%) — yorug'roq joyda qayta urining`);
  }

  const e = await db.employee.findUnique({ where: { id: m.employeeId }, select: { id: true, fullName: true, position: true, workSchedule: true } });
  if (!e) return fail("NO_MATCH", "Yuz tanilmadi — qayta urining");
  const who = { id: e.id, fullName: e.fullName, position: e.position };
  if (scope === "sex" && !(await productionStaff()).members.some((x) => x.id === e.id)) {
    return fail("OUT_OF_SCOPE", `${e.fullName} sex tarkibida emas — uning davomatini otdel kadr belgilaydi`, who);
  }

  const sim = similarity(m.d);
  const iso = today();
  const now = nowHHMM();
  const shift = await dayPlan(e.id, iso); // grafikdagi katak, bo'lmasa kartadagi smena
  const { today: t, yesterday: y } = await openRecord(e.id, iso);
  // Ochiq yozuv: bugun kelgan va ketmagan, bo'lmasa kechagi tungi smena
  const open = t?.status === "PRESENT" && t.checkIn && !t.checkOut ? t : !t && nightOpen(y, now) ? y : null;
  const already = (text: string, hint: string | null, time: string | null): FaceScanResult =>
    ({ ok: true, kind: "already", employee: who, time, text, hint, similarity: sim, attendanceId: (t ?? y)?.id ?? null });

  let kind: "in" | "out";
  if (mode !== "auto") kind = mode;
  else if (open) {
    const since = sinceCheckIn(open.checkIn, now, open === t);
    if (since !== null && since < AUTO_OUT_AFTER_MIN) return already(`Bugun ${open.checkIn} da kelgan`, `«Ketdi» kelgandan ${AUTO_OUT_AFTER_MIN} daqiqa o'tgach belgilanadi`, open.checkIn);
    kind = "out";
  } else if (t?.status === "PRESENT" && t.checkOut) return already(`Bugun ${t.checkIn ?? "—"}–${t.checkOut}`, "Kelish va ketish belgilangan", t.checkOut);
  else kind = "in";

  const meta = { xodim: e.fullName, faceId: true, masofa: Math.round(m.d * 1000) / 1000, oxshashlik: sim, rejim: mode };

  if (kind === "in") {
    if (t?.status === "PRESENT" && t.checkIn) return already(`Bugun ${t.checkIn} da kelgan`, mode === "in" ? "Ketishni belgilash uchun «Ketdi» yoki «Avto» rejimini tanlang" : null, t.checkIn);
    if (t && t.status !== "PRESENT" && t.status !== "ABSENT") {
      return fail("MARKED_OTHER", `${e.fullName}: bugun «${markOf(t.status).label}» deb belgilangan — o'zgartirish otdel kadr tabelida`, who);
    }
    const late = lateToStore(now, shift.start);
    const stored = await savePhoto(e.id);
    const data = {
      status: "PRESENT" as const, checkIn: now, checkOut: null, markedById: s.userId, source: FACE_SOURCE, lateMinutes: late,
      ...(stored ? { facePhoto: stored, faceVerifiedAt: new Date() } : {}),
    };
    const date = dayUtc(iso);
    const a = await db.$transaction(async (tx) => {
      const a = await tx.attendance.upsert({ where: { employeeId_date: { employeeId: e.id, date } }, create: { employeeId: e.id, date, ...data }, update: data });
      await audit(tx, s.userId, "UPDATE", "Attendance", a.id, t ? { status: t.status, checkIn: t.checkIn } : undefined, { ...meta, keldi: now });
      return a;
    });
    notifyLateAfter(s.userId, { employeeId: e.id, checkIn: now, lateMinutes: late, iso });
    // Kun ichida qayta "Keldi" (avval Kelmadi deb belgilangan) — eski kadr diskda qolmasin
    if (t?.facePhoto && stored && t.facePhoto !== stored) await removeEmployeeFile(t.facePhoto);
    return { ok: true, kind: "in", employee: who, time: now, text: `Keldi ${now}`, hint: late ? `${late} daq kechikdi` : "O'z vaqtida", similarity: sim, attendanceId: a.id };
  }

  // Ketdi
  if (!open) {
    if (t?.status === "PRESENT" && t.checkOut) return already(`Bugun ${t.checkOut} da ketgan`, null, t.checkOut);
    if (t && t.status !== "PRESENT") return fail("MARKED_OTHER", `${e.fullName}: bugun «${markOf(t.status).label}» deb belgilangan`, who);
    return fail("NO_CHECKIN", `${e.fullName}: bugun kelgani belgilanmagan — avval «Keldi» (yoki «Avto») rejimida skaner qiling`, who);
  }
  const w = sinceCheckIn(open.checkIn, now, open === t);
  // Bir daqiqada kelib-ketish: tabelda "08:12–08:12" 24 soat bo'lib hisoblanardi — yozilmaydi
  if (w === 0) return already(`Hozirgina (${open.checkIn}) kelgan`, "Ketishni bir daqiqadan keyin belgilang", open.checkIn);
  if (w !== null && w > MAX_SHIFT_MINUTES) {
    return fail("SHIFT_TOO_LONG", `${e.fullName}: smena ${MAX_SHIFT_MINUTES / 60} soatdan uzun bo'lib qoldi (${open.checkIn} da kelgan) — ketish vaqtini otdel kadr qo'yadi`, who);
  }
  const stored = await savePhoto(e.id);
  await db.$transaction(async (tx) => {
    await tx.attendance.update({ where: { id: open.id }, data: { checkOut: now, ...(stored ? { checkOutPhoto: stored } : {}) } });
    await audit(tx, s.userId, "UPDATE", "Attendance", open.id, { checkOut: null }, { ...meta, ketdi: now });
  });
  const early = earlyBy(now, shift.end);
  return {
    ok: true, kind: "out", employee: who, time: now, text: `Ketdi ${now}`,
    hint: [`Keldi ${open.checkIn}`, w === null ? null : w < 60 ? `${w} daq` : hoursText(w), early ? `${early} daq erta` : null].filter(Boolean).join(" · "),
    similarity: sim, attendanceId: open.id,
  };
}

// ───────────────────────── Ro'yxatga olish ─────────────────────────

const EnrollBody = z.object({
  employeeId: z.string().trim().min(1).max(64),
  samples: z.array(z.object({ descriptor: Descriptor, score: z.number().min(0).max(1) }))
    .min(ENROLL_MIN_SAMPLES, `Kamida ${ENROLL_MIN_SAMPLES} ta namuna kerak`).max(ENROLL_MAX_SAMPLES),
  photo: Snapshot,
  consent: z.literal(true, { message: "Xodim roziligini belgilang" }),
});

export type EnrollResult = { ok: true; count: number; note: string } | { ok: false; error: string };

/** Ro'yxatga olish ruxsati va urinishlar chegarasi — veb va mobil uchun umumiy. */
export function enrollGate(s: FaceActor): string | null {
  if (!canEnrollFaces(s)) return "Yuzni ro'yxatga olish — otdel kadr vakolati";
  if (!hit(`face-enroll:${s.userId}`, 20, 60_000)) return "Juda ko'p urinish — bir daqiqa kuting";
  return null;
}

export async function enrollFace(s: Session, raw: unknown): Promise<EnrollResult> {
  const denied = enrollGate(s);
  if (denied) return { ok: false, error: denied };
  const p = EnrollBody.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Ma'lumot noto'g'ri" };
  const { employeeId, samples, photo } = p.data;
  const pc = await photoMatchesProbes(photo, samples.map((x) => x.descriptor));
  if (!pc.ok) return { ok: false, error: pc.error };
  return saveEnrollment(s, employeeId, samples, (id) => saveSnapshot(id, photo));
}

/**
 * Boshqa xodim kartasida emasligini tekshirish usuli: sukut — namunalarning o'zi, "mean" (veb); mobil — ko'zgu-aks
 * variantli probe'lar va "min" (kiosk tanishi bilan bir xil yig'ish: kiosk bu yuzni boshqa xodim deb taniy oladigan
 * bo'lsa — ro'yxatga olinmaydi).
 */
export type DupCheck = { probes: Probe[]; agg: Aggregate };

/**
 * Ro'yxatga olishdan oldingi tekshiruv (namuna soni tekshirilmaydi — chaqiruvchida): xodim faol, namunalar o'zaro mos
 * (kadrga boshqa odam kirmagan), yuz boshqa faol xodim kartasida yo'q. Mobil ikki bosqichli ro'yxatga olish
 * (`lib/mobile/face-kiosk.ts`) birinchi bosqichda shuni chaqiradi, saqlashda — `saveEnrollment` qayta tekshiradi.
 */
export async function checkEnrollment(employeeId: string, vecs: number[][], dup?: DupCheck): Promise<{ ok: true; employee: { id: string; fullName: string } } | { ok: false; error: string }> {
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, isActive: true, firedAt: true } });
  if (!e) return { ok: false, error: "Xodim topilmadi — sahifani yangilang" };
  if (!e.isActive || e.firedAt) return { ok: false, error: `${e.fullName} faol emas — ishdan bo'shagan xodimning yuzi olinmaydi` };
  for (let i = 0; i < vecs.length; i++) for (let j = i + 1; j < vecs.length; j++) {
    if (distance(vecs[i]!, vecs[j]!) > ENROLL_SELF_MAX) return { ok: false, error: "Namunalar bir-biriga mos emas — kadrga boshqa odam kirib qolgan bo'lishi mumkin. Qayta urining (kadrda faqat xodimning o'zi tursin)" };
  }
  const [near] = rank(dup?.probes ?? vecs.map((v) => [v]), await candidates(e.id), dup?.agg ?? "mean");
  if (near && near.d < DUPLICATE_DISTANCE) {
    const other = await db.employee.findUnique({ where: { id: near.employeeId }, select: { fullName: true } });
    return { ok: false, error: `Bu yuz «${other?.fullName ?? "boshqa xodim"}» kartasida allaqachon ro'yxatda. Bir odam ikki kartada bo'lmaydi — avval o'sha xodimning yuzini o'chiring` };
  }
  return { ok: true, employee: { id: e.id, fullName: e.fullName } };
}

/**
 * Namunalarni tekshirib saqlaydi (o'zaro mos, boshqa xodim kartasida yo'q) — veb (brauzer vektorlari, kadr bilan
 * tekshirilgan) va mobil (vektorlar serverda kadrlardan hisoblangan) uchun umumiy. Rozilik chaqiruvchida tekshiriladi.
 * Xodimning eski namunalari yangilari bilan almashtiriladi; birinchi namunaga dalil-kadr (`savePhoto`) biriktiriladi.
 */
export async function saveEnrollment(s: FaceActor, employeeId: string, samples: { descriptor: number[]; score: number }[], savePhoto: (employeeId: string) => Promise<string | null>, dup?: DupCheck): Promise<EnrollResult> {
  if (samples.length < ENROLL_MIN_SAMPLES) return { ok: false, error: `Kamida ${ENROLL_MIN_SAMPLES} ta namuna kerak` };
  const c = await checkEnrollment(employeeId, samples.map((x) => x.descriptor), dup);
  if (!c.ok) return c;
  const e = c.employee;

  const stored = await savePhoto(e.id);
  const old = await db.$transaction(async (tx) => {
    await lockFace(tx, e.id);
    const old = await tx.faceTemplate.findMany({ where: { employeeId: e.id }, select: { photo: true } });
    await tx.faceTemplate.deleteMany({ where: { employeeId: e.id } });
    await tx.faceTemplate.createMany({
      data: samples.map((x, i) => ({ employeeId: e.id, descriptor: x.descriptor, score: x.score, photo: i === 0 ? stored : null, createdById: s.userId })),
    });
    await tx.employee.update({ where: { id: e.id }, data: { faceConsentAt: new Date() } });
    await audit(tx, s.userId, old.length ? "UPDATE" : "CREATE", "FaceTemplate", e.id, old.length ? { namuna: old.length } : undefined, { xodim: e.fullName, namuna: samples.length, rozilik: true });
    return old;
  });
  invalidateFaceTemplates();
  await Promise.all(old.map((o) => removeEmployeeFile(o.photo)));
  return { ok: true, count: samples.length, note: `${e.fullName}: yuz ro'yxatga olindi (${samples.length} namuna)` };
}

export async function deleteFace(s: FaceActor, employeeId: string): Promise<{ ok: true; note: string } | { ok: false; error: string }> {
  if (!canEnrollFaces(s)) return { ok: false, error: "Yuzni o'chirish — otdel kadr vakolati" };
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true } });
  if (!e) return { ok: false, error: "Xodim topilmadi" };
  const old = await db.$transaction(async (tx) => {
    await lockFace(tx, e.id);
    const old = await tx.faceTemplate.findMany({ where: { employeeId: e.id }, select: { photo: true } });
    if (!old.length) return old;
    await tx.faceTemplate.deleteMany({ where: { employeeId: e.id } });
    await tx.employee.update({ where: { id: e.id }, data: { faceConsentAt: null } });
    await audit(tx, s.userId, "DELETE", "FaceTemplate", e.id, { namuna: old.length }, { xodim: e.fullName });
    return old;
  });
  invalidateFaceTemplates();
  await Promise.all(old.map((o) => removeEmployeeFile(o.photo)));
  return { ok: true, note: old.length ? `${e.fullName}: yuz ma'lumoti o'chirildi` : "O'chiriladigan yuz ma'lumoti yo'q" };
}

/** Bir xodim namunalarini o'zgartiruvchi tranzaksiyalar navbat bilan (ro'yxatga olish / o'chirish / moslashuvchan namuna). */
const lockFace = (tx: Prisma.TransactionClient, employeeId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"face:" + employeeId}))`;

// ───────────────────────── Moslashuvchan namuna ─────────────────────────

/**
 * Ishonchli tanishdan keyin kadr vektorini xodimning namunalariga qo'shadi (`auto`) — vaqt o'tib yuz o'zgarsa (yorug'lik,
 * soqol, yosh) ham tanilsin. Chaqiruvchi kafolatlaydi: tanish o'tgan ("begona odam" qoidasi bilan) va jonlilik
 * topshirig'i bajarilgan, vektorlar serverda kadrdan hisoblangan (veb skaner vektori brauzerdan keladi — o'rganilmaydi).
 * Bu yerda qo'shimcha, qattiqroq shartlar — birortasi bajarilmasa hech narsa yozilmaydi:
 *   · eng yaqin o'z namunasigacha `ADAPT_MIN_DISTANCE` ≤ d < `ADAPT_MAX_DISTANCE`;
 *   · saqlanadigan vektor QO'LDA olingan namunalarga ham `MATCH_MAX_DISTANCE` ichida — avtomatik namunalar bir-biriga
 *     tayanib asl yuzdan zanjir bo'lib uzoqlashmaydi;
 *   · boshqa xodimlarning (faol-nofaol hammasi) eng yaqini o'zinikidan kamida `MATCH_MIN_MARGIN` uzoq (kiosk 1:N
 *     "aniq emas" qoidasi) va saqlanadigan vektor ularga `DUPLICATE_DISTANCE` dan yaqin emas (ro'yxatga olish qoidasi);
 *   · oxirgi avtomatik namunadan `ADAPT_MIN_INTERVAL_MS` o'tgan.
 * Avtomatik namunalar ≤ `ADAPT_MAX_AUTO`, jami ≤ `ENROLL_MAX_SAMPLES`: joy bo'lmasa eng eski AVTOMATIK namuna
 * almashtiriladi, qo'lda olinganlar hech qachon o'chirilmaydi (o'rin qolmasa — qo'shilmaydi). Saqlanadigan vektor — eng
 * yaqin chiqqan variant (ko'zgu-aks bo'lsa aksi: namunalar bilan bir yo'nalishda). Qoidalar faqat `distance` va
 * yuqoridagi chegaralarga tayanadi — model almashsa chegaralar bilan birga moslanadi. Xato tanishni buzmaydi (faqat log).
 */
export async function learnFaceSample(employeeId: string, probes: Probe[], ctx: { userId: string }): Promise<boolean> {
  try {
    return await learn(employeeId, probes, ctx.userId);
  } catch (e) {
    console.error("[face-id] moslashuvchan namuna saqlanmadi:", (e as Error).message);
    return false;
  }
}

const anchored = (v: number[], manual: number[][]) => manual.some((t) => distance(v, t) <= MATCH_MAX_DISTANCE);

async function learn(employeeId: string, probes: Probe[], userId: string): Promise<boolean> {
  const rows = await faceTemplates();
  const own = rows.filter((r) => r.employeeId === employeeId);
  const manual = own.filter((r) => !r.auto).map((r) => r.descriptor);
  if (!manual.length || !probes.length) return false;
  const best = nearest(probes, own.map((r) => r.descriptor));
  const v = best.v;
  if (!v || !(best.d >= ADAPT_MIN_DISTANCE && best.d < ADAPT_MAX_DISTANCE) || !anchored(v, manual)) return false;
  const others = rows.filter((r) => r.employeeId !== employeeId).map((r) => r.descriptor);
  if (others.length) {
    if (nearest(probes, others).d < best.d + MATCH_MIN_MARGIN) return false;
    if (others.some((t) => distance(v, t) < DUPLICATE_DISTANCE)) return false;
  }

  const added = await db.$transaction(async (tx) => {
    await lockFace(tx, employeeId);
    const cur = await tx.faceTemplate.findMany({ where: { employeeId }, select: { id: true, auto: true, descriptor: true, createdAt: true }, orderBy: { createdAt: "asc" } });
    const autos = cur.filter((t) => t.auto);
    const man = cur.filter((t) => !t.auto).map((t) => t.descriptor);
    // Kesh o'qilgandan beri qayta ro'yxatga olingan / o'chirilgan bo'lishi mumkin — langar bazadagi namunalar bo'yicha
    if (!man.length || !anchored(v, man)) return false;
    const last = autos.at(-1);
    if (last && Date.now() - last.createdAt.getTime() < ADAPT_MIN_INTERVAL_MS) return false;
    const cap = Math.min(ADAPT_MAX_AUTO, ENROLL_MAX_SAMPLES - man.length);
    if (cap <= 0) return false;
    const drop = autos.slice(0, Math.max(0, autos.length - cap + 1)).map((t) => t.id);
    if (drop.length) await tx.faceTemplate.deleteMany({ where: { id: { in: drop }, auto: true } });
    await tx.faceTemplate.create({ data: { employeeId, descriptor: v, auto: true, createdById: userId } });
    await audit(tx, userId, "CREATE", "FaceTemplate", employeeId, drop.length ? { avtoNamuna: autos.length } : undefined, { avtoNamuna: autos.length - drop.length + 1, masofa: Math.round(best.d * 1000) / 1000 });
    return true;
  });
  if (added) invalidateFaceTemplates();
  return added;
}

// ───────────────────────── Sahifa ma'lumotlari ─────────────────────────

export type RosterRow = {
  id: string; fullName: string; position: string;
  samples: number; enrolledAt: string | null; templatePhotoId: string | null;
};

/** Faol xodimlar va ularning yuz namunalari soni (ro'yxatga olish jadvali) — faqat qo'lda olinganlar (moslashuvchanlar sanalmaydi). */
export async function faceRoster(): Promise<RosterRow[]> {
  const [emps, tpl] = await Promise.all([
    db.employee.findMany({ where: { isActive: true, firedAt: null }, orderBy: [{ fullName: "asc" }], select: { id: true, fullName: true, position: true } }),
    db.faceTemplate.findMany({ where: { auto: false }, select: { id: true, employeeId: true, photo: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
  ]);
  const by = new Map<string, { n: number; at: Date; photoId: string | null }>();
  for (const t of tpl) {
    const cur = by.get(t.employeeId) ?? { n: 0, at: t.createdAt, photoId: null };
    by.set(t.employeeId, { n: cur.n + 1, at: t.createdAt > cur.at ? t.createdAt : cur.at, photoId: cur.photoId ?? (t.photo ? t.id : null) });
  }
  return emps.map((e) => {
    const f = by.get(e.id);
    return { ...e, samples: f?.n ?? 0, enrolledAt: f ? f.at.toISOString() : null, templatePhotoId: f?.photoId ?? null };
  });
}

export type FaceLogRow = {
  key: string; attendanceId: string; kind: "in" | "out"; time: string;
  employee: { id: string; fullName: string; position: string }; photo: boolean;
};

/**
 * Tanlangan kunda (sukut — bugun) yuz bilan yozilgan kelish/ketishlar (yangisi tepada): ERP skaneri, ECO kioski va xodimning o'zi
 * ilovadan «Keldim»/«Ketdim» (SELF_FACE) — hammasi. Sex boshlig'iga — faqat sex xodimlari.
 */
export async function todayFaceLog(scope: FaceScope, day: string = today()): Promise<FaceLogRow[]> {
  const rows = await db.attendance.findMany({
    where: { date: dayUtc(day), OR: [{ source: FACE_SOURCE }, { facePhoto: { not: null } }, { checkOutPhoto: { not: null } }] },
    select: { id: true, source: true, checkIn: true, checkOut: true, facePhoto: true, checkOutPhoto: true, employee: { select: { id: true, fullName: true, position: true } } },
  });
  const sex = scope === "sex" ? new Set((await productionStaff()).members.map((m) => m.id)) : null;
  const out: FaceLogRow[] = [];
  for (const r of rows) {
    if (sex && !sex.has(r.employee.id)) continue;
    if ((r.source === FACE_SOURCE || r.facePhoto) && r.checkIn) out.push({ key: `${r.id}:in`, attendanceId: r.id, kind: "in", time: r.checkIn, employee: r.employee, photo: !!r.facePhoto });
    if (r.checkOutPhoto && r.checkOut) out.push({ key: `${r.id}:out`, attendanceId: r.id, kind: "out", time: r.checkOut, employee: r.employee, photo: true });
  }
  return out.sort((a, b) => b.time.localeCompare(a.time));
}

/**
 * Kadr faylini berishdan oldin: kim ko'ra oladi. Davomat kadri — jurnal ko'lami bilan bir xil (`faceLogScope`: sex boshlig'i
 * va Ish boshqaruvchi faqat sex xodiminikini), ro'yxatga olish kadri — faqat otdel kadr darajasi.
 */
export async function facePhotoFor(s: Pick<Session, "role" | "perms">, q: { a?: string | null; k?: string | null; t?: string | null }): Promise<string | null> {
  const scope = faceLogScope(s);
  if (!scope) return null;
  if (q.t) {
    if (!canEnrollFaces(s)) return null; // ro'yxatga olish kadri — faqat yuz oluvchi (otdel kadr)
    const t = await db.faceTemplate.findUnique({ where: { id: q.t }, select: { photo: true } });
    return t?.photo ?? null;
  }
  if (!q.a) return null;
  const a = await db.attendance.findUnique({ where: { id: q.a }, select: { employeeId: true, facePhoto: true, checkOutPhoto: true } });
  if (!a) return null;
  if (scope === "sex" && !(await productionStaff()).members.some((m) => m.id === a.employeeId)) return null;
  return q.k === "out" ? a.checkOutPhoto : a.facePhoto;
}
