import Anthropic from "@anthropic-ai/sdk";
import { BOT_ALLOWED } from "@/lib/telegram/access";
import { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isTestMode } from "@/lib/test-mode";
import { formatPhone } from "@/lib/phone";
import { SITE_URL } from "@/lib/site";
import { money } from "@/lib/format";
import { addDaysIso, todayIso, tzDateTime } from "@/lib/crm/dates";
import { AUTO_TASK_TIME, freeTaskSlot } from "@/lib/crm/task-slot";
import { recordUrl } from "@/lib/pbx/onlinepbx";
import { systemUserId } from "@/lib/pbx/sync";
import { STT_BALANCE_TEXT, SttBalanceError, SttError, sttEnabled, sttNoBalance, sttPaused, sttResume, transcribeLong } from "@/lib/telegram/stt";

/**
 * AI qo'ng'iroq tahlili: tugagan suhbat (onlinePBX yozuvi) → matn (STT, `lib/telegram/stt.ts`) → Claude tahlili →
 *   — `CrmCall.transcript` / `aiResult` (call-markaz kartasida ko'rinadi);
 *   — mijoz kartasiga AI izohi (`CrmNote`);
 *   — suhbatda keyingi qadam kelishilgan bo'lsa («3 kundan keyin qo'ng'iroq qiling») — `CrmTask` operatorga;
 *   — operator va direktorga Telegram xabar.
 * PBX kuzatuvchisi (`lib/pbx/watch.ts`) har daqiqada chaqiradi. Yoqish — CRM → Sozlamalar → Telefoniya («AI tahlil»).
 * Holat o'tishlari shartli `updateMany` bilan: ikki jarayon bitta qo'ng'iroqni ikki marta tahlil qilmaydi.
 */

export type CallAi = {
  summary: string;
  need: string | null;
  products: { name: string; productId?: string | null; qty: number | null; unit: string | null; price?: number | null; total?: number | null }[];
  priceAsked: boolean;
  priceQuoted: string | null;
  objections: string[];
  address: string | null;
  deliveryWhen: string | null;
  interest: "HOT" | "WARM" | "COLD" | "NONE";
  sentiment: "POSITIVE" | "NEUTRAL" | "NEGATIVE";
  next: { kind: "CALL" | "MEETING" | "REMIND" | "OTHER"; date: string; time: string | null; text: string } | null;
  operatorScore: number;
  operatorTips: string[];
  model?: string;
  stt?: string;
};

export const INTEREST_LABEL: Record<CallAi["interest"], string> = { HOT: "Issiq", WARM: "Iliq", COLD: "Sovuq", NONE: "Qiziqish yo'q" };
export const SENTIMENT_LABEL: Record<CallAi["sentiment"], string> = { POSITIVE: "Ijobiy", NEUTRAL: "Neytral", NEGATIVE: "Salbiy" };
export const NEXT_LABEL: Record<NonNullable<CallAi["next"]>["kind"], string> = { CALL: "Qo'ng'iroq", MEETING: "Uchrashuv", REMIND: "Eslatma", OTHER: "Boshqa" };

const MAX_TRIES = 6;
/** Balans to'ldirilishini kutgan qo'ng'iroq shuncha kundan keyin o'zi tahlil qilinmaydi (eski suhbatdan vazifa va xabar yog'ilmasin) */
const BALANCE_WAIT_DAYS = 2;
const MAX_BYTES = 40 * 1024 * 1024;
const MAX_TALK_SEC = 30 * 60;
const MODEL = "claude-sonnet-5-5";

export const callAiReady = () => !isTestMode() && sttEnabled() && !!process.env.ANTHROPIC_API_KEY;

