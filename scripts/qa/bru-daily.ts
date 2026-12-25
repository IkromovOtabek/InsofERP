// node --require tsx/cjs scripts/qa/bru-daily.ts
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { BruSalesSummary } from "@/components/bru-sales-summary";
import type { BruSalesReport } from "@/lib/bru-sales";
import { BruSelect } from "@/app/(app)/orders/bru-select";
import { TtnForm, type TtnOptions, type TtnValues } from "@/app/(app)/logistika/ttn/ttn-form";

Object.assign(globalThis, { React });
const brus = ["BRU-1 X", "BRU-2 T", "BRU-3 B"].map((name, id) => ({ id: String(id), name }));
const report: BruSalesReport = {
  summary: null,
  detail: brus.map((b) => ({ ...b, isActive: true, rows: [{ productId: "a", name: "B250", byDay: new Map() }] })),
};
const table = (withProducts = true) => render(createElement(BruSalesSummary, { report, month: "2026-12", withProducts }));
assert.match(table(), /Bu oyda beton sotilmagan/);
const dates = (html: string) => [...html.matchAll(/<th [^>]*>(\d\d\.\d\d)<\/th>/g)].map((m) => m[1]);
const a = report.detail[0].rows[0].byDay;
a.set(17, 10);
a.set(5, 0);
report.detail[1].rows[0].byDay.set(2, 9);
report.detail[2].rows[0].byDay.set(17, 1);
assert.deepEqual(dates(table()), ["02.12", "17.12"]);
a.set(18, 4.5);
for (const withProducts of [true, false]) {
  const html = table(withProducts);
  assert.equal(html.match(/<table /g)?.length, 1);
  assert.deepEqual(dates(html), ["02.12", "17.12", "18.12"]);
  assert.equal(html.includes("B250"), withProducts);
  const last = html.slice(html.lastIndexOf("<tr "));
  assert.deepEqual([...last.matchAll(/<td [^>]*>([^<]*)<\/td>/g)].map((m) => m[1]), ["Jami, m³", "9", "11", "4,5", "24,5"]);
}

const options: TtnOptions = {
  customers: [], products: [{ name: "Maxsus qorishma", group: "Beton", price: 0, unit: "m3" }],
  sellers: [], vehicles: [], loadPlaces: ["Asosiy sklad", "INSOF", "Paxta"], bruNames: brus.map((b) => b.name),
  destinations: [], drivers: [], pays: [], orders: [], warehouses: [],
};
const choices = (html: string) => [...html.matchAll(/<option (?![^>]*disabled)[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
for (const value of ["", "old", "1"]) {
  const select = render(createElement(BruSelect, { brus, value, onChange: () => {} }));
  assert.deepEqual(choices(select), options.bruNames);
}
function ttn(names: string[], loadPlace = "INSOF", readOnly = false) {
  const initial: TtnValues = {
    no: "1", date: "2026-12-01", orderId: "test", customerName: "", refName: "", loadPlace, fromWarehouseId: "", toWarehouseId: "", destination: "",
    vehicle: "", driverId: "", driverName: "", payGroup: "BANK", seller: "", delivery: "", note: "",
    lines: names.map((productName) => ({ productName, unit: "m3", qty: "10", price: "0", note: "" })),
  };
  return render(createElement(TtnForm, { id: "test", options, initial, readOnly }));
}
for (const name of ["B250", "Beton m 300", "Бетон м 350", "Maxsus qorishma"]) {
  const html = ttn(["Sheben", name]);
  const field = html.match(/Ortish joyi:[\s\S]*?<\/label>/)?.[0] ?? "";
  assert.deepEqual(choices(field), options.bruNames);
  assert.doesNotMatch(html, /ttn-load|INSOF|Asosiy sklad|Paxta/);
}
assert.match(ttn(["B250"], "BRU-2 T"), /value="BRU-2 T" selected/);
assert.match(ttn(["Sheben"]), /list="ttn-load"/);
assert.match(ttn(["B250"], "INSOF", true), /value="INSOF"/);
console.log("OK — bitta jadval, sotuv kunlari, jami, zayavka va TTN ortish joylari");
