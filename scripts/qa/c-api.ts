/**
 * QA (C) — tashqi API (`lib/api`): kalit, holat, IP, tezlik, bo'lim va maydon ruxsatlari, sahifalash, jurnal. Server kerak emas.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_api npx tsx scripts/qa/c-api.ts
 */
import { check, section, done, freshIp } from "./c-lib";
import { db } from "@/lib/db";
import { handleApi, pruneApiLogs } from "@/lib/api/gate";
import { hashApiKey, ipAllowed, newApiKey, validIpRule } from "@/lib/api/keys";
import { hidePhones } from "@/lib/api/resources";
import { RESOURCES, SCOPE_KEYS, SCOPES } from "@/lib/api/scopes";

const IP = freshIp();
async function call(key: string | null, url: string, opts: { ip?: string; origin?: string } = {}) {
  const u = new URL(`http://erp.test/api/v1${url}`);
  const res = await handleApi(new Request(u, { headers: { "x-forwarded-for": opts.ip ?? IP, ...(key ? { authorization: `Bearer ${key}` } : {}), ...(opts.origin ? { origin: opts.origin } : {}) } }), u.pathname.replace("/api/v1", "").split("/").filter(Boolean));
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}
async function client(scopes: string[], more: object = {}) {
  const key = newApiKey();
  const c = await db.apiClient.create({ data: { name: "QA API", keyHash: hashApiKey(key), keyHint: key.slice(-4), scopes, ratePerMin: 500, ...more } });
  return { key, id: c.id };
}