/* ───────────── Claude ───────────── */

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", description: "Suhbatning 2–4 jumlali xulosasi: kim, nima uchun qo'ng'iroq, nima kelishildi" },
    need: { type: ["string", "null"], description: "Mijozga aniq nima kerak (mahsulot, hajm, maqsad). Aytilmagan bo'lsa null" },
    products: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Mahsulot. KATALOGda mos kelsa — katalogdagi nomni aynan ko'chir; bo'lmasa suhbatdagicha" },
          qty: { type: ["number", "null"], description: "Miqdor (aytilmagan bo'lsa null)" },
          unit: { type: ["string", "null"], description: "m3, dona, t… (aytilmagan bo'lsa null)" },
        },
        required: ["name", "qty", "unit"],
        additionalProperties: false,
      },
    },
    priceAsked: { type: "boolean", description: "Mijoz narx so'radimi" },
    priceQuoted: { type: ["string", "null"], description: "Operator aytgan narx (matn ko'rinishida), aytilmagan bo'lsa null" },
    objections: { type: "array", items: { type: "string" }, description: "Mijoz e'tirozlari / to'siqlar (qimmat, uzoq, boshqa zavod…)" },
    address: { type: ["string", "null"], description: "Obyekt manzili, aytilgan bo'lsa" },
    deliveryWhen: { type: ["string", "null"], description: "Qachon kerak (sana yoki «ertaga», «keyingi hafta»), aytilgan bo'lsa" },
    interest: { type: "string", enum: ["HOT", "WARM", "COLD", "NONE"], description: "Xarid ehtimoli" },
    sentiment: { type: "string", enum: ["POSITIVE", "NEUTRAL", "NEGATIVE"] },
    next: {
      type: ["object", "null"],
      description: "Suhbatda kelishilgan yoki mantiqan kerak bo'lgan keyingi qadam. Hech narsa kerak bo'lmasa null",
      properties: {
        kind: { type: "string", enum: ["CALL", "MEETING", "REMIND", "OTHER"] },
        date: { type: "string", description: "YYYY-MM-DD. «3 kundan keyin» — BUGUN sanasiga 3 kun qo'shib hisobla. Aniq kun aytilmasa — ertangi kun" },
        time: { type: ["string", "null"], description: "HH:MM, aytilgan bo'lsa" },
        text: { type: "string", description: "Operatorga qisqa vazifa matni: nima qilish kerak" },
      },
      required: ["kind", "date", "time", "text"],
      additionalProperties: false,
    },
    operatorScore: { type: "integer", description: "1–10 ball: operator suhbatni qanday olib bordi (salom, ehtiyojni aniqlash, narx, keyingi qadam)" },
    operatorTips: { type: "array", items: { type: "string" }, description: "Operatorga 0–3 ta aniq maslahat" },
  },
  required: ["summary", "need", "products", "priceAsked", "priceQuoted", "objections", "address", "deliveryWhen", "interest", "sentiment", "next", "operatorScore", "operatorTips"],
  additionalProperties: false,
} as const;

const SYSTEM = `Sen beton zavodi (tayyor beton m³, ustun, FBS blok va boshqa beton mahsulotlar) sotuv bo'limining tahlilchisisan.
Senga operator va mijoz o'rtasidagi telefon suhbatining avtomatik matni beriladi. Matnda xatolar, o'zbek-rus aralash so'zlar, kirill bo'lishi mumkin,
kim gapirgani ajratilmagan — mazmunidan tushun (savol beruvchi/narx so'rovchi — odatda mijoz, narx aytuvchi — operator).
Faqat suhbatda bor narsani yoz; aytilmaganini o'ylab topma (null yoki bo'sh ro'yxat). Barcha matnlar o'zbek tilida, lotin yozuvida, qisqa.
Natijani berilgan JSON sxemasi bo'yicha qaytar.`;

async function analyze(input: { transcript: string; today: string; customer: string | null; operator: string | null; direction: string; catalog: string[] }): Promise<{ ai: CallAi; model: string }> {
  const client = new Anthropic();
  const model = process.env.CRM_AI_MODEL || MODEL;
  const ctx = [
    `BUGUN: ${input.today}`,
    `Qo'ng'iroq: ${input.direction === "OUT" ? "operator mijozga qildi" : "mijoz qo'ng'iroq qildi"}`,
    `Mijoz (CRM): ${input.customer ?? "noma'lum"}`,
    `Operator: ${input.operator ?? "noma'lum"}`,
    input.catalog.length ? `KATALOG (mahsulot nomlari):\n${input.catalog.join("\n")}` : "",
  ].filter(Boolean).join("\n");
  const res = await client.messages.create({
    model,
    max_tokens: 16000,
    system: [{ type: "text", text: SYSTEM }],
    // Yangi modellar majburiy tool_choice ni qabul qilmaydi (400) — natija structured output (JSON sxema) bilan olinadi
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: `${ctx}\n\nSUHBAT MATNI:\n${input.transcript.slice(0, 60_000)}` }],
  });
  if (res.stop_reason === "refusal") throw new Error("Model tahlil qilishdan bosh tortdi");
  if (res.stop_reason === "max_tokens") throw new Error("Model javobi uzilib qoldi");
  const text = res.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text;
  if (!text) throw new Error("Model natija qaytarmadi");
  return { ai: JSON.parse(text) as CallAi, model: res.model };
}

