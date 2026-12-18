// npx tsx scripts/qa/bru-sales.ts — test ma'lumotlari, bazaga ulanmaydi.
import assert from "node:assert/strict";
import type { Prisma } from "@/generated/prisma";
import { bruSalesMonth } from "@/lib/bru-sales";

const date = (day: number) => new Date(2025, 1, day, 12);
const product = { id: "b", name: "B250", unit: "m3" };
const place = "Umumiy";
const entry = (day: number, loadPlace: string, qty: number, ttn: string, productName = product.name) =>
  ({ date: date(day), loadPlace, qty, ttn, productName });
const entries = [
  entry(1, "Eski", 10, "101"), entry(2, place, 3.5, "102"), entry(2, place, 20, "103", "Sheben"),
  entry(3, "BRU A", 5, "104"), entry(4, "BRU B", 4, "105"),
];
const shares = [
  { brigadeId: "a", qty: 2.1, throughDay: 2, loadPlace: place },
  { brigadeId: "b", qty: 1.4, throughDay: 2, loadPlace: place },
];
const client = {
  brigade: { findMany: async () => [
    { id: "a", name: "BRU A", isActive: true, aliases: ["eski"] },
    { id: "b", name: "BRU B", isActive: true, aliases: [] },
    { id: "old", name: "Eski", isActive: false, aliases: [] },
  ] },
  bruSalesShare: { findMany: async () => shares },
  realizationEntry: { findMany: async () => entries },
  product: { findMany: async () => [product] },
  trip: { findMany: async () => [
    { bruId: "a", product, status: "DELIVERED", deliveredAt: date(1), qtyM3: 10, ttn: "101" },
    { bruId: "a", product, status: "DELIVERED", deliveredAt: date(2), qtyM3: 3.5, ttn: "102" },
    { bruId: "b", product, status: "DELIVERED", deliveredAt: date(2), qtyM3: 6, acceptedQty: 5, ttn: "106" },
  ] },
} as unknown as Prisma.TransactionClient;

async function test() {
  const run = () => bruSalesMonth("2025-02", client);
  const { summary, detail } = await run();
  assert.ok(summary?.valid);
  assert.deepEqual(summary.rows.map((r) => [r.id, r.period, r.next, r.later]), [["a", 12.1, 5, 0], ["b", 6.4, 0, 4]]);
  assert.deepEqual(summary.total, { period: 18.5, next: 5, later: 4 });
  assert.equal(detail.length, 3);
  assert.equal(detail[0].rows[0].byDay.has(2), false);
  assert.equal(detail[2].rows[0].byDay.get(2), 3.5);
  entries.push(entry(3, place, 2, "107"));
  const after = (await run()).summary!;
  assert.ok(after.valid);
  assert.equal(after.rows[2].next, 2);
  assert.equal(after.rows[2].period, 0);
  entries.push(entry(2, place, 1, "108"));
  const changed = (await run()).summary!;
  assert.equal(changed.valid, false);
  assert.deepEqual(changed.rows.map((r) => r.period), [10, 5, 4.5]);
  assert.equal(changed.total.period, 19.5);
  shares.length = 0;
  const normal = await run();
  assert.equal(normal.summary, null);
  assert.equal(normal.detail.length, 2);
  console.log("OK — BRU, TTN, reys, davr taqsimoti va miqdor nazorati");
}

test().catch((e) => { console.error(e); process.exitCode = 1; });
