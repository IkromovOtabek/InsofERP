// QA (B) — mobil ro'yxat/kartochka: storno qilingan kirim va zames aniq belgilanadi, qoldiq/hisobotga kirmaydi.
// Lib funksiyalari to'g'ridan-to'g'ri chaqiriladi (HTTP emas). Ishga tushirish: DATABASE_URL=... npx tsx scripts/qa/b-mobile.mts
import { check, summary, q, q1 } from "./b-client.mjs";

process.env.DATABASE_URL ??= process.env.QA_DB ?? "postgresql://otabek@localhost:5432/insof_test_b";
const { mobileList } = await import("../../src/lib/mobile/list");
const { mobileDetail } = await import("../../src/lib/mobile/detail");
const { lastInboundMoves } = await import("../../src/lib/stock");

const u = q(`select id, login, "fullName" from "User" where login='test.direktor'`)[0];
const user = { id: u[0], login: u[1], fullName: u[2], role: "DIRECTOR" as const, roleLabel: "Direktor" };

const rec = q1(`select id from "GoodsReceipt" where "cancelledAt" is not null order by "cancelledAt" desc limit 1`);
const bat = q1(`select id from "ProductionBatch" where "cancelledAt" is not null order by "cancelledAt" desc limit 1`);
if (!rec || !bat) { check(false, "storno qilingan kirim va zames kerak — avval b-receipts va b-production ni ishga tushiring"); summary("b-mobile"); process.exit(); }

const rl = await mobileList(user, "receipts");
const rrow = rl.rows.find((x) => x.id === rec);
check(!!rrow && rrow.status === "Bekor qilingan" && rrow.right === "bekor qilingan", "mobil kirimlar ro'yxatida «Bekor qilingan» belgisi", rrow);
const okRow = rl.rows.find((x) => x.id !== rec && !x.status);
check(!okRow || /\d/.test(String(okRow.right)), "oddiy kirim summasi bilan ko'rinadi");
const rd = await mobileDetail(user, "receipts", rec);
check(rd.status === "Bekor qilingan" && rd.fields.some((f) => f.label === "Holat" && /Bekor qilingan/.test(f.value)) && /bekor qilingan/.test(rd.receipt?.headline ?? ""), "mobil kirim kartochkasida «Bekor qilingan» holati", { status: rd.status, headline: rd.receipt?.headline });

const pl = await mobileList(user, "production");
const prow = pl.rows.find((x) => x.id === bat);
check(!!prow && prow.status === "Bekor qilingan", "mobil zameslar ro'yxatida «Bekor qilingan» belgisi", prow);
const pd = await mobileDetail(user, "production", bat);
check(pd.status === "Bekor qilingan" && pd.fields.some((f) => f.label === "Holat" && /Bekor qilingan/.test(f.value)), "mobil zames kartochkasida «Bekor qilingan» holati", pd.fields[0]);

// Xomashyo kartochkasi: storno harakati alohida nomlanadi
const mat = q1(`select "materialId" from "StockMove" where "refId"='${rec}' and qty < 0 limit 1`)!;
const md = await mobileDetail(user, "stock", mat);
const moves = md.sections.find((s) => /harakat/i.test(s.title));
check(!!moves && moves.rows.some((r) => /^Bekor qilish/.test(String(r.title))), "xomashyo harakatlarida «Bekor qilish» nomi", moves?.rows.slice(0, 5).map((r) => r.title));

// "Oxirgi kirim" storno qilingan hujjatdan olinmaydi
const last = await lastInboundMoves();
const stornoMoveIds = new Set(q(`select "materialId" from "StockMove" where "refId"='${rec}' and qty > 0`).map((r) => r[0]));
const lastRec = q(`select s."materialId", s.date from "StockMove" s where s."refId"='${rec}' and s.qty > 0`);
const leaked = lastRec.filter(([m, d]) => last.materials.get(m)?.date.getTime() === new Date(d).getTime() && stornoMoveIds.has(m));
check(leaked.length === 0, "storno qilingan kirim 'oxirgi kirim' bo'lib ko'rinmaydi", leaked);

// Logistika ro'yxatlari va kartochkalarida tizim raqami (QY-, LM-, N-, MX-, Z-…) yo'q — o'rnida sana va vaqt. `ref` — GPS kaliti, ekranga chiqmaydi
const SERIAL = /\b(?:QY|LM|N|MX|Z)-\d{4}-\d{5,}\b/;
const shown = (x: unknown) => JSON.stringify(x, (k, v) => (k === "ref" || k === "id" ? undefined : v)).match(SERIAL)?.[0];
const found: string[] = [];
let cards = 0;
for (const key of ["trips", "logi-orders", "logi-day", "vehicles", "fuel", "expenses", "waybills", "deliveries", "logi-report", "sites", "trip-pay", "ledger", "logi-moliya", "kirim", "drivers"]) {
  const l = await mobileList(user, key);
  const s = shown(l);
  if (s) found.push(`${key}: ${s}`);
  for (const r of l.rows.slice(0, 3)) {
    const c = await mobileDetail(user, key, r.id);
    cards++;
    const n = shown(c);
    if (n) found.push(`${key}/${r.id}: ${n}`);
  }
}
check(found.length === 0 && cards > 10, `mobil logistika: ${cards} ta kartochkada tizim raqami ko'rinmaydi`, found);

summary("b-mobile");
process.exit();