/* ───────────── Qayta ishlash ───────────── */

const validIso = (v: string | undefined | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const validTime = (v: string | undefined | null) => !!v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();

async function fetchRecord(uuid: string): Promise<Uint8Array | null> {
  const url = await recordUrl(uuid);
  if (!url) return null;
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000), cache: "no-store" });
  if (!r.ok) return null;
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error("Yozuv juda katta");
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("Yozuv juda katta");
  return buf.length > 1_000 ? buf : null;
}

/** Bitta qo'ng'iroqni tahlil qilish. Navbatdan (`runCallAi`) yoki kartadagi «Qayta tahlil» tugmasidan. */
export async function processCall(id: string, opts: { force?: boolean; byUserId?: string } = {}): Promise<{ ok: boolean; error?: string }> {
  // Egallash: faqat bo'sh (yoki qo'lda qayta tahlilda — tugagan/xato) holatdan
  const claim = await db.crmCall.updateMany({
    where: { id, state: "ENDED", talkSec: { gt: 0 }, ...(opts.force ? { aiStatus: { not: "PROCESSING" } } : { aiStatus: null }) },
    data: { aiStatus: "PROCESSING", aiTries: { increment: 1 }, aiAt: new Date(), aiError: null },
  });
  if (claim.count === 0) return { ok: false, error: "Qo'ng'iroq tahlilga mos emas yoki allaqachon ishlanmoqda" };
  if (opts.force) sttResume();

  const call = await db.crmCall.findUniqueOrThrow({
    where: { id },
    select: {
      id: true, uuid: true, direction: true, phone: true, talkSec: true, durationSec: true, startedAt: true, aiTries: true, userId: true, customerId: true, aiTaskId: true,
      user: { select: { fullName: true } },
      customer: { select: { id: true, name: true, ownerId: true } },
    },
  });

  const fail = async (error: string, retry: boolean) => {
    const final = !retry || call.aiTries >= MAX_TRIES;
    await db.crmCall.updateMany({ where: { id, aiStatus: "PROCESSING" }, data: { aiStatus: final ? "FAILED" : null, aiError: error.slice(0, 500) } });
    return { ok: false, error };
  };

  try {
    const bytes = await fetchRecord(call.uuid);
    if (!bytes) return fail("Yozuv onlinePBX'da topilmadi (yozib olish yoqilganini tekshiring)", true);

    const { text: transcript, provider } = await transcribeLong(bytes, call.durationSec || call.talkSec);
    const catalogRows = await db.product.findMany({ where: { isActive: true, price: { gt: 0 } }, select: { id: true, name: true, unit: true, price: true }, orderBy: { name: "asc" }, take: 300 });
    const { ai, model } = await analyze({
      transcript, today: todayIso(), customer: call.customer?.name ?? null, operator: call.user?.fullName ?? null, direction: call.direction,
      catalog: catalogRows.map((p) => p.name),
    });

    // Narx: katalogdagi mahsulotga mos kelsa — bazaviy narx × miqdor (AI emas, kod hisoblaydi)
    const byName = new Map(catalogRows.map((p) => [norm(p.name), p]));
    ai.products = (ai.products ?? []).map((x) => {
      const p = byName.get(norm(x.name));
      const price = p ? Number(p.price) : null;
      return { ...x, productId: p?.id ?? null, unit: x.unit ?? p?.unit ?? null, price, total: price != null && x.qty ? Math.round(price * x.qty) : null };
    });
    ai.operatorScore = Math.min(10, Math.max(1, Math.round(Number(ai.operatorScore) || 5)));
    if (ai.next && !validIso(ai.next.date)) ai.next.date = addDaysIso(todayIso(), 1);
    ai.model = model;
    ai.stt = provider;

    // Vazifa: mijoz bor, keyingi qadam bor, avval ochilmagan bo'lsa (qayta tahlil ikkinchi vazifa ochmaydi)
    let taskId: string | null = call.aiTaskId;
    const assignee = call.userId ?? call.customer?.ownerId ?? null;
    const sysId = await systemUserId();
    if (!taskId && ai.next && call.customer && assignee) {
      // Aytilgan soat (aytilmagan bo'lsa 09:00); band bo'lsa — keyingi bo'sh 5 daqiqalik vaqt, kun to'lsa keyingi ish kuni
      // (kartadagi qo'lda vazifa bilan bir xil, `task-slot.ts` → `freeTaskDue`)
      const exact = validTime(ai.next.time);
      let dueAt = new Date(`${ai.next.date}T${exact ? ai.next.time! : AUTO_TASK_TIME}:00+05:00`);
      if (!Number.isNaN(dueAt.getTime())) {
        dueAt = await freeTaskSlot(db, assignee, dueAt);
        const t = await db.crmTask.create({
          data: { customerId: call.customer.id, kind: ai.next.kind, text: `AI: ${ai.next.text}`.slice(0, 500), dueAt, assigneeId: assignee, createdById: sysId },
        });
        taskId = t.id;
      }
    }

    const done = await db.crmCall.updateMany({
      where: { id, aiStatus: "PROCESSING" },
      data: { aiStatus: "DONE", aiAt: new Date(), transcript, aiResult: ai as unknown as Prisma.InputJsonValue, aiTaskId: taskId, aiError: null },
    });
    if (done.count === 0) return { ok: false, error: "Holat o'zgargan" };

    if (call.customer && !call.aiTaskId) {
      await db.crmNote.create({ data: { customerId: call.customer.id, userId: sysId, text: noteText(ai, call.startedAt) } });
    }
    await audit(db, opts.byUserId ?? sysId, "UPDATE", "CrmCallAi", id, undefined, { status: "DONE", vazifa: taskId, model, stt: provider });

    const st = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmAiTelegram: true } });
    if (st?.crmAiTelegram !== false && !opts.force) await sendTelegram(call, ai, taskId).catch((e) => console.error("[call-ai] telegram", e));
    return { ok: true };
  } catch (e) {
    // Balans tugagan — qo'ng'iroqning aybi emas: urinish sanalmaydi, hisob to'ldirilgach navbatdan o'zi o'tadi
    if (e instanceof SttBalanceError) {
      await db.crmCall.updateMany({ where: { id, aiStatus: "PROCESSING" }, data: { aiStatus: null, aiTries: { decrement: 1 }, aiError: e.message } });
      return { ok: false, error: e.message };
    }
    const msg = e instanceof SttError ? e.message : e instanceof Error ? e.message : String(e);
    console.error("[call-ai]", id, msg);
    return fail(msg, true);
  }
}

