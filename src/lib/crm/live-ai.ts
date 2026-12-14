import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { isTestMode } from "@/lib/test-mode";
import { findDuplicates } from "@/lib/crm/clients";
import { withNds } from "@/lib/nds";
import { sttEnabled } from "@/lib/telegram/stt";

/**
 * Jonli yordamchi (2-bosqich): brauzer telefonida suhbat paytida operator mikrofoni va mijoz ovozi alohida ~8 soniyalik
 * bo'laklarda matnga o'giriladi (`/api/crm/live-ai/stt`), har yangi mijoz gapidan keyin AI tezkor tahlil qiladi
 * (`/api/crm/live-ai/analyze`): nima so'radi, qaysi mahsulot va qancha, keyingi savol/javob maslahati.
 * Narxni AI emas, kod hisoblaydi: katalog bazaviy narxi × miqdor, perechisleniyeda QQS 12% bilan, mijozning oxirgi narxi.
 * Server holatsiz: suhbat matni brauzerda turadi, har tahlilda oxirgi qatorlar yuboriladi. Yoqish — CRM → Sozlamalar → Telefoniya.
 */

export type LiveLine = { who: "op" | "cl"; text: string };

export type LiveQuoteRow = {
  name: string; productId: string | null; qty: number | null; unit: string | null;
  price: number | null; total: number | null; totalNds: number | null; lastPrice: number | null; lastDate: string | null;
};

export type LiveAnalysis = {
  topic: string;
  clientAsks: string | null;
  suggestion: string | null;
  questions: string[];
  priceAsked: boolean;
  payment: "CASH" | "TRANSFER" | null;
  delivery: string | null;
  rows: LiveQuoteRow[];
  sum: number | null;
  sumNds: number | null;
};

const MODEL = "claude-haiku-5-5";

/** Yordamchi bo'limlari (CRM → Sozlamalar → Telefoniya → «Yordamchini sozlash») */
export type LiveOpts = { subtitles: boolean; prices: boolean; tips: boolean };

/** Yoqilgan bo'lsa — bo'limlar, aks holda null */
export async function liveAiOptions(): Promise<LiveOpts | null> {
  if (isTestMode() || !sttEnabled() || !process.env.ANTHROPIC_API_KEY) return null;
  const s = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmLiveAi: true, crmLiveSubtitles: true, crmLivePrices: true, crmLiveTips: true } });
  if (!s?.crmLiveAi) return null;
  return { subtitles: s.crmLiveSubtitles, prices: s.crmLivePrices, tips: s.crmLiveTips };
}

export async function liveAiReady(): Promise<boolean> {
  return !!(await liveAiOptions());
}

const SCHEMA = {
  type: "object",
  properties: {
    topic: { type: "string", description: "Suhbat nima haqida — 3–8 so'z" },
    clientAsks: { type: ["string", "null"], description: "Mijozning oxirgi javob berilmagan savoli yoki talabi, bo'lmasa null" },
    suggestion: { type: ["string", "null"], description: "Operator hozir nima deyishi kerak — 1–2 jumla, mijozga aytiladigan ko'rinishda. Narx kerak bo'lsa «narx panelda» de, raqam o'ylab topma" },
    questions: { type: "array", items: { type: "string" }, description: "Operator hali aniqlamagan 0–3 muhim savol (hajm, marka, manzil, sana, to'lov turi, nasos kerakmi…)" },
    priceAsked: { type: "boolean" },
    payment: { anyOf: [{ type: "string", enum: ["CASH", "TRANSFER"] }, { type: "null" }], description: "To'lov turi aytilgan bo'lsa: naqd — CASH, perechisleniye/bank — TRANSFER" },
    delivery: { type: ["string", "null"], description: "Yetkazish manzili/masofasi aytilgan bo'lsa" },
    products: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "KATALOGda mos kelsa — katalogdagi nomni aynan ko'chir" },
          qty: { type: ["number", "null"] },
          unit: { type: ["string", "null"] },
        },
        required: ["name", "qty", "unit"],
        additionalProperties: false,
      },
    },
  },
  required: ["topic", "clientAsks", "suggestion", "questions", "priceAsked", "payment", "delivery", "products"],
  additionalProperties: false,
} as const;

const SYSTEM = `Sen beton zavodi sotuv operatorining jonli yordamchisisan. Suhbat hozir davom etmoqda; matn avtomatik (xatolar, o'zbek-rus aralash bo'lishi mumkin).
OPERATOR: — zavod xodimi, MIJOZ: — qo'ng'iroqdagi xaridor. Faqat suhbatda aytilganga tayan, o'ylab topma.
Matnlar o'zbek tilida, lotin yozuvida, juda qisqa — operator gaplashayotib bir qarashda o'qiydi. Natijani berilgan JSON sxemasi bo'yicha qaytar.`;

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();

