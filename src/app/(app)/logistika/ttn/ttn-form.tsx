"use client";

import { startTransition, useActionState, useEffect, useMemo, useState } from "react";
import { Plus, Send, Trash2 } from "lucide-react";
import { saveWaybillAction, ttnLastPricesAction } from "./actions";
import { isConcreteLoad, productNameKey } from "@/lib/product-name";
import { Button, FormError, FormSuccess, Input, Select } from "@/components/ui";
import { dateRu, fmtNum, fmtTiyin, isoDate } from "@/lib/format";
import { NDS_RATE } from "@/lib/nds";
import { PRODUCT_UNITS } from "@/lib/unit";
import { cn } from "@/lib/utils";
import { bareWaybillNo, waybillPrefix } from "@/lib/waybill-no";

export type TtnLine = { productName: string; unit: string; qty: string; price: string; note: string };
export type TtnValues = {
  no: string; date: string; orderId: string; customerName: string; refName: string; loadPlace: string; fromWarehouseId: string; toWarehouseId: string; destination: string;
  vehicle: string; driverId: string; driverName: string; payGroup: string; seller: string; delivery: string; note: string; lines: TtnLine[];
};
export type TtnOrder = { id: string; customerName: string; /** Faqat qidiruv va tartib uchun — ekranda sana va vaqt turadi */ orderNo: string; date: string; time: string; /** Xuddi shunday ikkinchi zayavka bo'lsa — ochilgan vaqti */ opened?: string; restText: string; /** Faqat qoldiq: «10 m³ · 4 dona» */ restShort: string; destination: string; payGroup: string; /** Zayavkadagi ortish joyi: BRU yoki brigada nomi */ loadPlace: string; lines: TtnLine[] };
export type TtnOptions = {
  customers: string[]; products: { name: string; unit: string; price: number; group: string }[]; sellers: string[]; vehicles: string[]; loadPlaces: string[]; bruNames: string[]; destinations: string[];
  drivers: { id: string; name: string; plate: string | null }[]; pays: { key: string; label: string }[]; orders: TtnOrder[];
  /** Faol skladlar, asosiysi birinchi */
  warehouses: { id: string; name: string }[];
};

const EMPTY_LINE: TtnLine = { productName: "", unit: "dona", qty: "", price: "", note: "" };
const MIN_ROWS = 9;
const toNum = (v: string) => { const n = Number(v.replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);

/** Sariq katak — jadvaldagi to'ldiriladigan joy. */
const cell = "h-9 w-full rounded-md border border-amber-200 bg-amber-50 px-2 text-sm font-semibold text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25 disabled:bg-slate-50 disabled:font-normal";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid grid-cols-[7rem_1fr] items-center gap-2 sm:grid-cols-[8.5rem_1fr]">
      <span className="text-sm font-semibold text-slate-800">{label}</span>
      {children}
    </label>
  );
}

/**
 * TTN blankasi — «Insof — Sotuv» jadvalidagi «Yuk xati» ko'rinishi: chapda chop etiladigan yuk xati (sariq kataklar),
 * o'ngda chop etilmaydigan narxlar paneli. «Realizatsiyaga yozish» — saqlaydi va darhol realizatsiyaga o'tkazadi.
 */