function noteText(ai: CallAi, at: Date): string {
  const lines = [`AI tahlil (qo'ng'iroq ${tzDateTime(at)}): ${ai.summary}`];
  if (ai.need) lines.push(`Ehtiyoj: ${ai.need}`);
  if (ai.objections.length) lines.push(`E'tirozlar: ${ai.objections.join("; ")}`);
  if (ai.next) lines.push(`Keyingi qadam: ${NEXT_LABEL[ai.next.kind]} ${ai.next.date.split("-").reverse().join(".")} — ${ai.next.text}`);
  return lines.join("\n").slice(0, 2000);
}

const md = (s: string) => s.replace(/([_*`[])/g, "\\$1");

type CallForTg = { id: string; direction: string; phone: string | null; talkSec: number; userId: string | null; user: { fullName: string } | null; customer: { name: string } | null };

async function sendTelegram(call: CallForTg, ai: CallAi, taskId: string | null) {
  const { botEnabled, sendMessage } = await import("@/lib/telegram/api");
  if (!botEnabled()) return;
  const directors = await db.user.findMany({ where: { role: "DIRECTOR", isActive: true }, select: { id: true } });
  const ids = [...new Set([call.userId, ...directors.map((d) => d.id)].filter((x): x is string => !!x))];
  const accounts = await db.telegramAccount.findMany({ where: { userId: { in: ids }, ...BOT_ALLOWED }, select: { chatId: true } });
  if (!accounts.length) return;

  const who = call.customer?.name ?? (call.phone ? formatPhone(call.phone) : "Noma'lum raqam");
  const mm = `${Math.floor(call.talkSec / 60)}:${String(call.talkSec % 60).padStart(2, "0")}`;
  const lines = [
    `*AI · ${call.direction === "OUT" ? "Chiquvchi" : "Kiruvchi"} qo'ng'iroq* · ${md(who)} · ${mm}`,
    `Operator: ${md(call.user?.fullName ?? "—")} · baho ${ai.operatorScore}/10 · ${INTEREST_LABEL[ai.interest] ?? ai.interest}`,
    "",
    md(ai.summary),
  ];
  if (ai.need) lines.push(`\n*Ehtiyoj:* ${md(ai.need)}`);
  for (const p of ai.products) {
    lines.push(`• ${md(p.name)}${p.qty ? ` — ${p.qty} ${md(p.unit ?? "")}` : ""}${p.total ? ` ≈ ${money(p.total)} (bazaviy narx)` : ""}`);
  }
  if (ai.priceAsked) lines.push(`Narx so'radi${ai.priceQuoted ? `, aytildi: ${md(ai.priceQuoted)}` : " — narx aytilmagan"}`);
  if (ai.objections.length) lines.push(`*E'tirozlar:* ${md(ai.objections.join("; "))}`);
  if (ai.next) lines.push(`*Keyingi qadam:* ${NEXT_LABEL[ai.next.kind]} ${ai.next.date.split("-").reverse().join(".")}${ai.next.time ? ` ${ai.next.time}` : ""} — ${md(ai.next.text)}${taskId ? " (vazifa ochildi)" : ""}`);
  if (ai.operatorTips.length) lines.push(`*Maslahat:* ${md(ai.operatorTips.join("; "))}`);
  lines.push(`\n${SITE_URL.replace(/\/+$/, "")}/crm/callcenter/${call.id}`);
  const text = lines.join("\n");
  for (const a of accounts) await sendMessage(a.chatId, text).catch((e) => console.error("[call-ai] tg", a.chatId, e instanceof Error ? e.message : e));
}

/* ───────────── Navbat ───────────── */

const g = globalThis as { __callAiRunning?: boolean };

/**
 * Navbat: yoqilgan sanadan keyingi, yetarli gaplashilgan, hali tahlil qilinmagan qo'ng'iroqlar (bir urinishda ≤ 3 ta).
 * Osilib qolgan PROCESSING (jarayon o'chib qolgan) 15 daqiqadan keyin navbatga qaytadi.
 */
export async function runCallAi(limit = 3): Promise<number> {
  if (!callAiReady() || g.__callAiRunning) return 0;
  const st = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmAiEnabled: true, crmAiFrom: true, crmAiMinTalkSec: true } });
  if (!st?.crmAiEnabled) return 0;
  g.__callAiRunning = true;
  try {
    await db.crmCall.updateMany({
      where: { aiStatus: "PROCESSING", aiAt: { lt: new Date(Date.now() - 15 * 60_000) }, aiTries: { lt: MAX_TRIES } },
      data: { aiStatus: null },
    });
    // Juda uzun suhbat — tahlil qilinmaydi (xarajat)
    await db.crmCall.updateMany({
      where: { aiStatus: null, state: "ENDED", talkSec: { gt: MAX_TALK_SEC }, ...(st.crmAiFrom ? { startedAt: { gte: st.crmAiFrom } } : {}) },
      data: { aiStatus: "SKIPPED", aiError: "Suhbat 30 daqiqadan uzun" },
    });
    await db.crmCall.updateMany({
      where: { aiStatus: null, state: "ENDED", talkSec: { gt: 0 }, ...(sttNoBalance() ? {} : { aiError: STT_BALANCE_TEXT }), startedAt: { ...(st.crmAiFrom ? { gte: st.crmAiFrom } : {}), lt: new Date(Date.now() - BALANCE_WAIT_DAYS * 86_400_000) } },
      data: { aiStatus: "SKIPPED", aiError: `${STT_BALANCE_TEXT} (${BALANCE_WAIT_DAYS} kun kutildi)` },
    });
    if (sttPaused()) return 0;
    const rows = await db.crmCall.findMany({
      where: {
        aiStatus: null, state: "ENDED", direction: { in: ["IN", "OUT"] }, talkSec: { gte: Math.max(1, st.crmAiMinTalkSec) },
        // Yozuv onlinePBX'da ~1–2 daqiqada tayyor bo'ladi; qayta urinishlar orasida ham kamida 2 daqiqa
        OR: [{ aiAt: null }, { aiAt: { lt: new Date(Date.now() - 2 * 60_000) } }],
        ...(st.crmAiFrom ? { startedAt: { gte: st.crmAiFrom } } : {}),
      },
      orderBy: { startedAt: "asc" }, take: limit, select: { id: true },
    });
    let n = 0;
    for (const r of rows) {
      if ((await processCall(r.id)).ok) n++;
      if (sttPaused()) break;
    }
    return n;
  } finally {
    g.__callAiRunning = false;
  }
}