/** `canSee` — operator shu mijozni ko'ra oladimi (faqat o'z mijozlari cheklovi): ko'rmasa — mijoz nomi va oxirgi narxi ishlatilmaydi */
export async function liveAnalyze(input: { lines: LiveLine[]; phone: string | null; canSee: (customerId: string) => Promise<boolean>; opts?: LiveOpts }): Promise<LiveAnalysis> {
  const opts = input.opts ?? { subtitles: true, prices: true, tips: true };
  const lines = input.lines.slice(-60).map((l) => ({ who: l.who === "op" ? "op" : "cl", text: String(l.text).slice(0, 600) }));
  const [catalog, match] = await Promise.all([
    opts.prices ? db.product.findMany({ where: { isActive: true, price: { gt: 0 } }, select: { id: true, name: true, unit: true, price: true }, orderBy: { name: "asc" }, take: 300 }) : [],
    input.phone ? findDuplicates({ phone: input.phone }).then((d) => d[0] ?? null) : null,
  ]);
  const customer = match && (await input.canSee(match.id)) ? match : null;

  const client = new Anthropic();
  const res = await client.messages.create({
    model: process.env.CRM_LIVE_MODEL || MODEL,
    max_tokens: 4096,
    system: [
      { type: "text", text: opts.prices ? SYSTEM : `${SYSTEM}\nNarx yordamchisi o'chirilgan: products bo'sh massiv bo'lsin, maslahatda narx haqida gapirma.` },
      ...(opts.prices ? [{ type: "text" as const, text: `KATALOG:\n${catalog.map((p) => p.name).join("\n")}`, cache_control: { type: "ephemeral" as const } }] : []),
    ],
    // Majburiy tool_choice yangi modellarda 400 beradi — structured output (JSON sxema); jonli bo'lgani uchun past effort
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA as unknown as Record<string, unknown> } },
    messages: [{
      role: "user",
      content: `${customer ? `Mijoz (CRM): ${customer.name}\n` : ""}SUHBAT:\n${lines.map((l) => `${l.who === "op" ? "OPERATOR" : "MIJOZ"}: ${l.text}`).join("\n")}`,
    }],
  });
  const text = res.stop_reason === "end_turn" ? res.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text : undefined;
  if (!text) throw new Error("AI javob bermadi");
  const ai = JSON.parse(text) as Omit<LiveAnalysis, "rows" | "sum" | "sumNds"> & { products?: { name: string; qty: number | null; unit: string | null }[] };

  // Narx — kod hisoblaydi: katalog bazaviy narxi; perechisleniyeda QQS bilan; mijozning shu mahsulotdagi oxirgi narxi
  const byName = new Map(catalog.map((p) => [norm(p.name), p]));
  const found = (opts.prices ? ai.products ?? [] : []).slice(0, 10).map((x) => ({ x, p: byName.get(norm(x.name)) ?? null }));
  const ids = found.map((f) => f.p?.id).filter((v): v is string => !!v);
  const last = customer && ids.length
    ? await db.orderItem.findMany({
        where: { productId: { in: ids }, order: { customerId: customer.id, status: { not: "CANCELLED" } } },
        orderBy: { order: { createdAt: "desc" } }, take: 30,
        select: { productId: true, price: true, order: { select: { createdAt: true } } },
      })
    : [];
  const lastOf = new Map<string, { price: number; date: Date }>();
  for (const l of last) if (!lastOf.has(l.productId)) lastOf.set(l.productId, { price: Number(l.price), date: l.order.createdAt });

  const rows: LiveQuoteRow[] = found.map(({ x, p }) => {
    const price = p ? Number(p.price) : null;
    const qty = typeof x.qty === "number" && x.qty > 0 ? x.qty : null;
    const total = price != null && qty ? Math.round(price * qty) : null;
    const lp = p ? lastOf.get(p.id) : undefined;
    return {
      name: p?.name ?? x.name, productId: p?.id ?? null, qty, unit: x.unit ?? p?.unit ?? null,
      price, total, totalNds: total != null ? Math.round(withNds(total)) : null,
      lastPrice: lp?.price ?? null, lastDate: lp ? lp.date.toISOString().slice(0, 10) : null,
    };
  });
  const priced = rows.filter((r) => r.total != null);
  const sum = priced.length ? priced.reduce((s, r) => s + r.total!, 0) : null;
  return {
    topic: ai.topic ?? "", clientAsks: ai.clientAsks ?? null,
    suggestion: opts.tips ? ai.suggestion ?? null : null, questions: opts.tips ? (ai.questions ?? []).slice(0, 3) : [],
    priceAsked: !!ai.priceAsked, payment: ai.payment ?? null, delivery: ai.delivery ?? null,
    rows, sum, sumNds: sum != null ? Math.round(withNds(sum)) : null,
  };
}