export function TtnForm({ id, initial, options, readOnly }: { id: string | null; initial: TtnValues; options: TtnOptions; readOnly?: boolean }) {
  const [v, setV] = useState<TtnValues>(() => ({ ...initial, lines: pad(initial.lines) }));
  const [token] = useState(() => (id ? "" : crypto.randomUUID()));
  const [state, run, pending] = useActionState(saveWaybillAction.bind(null, id), undefined);
  const set = <K extends keyof TtnValues>(k: K, val: TtnValues[K]) => setV((p) => ({ ...p, [k]: val }));
  const setLine = (i: number, patch: Partial<TtnLine>) => setV((p) => ({ ...p, lines: p.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));

  // «Skladga» — yuk o'z skladimizga: zayavka va narx yo'q, sotuv yozilmaydi
  const toSklad = !!v.toWarehouseId;
  const mainWh = options.warehouses[0]?.id ?? "";
  const whName = (id: string) => options.warehouses.find((w) => w.id === id)?.name ?? "";
  const fromWh = v.fromWarehouseId || mainWh;
  const setKind = (sklad: boolean) => setV((p) => {
    if (sklad === !!p.toWarehouseId) return p;
    if (!sklad) return { ...p, toWarehouseId: "", customerName: "", destination: "" };
    const to = options.warehouses.find((w) => w.id !== (p.fromWarehouseId || mainWh))!;
    // Zayavkadan tushgan qatorlar sotuvniki — skladga yozishda bo'sh blankadan boshlanadi
    return { ...p, toWarehouseId: to.id, orderId: "", customerName: to.name, refName: "", destination: to.name, loadPlace: "", delivery: "", ...(p.orderId ? { lines: pad([]) } : {}) };
  });
  const pickTo = (id: string) => setV((p) => ({
    ...p, toWarehouseId: id, customerName: whName(id), destination: !p.destination.trim() || p.destination === whName(p.toWarehouseId) ? whName(id) : p.destination,
    ...((p.fromWarehouseId || mainWh) === id ? { fromWarehouseId: options.warehouses.find((w) => w.id !== id)!.id } : {}),
  }));

  const productOf = useMemo(() => new Map(options.products.map((p) => [p.name.toLowerCase(), p])), [options.products]);
  // «Kimga» bo'yicha — shu xaridorning har mahsulotga oxirgi narxi (realizatsiya va zayavkalardan, QQS'siz)
  const [last, setLast] = useState<{ name: string; prices: Record<string, { price: number; date: string }> } | null>(null);
  const custName = v.customerName.trim();
  useEffect(() => {
    if (readOnly || toSklad || custName.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      void ttnLastPricesAction(custName).then((prices) => {
        if (!live) return;
        setLast({ name: custName, prices });
        // Narxi bo'sh qatorlar — mijozning oxirgi narxi bilan
        setV((p) => ({ ...p, lines: p.lines.map((l) => {
          const lp = prices[productNameKey(l.productName)];
          return l.productName.trim() && !l.price.trim() && lp ? { ...l, price: String(lp.price) } : l;
        }) }));
      }).catch(() => {});
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [custName, readOnly, toSklad]);
  const lastOf = (name: string) => (last && last.name === custName ? last.prices[productNameKey(name)] : undefined);
  /** Mahsulot tanlanganda narx: mijozning oxirgi narxi, bo'lmasa katalog narxi */
  const priceFor = (name: string) => { const lp = lastOf(name); const cat = productOf.get(name.trim().toLowerCase())?.price ?? 0; return lp ? lp.price : cat; };
  const vat = v.payGroup === "BANK" ? NDS_RATE : 0;
  const calc = v.lines.map((l) => { const sum = r3(toNum(l.qty) * toNum(l.price)); const t = r3(sum * vat); return { sum, vat: t, total: r3(sum + t) }; });
  const filled = v.lines.filter((l) => l.productName.trim() || toNum(l.qty) > 0);
  const concrete = !readOnly && !toSklad && filled.some((l) => isConcreteLoad(l.productName, productOf.get(l.productName.trim().toLowerCase())?.group));
  const loadPlace = concrete && !options.bruNames.includes(v.loadPlace) ? "" : v.loadPlace;
  const units = [...new Set(filled.map((l) => l.unit))];
  /** Jami har birlik bo'yicha: «12 m³ · 30 dona» */
  const qtyBy = units.map((u) => `${fmtNum(r3(filled.filter((l) => l.unit === u).reduce((s, l) => s + toNum(l.qty), 0)), 3)} ${unitShort(u)}`);
  const dlv = toNum(v.delivery), dlvVat = r3(dlv * vat);
  const tot = calc.reduce((a, c) => ({ sum: a.sum + c.sum, vat: a.vat + c.vat, total: a.total + c.total }), { sum: dlv, vat: dlvVat, total: r3(dlv + dlvVat) });

  const pickOrder = (orderId: string) => {
    const o = options.orders.find((x) => x.id === orderId);
    if (!o) { set("orderId", ""); return; }
    setV((p) => ({
      ...p, orderId, customerName: o.customerName, // Spravka nomi mijozga ergashadi; faqat qo'lda boshqa nom yozilgan bo'lsa saqlanadi
      refName: !p.refName.trim() || p.refName.trim() === p.customerName.trim() ? o.customerName : p.refName, destination: o.destination || p.destination,
      loadPlace: o.loadPlace, payGroup: o.payGroup, lines: pad(o.lines),
    }));
  };
  const pickVehicle = (plate: string) => {
    const d = options.drivers.find((x) => x.plate && x.plate.replace(/\s/g, "").toLowerCase() === plate.replace(/\s/g, "").toLowerCase());
    setV((p) => ({ ...p, vehicle: plate, ...(d && !p.driverId ? { driverId: d.id, driverName: d.name } : {}) }));
  };
  const pickDriver = (name: string) => {
    const d = options.drivers.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    setV((p) => ({ ...p, driverName: name, driverId: d?.id ?? "", ...(d?.plate && !p.vehicle ? { vehicle: d.plate } : {}) }));
  };

  const submit = (intent: "save" | "post") => (e: React.MouseEvent) => {
    e.preventDefault();
    if (concrete && !loadPlace) {
      e.currentTarget.closest("form")?.reportValidity();
      return;
    }
    const fd = new FormData();
    const { lines, ...head } = v;
    for (const [k, val] of Object.entries(head)) fd.set(k, val);
    fd.set("loadPlace", loadPlace);
    if (options.warehouses.length > 1) fd.set("fromWarehouseId", fromWh);
    fd.set("lines", JSON.stringify(lines.filter((l) => l.productName.trim() || toNum(l.qty) > 0).map((l) => ({ ...l, qty: l.qty || "0", price: l.price || "0" }))));
    fd.set("intent", intent);
    if (token) fd.set("clientToken", token);
    startTransition(() => run(fd));
  };

  const dis = readOnly || pending;
  const noPrefix = /^\d/.test(bareWaybillNo(v.no)) || !v.no ? waybillPrefix(v.payGroup, v.toWarehouseId) : "";
  return (
    <form className="space-y-4">
      <datalist id="ttn-customers">{options.customers.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="ttn-products">{options.products.map((x) => <option key={x.name} value={x.name} />)}</datalist>
      <datalist id="ttn-vehicles">{options.vehicles.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="ttn-drivers">{options.drivers.map((x) => <option key={x.id} value={x.name} />)}</datalist>
      {!concrete && <datalist id="ttn-load">{options.loadPlaces.map((x) => <option key={x} value={x} />)}</datalist>}
      <datalist id="ttn-dest">{options.destinations.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="ttn-sellers">{options.sellers.map((x) => <option key={x} value={x} />)}</datalist>

      {/* Zayavka — majburiy (yangi TTN). Uzun ochiladigan ro'yxat o'rniga qidiruvli tanlagich: muddati o'tganlar yig'ilgan */}
      {options.warehouses.length > 1 && (
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1" role="group" aria-label="Yuk kimga">
          {[[false, "Mijozga"], [true, "Skladga"]].map(([k, label]) => (
            <button key={String(k)} type="button" disabled={dis} aria-pressed={toSklad === k} onClick={() => setKind(k as boolean)}
              className={cn("h-9 rounded-md px-4 text-sm font-semibold transition pointer-coarse:h-11", toSklad === k ? "bg-white text-slate-900 shadow-xs" : "text-slate-500 hover:text-slate-900")}>{label}</button>
          ))}
        </div>
      )}
      {!toSklad && <OrderPicker orders={options.orders} value={v.orderId} onPick={pickOrder} disabled={dis} required={!id} />}

      <div className={cn("grid gap-4", !toSklad && "xl:grid-cols-[minmax(0,1fr)_25rem]")}>
        {/* ── Chop etiladigan yuk xati ── */}
        <div className="space-y-4 rounded-(--radius-card) border border-slate-300 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-end gap-3 border-b border-slate-200 pb-3">
            <span className="text-xl font-bold tracking-tight">Transport yuk xati №</span>
            <div className="flex items-center gap-1.5">
              {/* N — naqd, P — perechisleniye: to'lov turiga qarab o'zi almashadi */}
              {noPrefix && <span className="text-xl font-bold tracking-tight">{noPrefix}</span>}
              <input value={bareWaybillNo(v.no)} onChange={(e) => set("no", e.target.value)} disabled={dis} aria-label="TTN raqami" className={cn(cell, "w-24 text-center text-lg")} />
            </div>
          </div>
          <div className="space-y-2">
            <Row label="Sana:"><input type="date" value={v.date} onChange={(e) => set("date", e.target.value)} disabled={dis} className={cn(cell, "w-44")} /></Row>
            <Row label="Kimga:">
              {toSklad ? (
                <Select value={v.toWarehouseId} onChange={(e) => pickTo(e.target.value)} disabled={dis} className={cell}>
                  {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} (sklad)</option>)}
                </Select>
              ) : <input list="ttn-customers" value={v.customerName} onChange={(e) => set("customerName", e.target.value)} disabled={dis} className={cell} />}
            </Row>
            {/* Beton skladdan chiqmaydi (BRU) — tanlov faqat dona yuk bo'lsa */}
            {options.warehouses.length > 1 && !concrete && (
              <Row label="Qaysi skladdan:">
                <Select value={fromWh} onChange={(e) => set("fromWarehouseId", e.target.value)} disabled={dis} className={cell}>
                  {options.warehouses.filter((w) => !toSklad || w.id !== v.toWarehouseId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </Select>
              </Row>
            )}
            <Row label="Ortish joyi:">
              {concrete ? (
                <Select required value={loadPlace} onChange={(e) => set("loadPlace", e.target.value)} disabled={dis} className={cell}>
                  <option value="" disabled>{options.bruNames.length ? "BRU tanlang" : "Faol BRU yo‘q"}</option>
                  {options.bruNames.map((name) => <option key={name} value={name}>{name}</option>)}
                </Select>
              ) : <input list="ttn-load" value={v.loadPlace} onChange={(e) => set("loadPlace", e.target.value)} disabled={dis} className={cell} />}
            </Row>
            <Row label="Tushirish joyi:"><input list="ttn-dest" value={v.destination} onChange={(e) => set("destination", e.target.value)} disabled={dis} className={cell} /></Row>
            <Row label="Avtomashina:"><input list="ttn-vehicles" value={v.vehicle} onChange={(e) => pickVehicle(e.target.value)} disabled={dis} className={cell} /></Row>
            <Row label="Haydovchi:"><input list="ttn-drivers" value={v.driverName} onChange={(e) => pickDriver(e.target.value)} disabled={dis} className={cell} /></Row>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-sm">
              <thead>
                <tr className="bg-slate-100 text-xs font-semibold text-slate-700">
                  <th className="w-10 border border-slate-300 px-2 py-2">№</th>
                  <th className="border border-slate-300 px-2 py-2">Yuk nomi</th>
                  <th className="w-24 border border-slate-300 px-2 py-2">O&apos;lchov</th>
                  <th className="w-28 border border-slate-300 px-2 py-2">Miqdori</th>
                  <th className="border border-slate-300 px-2 py-2">Izoh</th>
                  {!dis && <th className="w-9 border border-slate-300" />}
                </tr>
              </thead>
              <tbody>
                {v.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="border border-slate-300 px-2 text-center font-semibold">{i + 1}</td>
                    <td className="border border-slate-300 p-1">
                      <input list="ttn-products" value={l.productName} disabled={dis} aria-label={`${i + 1}-qator yuk nomi`}
                        onChange={(e) => {
                          const pr = productOf.get(e.target.value.trim().toLowerCase()), price = pr ? priceFor(e.target.value) : 0;
                          setLine(i, { productName: e.target.value, ...(pr ? { unit: pr.unit } : {}), ...(pr && price > 0 && (!l.price.trim() || l.productName !== e.target.value) ? { price: String(price) } : {}) });
                        }} className={cell} />
                    </td>
                    <td className="border border-slate-300 p-1">
                      <select value={l.unit} disabled={dis} onChange={(e) => setLine(i, { unit: e.target.value })} aria-label={`${i + 1}-qator o'lchov`} className={cn(cell, "px-1")}>
                        {PRODUCT_UNITS.map(([k]) => <option key={k} value={k}>{unitShort(k)}</option>)}
                      </select>
                    </td>
                    <td className="border border-slate-300 p-1"><input inputMode="decimal" value={l.qty} disabled={dis} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label={`${i + 1}-qator miqdor`} className={cn(cell, "text-right")} /></td>
                    <td className="border border-slate-300 p-1"><input value={l.note} disabled={dis} onChange={(e) => setLine(i, { note: e.target.value })} aria-label={`${i + 1}-qator izoh`} className={cn(cell, "font-normal")} /></td>
                    {!dis && (
                      <td className="border border-slate-300 text-center">
                        <button type="button" onClick={() => setV((p) => ({ ...p, lines: pad(p.lines.filter((_, n) => n !== i)) }))} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`${i + 1}-qatorni tozalash`}><Trash2 size={14} /></button>
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td colSpan={2} className="border border-slate-300 px-2 py-2 text-right">Jami:</td>
                  <td colSpan={2} className="border border-slate-300 px-2 text-right tabular-nums">{qtyBy.join(" · ") || "—"}</td>
                  <td className="border border-slate-300" colSpan={dis ? 1 : 2} />
                </tr>
              </tbody>
            </table>
          </div>
          {!dis && v.lines.length < 20 && (
            <button type="button" onClick={() => setV((p) => ({ ...p, lines: [...p.lines, { ...EMPTY_LINE }] }))} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
              <Plus size={14} /> Qator qo&apos;shish
            </button>
          )}
          <div className="grid gap-4 pt-2 text-sm sm:grid-cols-3">
            <div className="space-y-1">
              <div className="font-semibold">Sotuv operatori:</div>
              <input list="ttn-sellers" aria-label="Sotuv operatori" value={v.seller} onChange={(e) => set("seller", e.target.value)} disabled={dis} className={cell} />
            </div>
            <div className="space-y-1"><div className="font-semibold">Haydovchi:</div><div className="h-9 border-b border-slate-400 pt-2">{v.driverName}</div></div>
            <div className="space-y-1"><div className="font-semibold">Qabul qildi:</div><div className="h-9 border-b border-slate-400" /></div>
          </div>
        </div>

        {/* ── Narxlar — chop etilmaydi, realizatsiyaga yoziladi ── */}
        {!toSklad && <div className="space-y-3 rounded-(--radius-card) border border-sky-200 bg-sky-50/60 p-4">
          <div className="text-sm font-semibold text-sky-900">Narxlar — chop etilmaydi, realizatsiyaga yoziladi</div>
          <label className="block space-y-1 text-xs font-medium text-slate-600">
            To&apos;lov turi
            <Select value={v.payGroup} onChange={(e) => set("payGroup", e.target.value)} disabled={dis}>
              {options.pays.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </Select>
          </label>
          <label className="block space-y-1 text-xs font-medium text-slate-600">
            Mijoz (spravka nomi)
            <input list="ttn-customers" value={v.refName} onChange={(e) => set("refName", e.target.value)} disabled={dis} className={cell} />
          </label>
          <label className="block space-y-1 text-xs font-medium text-slate-600">
            Dostavka summasi (QQSsiz), so&apos;m
            <input inputMode="decimal" value={v.delivery} onChange={(e) => set("delivery", e.target.value)} disabled={dis} placeholder="0" className={cn(cell, "text-right")} />
          </label>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-slate-600">
                <th className="border border-sky-200 px-1 py-1">№</th>
                <th className="border border-sky-200 px-1 py-1">Narxi (QQSsiz)</th>
                <th className="border border-sky-200 px-1 py-1">Summa</th>
                <th className="border border-sky-200 px-1 py-1">QQS {vat ? "12%" : "0"}</th>
                <th className="border border-sky-200 px-1 py-1">Jami</th>
              </tr>
            </thead>
            <tbody>
              {v.lines.map((l, i) => (
                <tr key={i} className={cn(!l.productName.trim() && "opacity-50")}>
                  <td className="border border-sky-200 px-1 text-center">{i + 1}</td>
                  <td className="border border-sky-200 p-0.5">
                    <input inputMode="decimal" value={l.price} disabled={dis} onChange={(e) => setLine(i, { price: e.target.value })} aria-label={`${i + 1}-qator narxi`} className={cn(cell, "h-7 text-right text-xs")} />
                    {l.productName.trim() && (() => {
                      const lp = lastOf(l.productName), cat = productOf.get(l.productName.trim().toLowerCase())?.price;
                      if (!lp && !cat) return null;
                      return <div className="px-0.5 text-right text-[9px] leading-3 text-slate-500" title={lp ? `Shu mijoz oxirgi marta ${dateRu(new Date(lp.date))} da shu narxda olgan` : "Mahsulot spravochnikidagi narx"}>
                        {lp ? `oxirgi ${fmtNum(lp.price)}` : `katalog ${fmtNum(cat!)}`}
                      </div>;
                    })()}
                  </td>
                  <td className="border border-sky-200 px-1 text-right tabular-nums">{calc[i]!.sum ? fmtTiyin(calc[i]!.sum) : ""}</td>
                  <td className="border border-sky-200 px-1 text-right tabular-nums">{calc[i]!.vat ? fmtTiyin(calc[i]!.vat) : ""}</td>
                  <td className="border border-sky-200 px-1 text-right tabular-nums">{calc[i]!.total ? fmtTiyin(calc[i]!.total) : ""}</td>
                </tr>
              ))}
              <tr>
                <td className="border border-sky-200 px-1 text-right" colSpan={2}>Dostavka</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{dlv ? fmtTiyin(dlv) : ""}</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{dlvVat ? fmtTiyin(dlvVat) : ""}</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{dlv ? fmtTiyin(r3(dlv + dlvVat)) : ""}</td>
              </tr>
              <tr className="font-semibold">
                <td className="border border-sky-200 px-1 text-right" colSpan={2}>Jami:</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{fmtTiyin(r3(tot.sum))}</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{fmtTiyin(r3(tot.vat))}</td>
                <td className="border border-sky-200 px-1 text-right tabular-nums">{fmtTiyin(r3(tot.total))}</td>
              </tr>
            </tbody>
          </table>
          <label className="block space-y-1 text-xs font-medium text-slate-600">
            Izoh (realizatsiyaga)
            <input value={v.note} onChange={(e) => set("note", e.target.value)} disabled={dis} className={cn(cell, "font-normal")} />
          </label>
        </div>}
      </div>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={submit("post")} disabled={pending}><Send size={16} /> {toSklad ? "Skladga ko'chirish" : "Realizatsiyaga yozish"}</Button>
          <Button variant="secondary" onClick={submit("save")} disabled={pending}>Qoralama saqlash</Button>
          <FormError error={state?.error} />
          <FormSuccess text={state?.ok ? state.note : undefined} />
        </div>
      )}
    </form>
  );
}

const dmy = (d: string) => (d ? d.split("-").reverse().join(".") : "—");
/** Zayavkaning yetkazish sanasi va soati: «23.12.2026 14:00» (soati yozilmagan bo'lsa — faqat sana) */
export const orderWhen = (o: Pick<TtnOrder, "date" | "time">) => `${dmy(o.date)}${o.date && o.time ? ` ${o.time}` : ""}`;

/**
 * Zayavka tanlagich: qidiruv (mijoz, manzil, sana, №) + ro'yxat. Bugungi va keyingi kunlar ochiq turadi; muddati o'tganlar
 * yig'ilgan (ular uchun TTN kamdan-kam yoziladi — qoldig'i pastdagi «Ochiq zayavkalar»da yopiladi).
 */
function OrderPicker({ orders, value, onPick, disabled, required }: { orders: TtnOrder[]; value: string; onPick: (id: string) => void; disabled: boolean; required: boolean }) {
  const [q, setQ] = useState("");
  const [showPast, setShowPast] = useState(false);
  const [open, setOpen] = useState(!value);
  const today = isoDate();
  const cur = orders.find((o) => o.id === value);
  const needle = q.trim().toLowerCase();
  const hit = (o: TtnOrder) => !needle || `${o.orderNo} ${orderWhen(o)} ${o.customerName} ${o.destination}`.toLowerCase().includes(needle);
  const list = orders.filter(hit);
  // Kelgusi — eng yaqin sana tepada; o'tganlar — eng yangisi tepada
  const upcoming = list.filter((o) => !o.date || o.date >= today).sort((a, b) => orderWhen(a) === orderWhen(b) ? a.orderNo.localeCompare(b.orderNo) : a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const past = list.filter((o) => o.date && o.date < today).sort((a, b) => b.date.localeCompare(a.date) || b.orderNo.localeCompare(a.orderNo));
  const pick = (id: string) => { onPick(id); setOpen(false); setQ(""); };

  const row = (o: TtnOrder, late: boolean) => (
    <button key={o.id} type="button" onClick={() => pick(o.id)}
      className={cn("grid w-full grid-cols-[8.5rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-slate-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-sky-50", o.id === value && "bg-sky-100")}>
      <span className={cn("whitespace-nowrap tabular-nums", late ? "text-red-600" : o.date === today ? "font-semibold text-emerald-700" : "text-slate-600")}>{o.date === today ? `Bugun${o.time ? ` ${o.time}` : ""}` : orderWhen(o)}</span>
      <span className="min-w-0 truncate"><span className="font-semibold text-slate-900">{o.customerName}</span>{o.destination && <span className="text-slate-500"> · {o.destination}</span>}{o.opened && <span className="text-slate-500"> · ochilgan {o.opened}</span>}</span>
      <span className="whitespace-nowrap font-semibold tabular-nums text-slate-800">{o.restText}</span>
    </button>
  );

  return (
    <div className={cn("space-y-2 rounded-(--radius-card) border p-3", required && !value ? "border-amber-300 bg-amber-50/60" : "border-sky-200 bg-sky-50/60")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-sky-900">Zayavka{required ? " *" : ""}</span>
        {cur ? (
          <span className="text-sm text-slate-800"><b className="tabular-nums">{orderWhen(cur)}</b> · {cur.customerName}{cur.destination ? ` · ${cur.destination}` : ""}{cur.opened ? ` · ochilgan ${cur.opened}` : ""} · <b className="tabular-nums">{cur.restText}</b></span>
        ) : value ? (
          <span className="text-sm text-slate-500">biriktirilgan zayavka ochiq ro&apos;yxatda yo&apos;q</span>
        ) : (
          <span className="text-sm text-amber-800">TTN zayavka asosida yoziladi — tanlang, qatorlarga qoldiq tushadi</span>
        )}
        {!disabled && value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((x) => !x)}>{open ? "Yopish" : "Almashtirish"}</Button>
        )}
      </div>
      {!disabled && open && (
        <div className="space-y-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Qidirish: mijoz, manzil, sana yoki zayavka №" aria-label="Zayavka qidirish" autoFocus={!value} />
          <div className="max-h-80 overflow-y-auto rounded-md border border-slate-200 bg-white">
            {upcoming.map((o) => row(o, false))}
            {!upcoming.length && <div className="px-3 py-3 text-sm text-slate-500">{needle ? "Topilmadi" : "Bugun va keyingi kunlarga ochiq zayavka yo'q"}</div>}
            {past.length > 0 && (
              <>
                <button type="button" onClick={() => setShowPast((x) => !x)}
                  className="flex w-full items-center justify-between border-y border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold text-slate-600 hover:bg-slate-100">
                  <span>Muddati o&apos;tgan, qoldig&apos;i bor: {past.length} ta — qoldiqni pastdagi «Ochiq zayavkalar»da yoping</span>
                  <span>{showPast || needle ? "Yashirish" : "Ko'rsatish"}</span>
                </button>
                {(showPast || needle) && past.map((o) => row(o, true))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function pad(lines: TtnLine[]): TtnLine[] {
  const out = lines.map((l) => ({ ...l }));
  while (out.length < MIN_ROWS) out.push({ ...EMPTY_LINE });
  return out;
}
