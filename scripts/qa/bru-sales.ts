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
  assert.deepEqual(detail.map((b) => b.id), ["a", "b"]);
  assert.equal(detail[0].rows[0].byDay.get(2), 2.1);
  assert.equal(detail[1].rows[0].byDay.get(2), 6.4);
  entries.push(entry(3, place, 2, "107"));
  const { summary: after, detail: later } = await run();
  assert.ok(after?.valid);
  assert.equal(after.rows[2].next, 2);
  assert.equal(after.rows[2].period, 0);
  assert.deepEqual([...later[2].rows[0].byDay], [[3, 2]]);
  entries.push(entry(2, place, 1, "108"));
  const { summary: changed, detail: unchanged } = await run();
  assert.ok(changed && !changed.valid);
  assert.deepEqual(changed.rows.map((r) => r.period), [10, 5, 4.5]);
  assert.equal(changed.total.period, 19.5);
  assert.equal(unchanged[2].rows[0].byDay.get(2), 4.5);
  shares.length = 0;
  const normal = await run();
  assert.equal(normal.summary, null);
  assert.equal(normal.detail.length, 2);
  await testDailyDistribution();
  console.log("OK — BRU, TTN, reys, davr taqsimoti va miqdor nazorati");
}

async function testDailyDistribution() {
  const amounts = [634.5, 33, 144];
  const input = [
    entry(1, "X", 1810.5, "201"), entry(2, "T", 77, "202"), entry(17, "B", 48, "203"),
    entry(1, place, 30, "204"), entry(1, place, 134, "205", "B300"),
    entry(2, place, 351.5, "206"), entry(17, place, 296, "207", "B350"),
    entry(18, "X", 40, "208"),
  ];
  const ids = ["X", "T", "B"];
  const fixture = {
    brigade: { findMany: async () => ids.map((id) => ({ id, name: id, isActive: true, aliases: [] })) },
    bruSalesShare: { findMany: async () => amounts.map((qty, i) => ({ brigadeId: ids[i], throughDay: 17, loadPlace: place, qty })) },
    realizationEntry: { findMany: async () => input },
    product: client.product, trip: { findMany: async () => [] },
  } as unknown as Prisma.TransactionClient;
  const report = () => bruSalesMonth("2025-02", fixture);
  const check = async () => {
    const { detail, summary } = await report();
    assert.ok(summary?.valid);
    assert.deepEqual(detail.map((b) => b.id), ids);
    assert.deepEqual(summary.rows.map((r) => [r.period, r.next]), [[2445, 40], [110, 0], [192, 0]]);
    assert.deepEqual(summary.total, { period: 2747, next: 40, later: 0 });
    const actual = new Map<string, number>(), expected = new Map<string, number>();
    for (const e of input) {
      const key = e.date.getDate() + "/" + e.productName;
      expected.set(key, (expected.get(key) ?? 0) + Math.round(e.qty * 1000));
    }
    for (const b of detail) for (const row of b.rows) for (const [day, qty] of row.byDay) {
      assert.ok(qty > 0);
      const key = day + "/" + row.name;
      actual.set(key, (actual.get(key) ?? 0) + Math.round(qty * 1000));
    }
    assert.deepEqual(actual, expected);
    return detail;
  };
  const first = await check();
  input.reverse();
  assert.deepEqual(await check(), first);
  input.push(entry(3, place, 0.001, "209", "B400"));
  input.find((r) => r.ttn === "207")!.qty -= 0.001;
  await check();
}

test().catch((e) => { console.error(e); process.exitCode = 1; });