async function main() {
  await db.apiClient.deleteMany({ where: { name: "QA API" } });
  const tag = Date.now().toString(36);
  const user = await db.user.findFirstOrThrow({ where: { isActive: true } });
  const PHONE = "+998901234567";
  const cust = await db.customer.create({ data: { name: `QA API ${tag} 90 123 45 67`, phone: PHONE, inn: `9${Date.now() % 100_000_000}`, address: "Maxfiy ko'cha" } });
  const product = await db.product.findFirstOrThrow();
  const calls = await Promise.all([1, 2, 3].map((i) => db.crmCall.create({ data: {
    uuid: `qa-api-${tag}-${i}`, direction: "OUT", phone: PHONE, userId: user.id, customerId: cust.id, startedAt: new Date(Date.now() - i * 60_000), talkSec: 30,
    transcript: "Raqamim 90 123 45 67 yozing", aiResult: { summary: "Raqam 901234567", products: [{ total: 1500000000 }] } } })));
  const order = await db.order.create({ data: { orderNo: `QA-API-${tag}`, customerId: cust.id, status: "CONFIRMED", deliveryDate: new Date(), deliveryAddress: "x", createdById: user.id, items: { create: { productId: product.id, qtyM3: "2.5", price: "1000.10" } } } });

  section("Katalog");
  check("har bo'lim ruxsati katalogda bor", RESOURCES.every((r) => SCOPE_KEYS.has(r.scope)));
  check("har ruxsat yo bo'lim ochadi, yo maydon qo'shadi", SCOPES.every((s) => s.field || RESOURCES.some((r) => r.scope === s.key)));

  section("IP qoidalari");
  check("bo'sh ro'yxat — hammasi", ipAllowed("1.2.3.4", []));
  check("aniq IP va mapped IPv6", ipAllowed("::ffff:1.2.3.4", ["1.2.3.4"]) && !ipAllowed("1.2.3.5", ["1.2.3.4"]));
  check("tarmoq", ipAllowed("10.1.2.99", ["10.1.2.0/24"]) && !ipAllowed("10.1.3.1", ["10.1.2.0/24"]));
  check("noma'lum IP rad", !ipAllowed("unknown", ["1.2.3.4"]));
  check("yaroqsiz qoida", !validIpRule("0.0.0.0/0") && !validIpRule("abc") && !validIpRule("1.2.3.4/33") && validIpRule("2001:db8::/48"));

  section("Kalit va holat");
  check("kalitsiz 401", (await call(null, "/deals")).status === 401);
  check("noto'g'ri kalit 401", (await call(newApiKey(), "/deals")).status === 401);
  const flood = freshIp(); let last = 0;
  for (let i = 0; i < 32; i++) last = (await call(null, "/deals", { ip: flood })).status;
  check("kalit taxmini 30 tadan keyin 429", last === 429, last);
  for (const [n, data, st, code] of [["uzilgan", { revokedAt: new Date() }, 401, "REVOKED"], ["to'xtatilgan", { active: false }, 403, "PAUSED"], ["muddati o'tgan", { expiresAt: new Date(Date.now() - 1000) }, 401, "EXPIRED"], ["begona IP", { allowedIps: ["1.1.1.1"] }, 403, "BAD_IP"]] as const) {
    const c = await client(["customers"], data), r = await call(c.key, "/customers");
    check(`${n}: ${st} ${code}`, r.status === st && r.json.error.code === code && !r.json.data, r.text);
  }
  const slow = await client(["products"], { ratePerMin: 2 });
  await call(slow.key, "/products"); await call(slow.key, "/products");
  check("tezlik chegarasi 429", (await call(slow.key, "/products")).status === 429);

  section("Ruxsatlar");
  const none = await client([]);
  for (const r of RESOURCES) { const x = await call(none.key, `/${r.key}`); check(`${r.key}: ruxsatsiz 403`, x.status === 403 && x.json.error.scope === r.scope && !x.json.data, x.text); }
  check("yo'q manzil 404", (await call(none.key, "/users")).status === 404);
  const min = await client(["crm.calls", "customers", "orders"]);
  const all = await client([...SCOPE_KEYS]);
  for (const r of RESOURCES) { const x = await call(all.key, `/${r.key}`); check(`${r.key}: ochiq 200`, x.status === 200 && Array.isArray(x.json.data), x.text); }

  type Row = Record<string, unknown> & { id: string };
  const mine = (j: { data: Row[] }, id: string) => j.data.find((x) => x.id === id)!;
  const c1 = await call(min.key, "/customers"), c2 = await call(all.key, "/customers");
  check("telefon yopiq: javobda raqam, STIR, manzil yo'q", !/1234567|123 45 67|Maxfiy/.test(c1.text) && !("phone" in mine(c1.json, cust.id)) && !c1.text.includes(cust.inn!));
  check("telefon ochiq: beriladi", mine(c2.json, cust.id).phone === PHONE && mine(c2.json, cust.id).inn === cust.inn);
  const k1 = await call(min.key, "/calls"), k2 = await call(all.key, "/calls");
  const noPhone = await client(["crm.calls", "crm.call_text"]), k3 = await call(noPhone.key, "/calls");
  check("qo'ng'iroq: matn va telefon yopiq", !("transcript" in mine(k1.json, calls[0].id)) && !("phone" in mine(k1.json, calls[0].id)) && !/1234567|123 45 67/.test(k1.text));
  check("qo'ng'iroq: matn ochiq, telefon yopiq — matndagi raqam yashirin, son buzilmagan", !/1234567|123 45 67/.test(k3.text) && k3.text.includes("Raqamim ***") && k3.text.includes("1500000000"), JSON.stringify(mine(k3.json, calls[0].id)));
  check("qo'ng'iroq: hammasi ochiq", String(mine(k2.json, calls[0].id).transcript).includes("90 123 45 67"));
  const o1 = await call(min.key, "/orders"), o2 = await call(all.key, "/orders");
  check("zayavka: narx yopiq", !/"(price|total|amount|deliveryFee)"/.test(o1.text) && !!mine(o1.json, order.id));
  check("zayavka: narx ochiq, summa to'g'ri", mine(o2.json, order.id).total === 2500.25, mine(o2.json, order.id));
  const s2 = await call(all.key, "/sales?limit=1");
  check("tannarx, foyda va ish haqi hech qayerda yo'q", !/cost|"net"|salary|passwordHash/i.test([c2, k2, o2, s2].map((x) => x.text).join()));
  check("raqam yashirish", hidePhones("tel +998 (90) 123-45-67, 25 dona 1500 so'm") === "tel ***, 25 dona 1500 so'm", hidePhones("tel +998 (90) 123-45-67, 25 dona 1500 so'm"));

  section("Filtr va sahifalash");
  const ids: string[] = []; let cur: string | null = null, guard = 0;
  do { const p: { json: { data: Row[]; next: string | null } } = await call(all.key, `/calls?limit=2${cur ? `&cursor=${cur}` : ""}`); ids.push(...p.json.data.map((x) => x.id)); cur = p.json.next; } while (cur && ++guard < 100);
  check("sahifalar takrorsiz va to'liq", new Set(ids).size === ids.length && calls.every((c) => ids.includes(c.id)), ids.length);
  for (const q of ["from=2026-13-01", "from=2026-02-30", "limit=0", "limit=201", "limit=abc", "from=2020-01-01", "from=2099-01-01", "cursor=a'b", "updated_since=xx"]) check(`noto'g'ri filtr 400: ${q}`, (await call(all.key, `/orders?${q}`)).status === 400);
  check("updated_since: kelajak — bo'sh", (await call(all.key, "/orders?updated_since=2099-01-01T00:00:00Z")).json.data.length === 0);
  const heavy = await client(["stock"]); let h = 0;
  for (let i = 0; i < 7; i++) h = (await call(heavy.key, "/stock")).status;
  check("og'ir bo'lim 6 tadan keyin 429", h === 429, h);

  section("Jurnal");
  const j = await client(["products"]);
  await call(j.key, "/products?limit=1&token=maxfiy", { origin: "https://rop.example.uz" }); await call(j.key, "/debts");
  const logs = await db.apiRequestLog.findMany({ where: { clientId: j.id }, orderBy: { createdAt: "asc" } });
  check("berilgan so'rov: bo'lim, yozuv soni, IP, domen", logs[0]?.resource === "products" && logs[0].rows === 1 && logs[0].ip === IP && logs[0].origin === "rop.example.uz" && logs[0].status === 200, logs[0]);
  check("noma'lum parametr jurnalga tushmaydi", logs[0]?.query === "limit=1");
  check("rad etilgan so'rov sababi bilan", logs[1]?.error === "NO_SCOPE" && logs[1].resource === "debts");
  check("oxirgi murojaat belgilandi", !!(await db.apiClient.findUnique({ where: { id: j.id } }))?.lastUsedAt);
  for (let i = 0; i < 12; i++) await call(j.key, "/sales");
  check("bir xil xato jurnalni to'ldirmaydi", (await db.apiRequestLog.count({ where: { clientId: j.id, resource: "sales" } })) === 5);
  await db.apiRequestLog.updateMany({ where: { clientId: j.id, resource: "sales" }, data: { createdAt: new Date(Date.now() - 100 * 86_400_000) } });
  await pruneApiLogs();
  check("90 kundan eski jurnal tozalanadi", (await db.apiRequestLog.count({ where: { clientId: j.id } })) === 2);

  await db.apiClient.deleteMany({ where: { name: "QA API" } });
  await db.order.delete({ where: { id: order.id } });
  await db.crmCall.deleteMany({ where: { customerId: cust.id } });
  await db.customer.delete({ where: { id: cust.id } });
  done();
}
main().catch((e) => { console.error(e); process.exit(1); });
