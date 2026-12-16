"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { CalendarDays, Plus, TriangleAlert, X } from "lucide-react";
import { addDefects } from "../actions";
import { ProductSelect } from "@/components/product-select";
import type { CatalogGroup, CatalogProduct } from "@/components/product-picker";
import { Button, Field, FormActions, FormError, FormSuccess, Input, LinkButton, Select } from "@/components/ui";
import { blockEnterSubmit, submitKeepingState } from "../../../orders/order-form";

type Opt = { id: string; name: string };
type Row = { key: number; productId: string; brigadeId: string; qty: string; reason: string };

/**
 * Oddiy forma → «Brak» varag'i (`stock.products`): hovlidagi tayyor mahsulot brak deb hisobdan chiqadi (WRITE_OFF),
 * avval tanlangan brigada omboridan. Brak summasi brigada oyligidan ushlanadi (sex sahifasidagi brak bilan bir yozuv).
 * Qoidasi `lib/defects.ts` → `addProductDefectLines`.
 */
export function DefectForm({ products, groups, brigades, reasons, today, minDate }: {
  products: CatalogProduct[]; groups: CatalogGroup[]; brigades: Opt[]; reasons: string[]; today: string; minDate: string;
}) {
  const [state, action, pending] = useActionState(addDefects, undefined);
  const nextKey = useRef(2);
  const blank = (brigadeId = ""): Omit<Row, "key"> => ({ productId: products[0]?.id ?? "", brigadeId, qty: "", reason: reasons[0] ?? "" });
  const [rows, setRows] = useState<Row[]>([{ key: 1, ...blank() }]);
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () => setRows((rs) => [...rs, { key: nextKey.current++, ...blank(rs[rs.length - 1]?.brigadeId) }]);
  // Saqlangach miqdorlar tozalanadi — qayta bosish ikkinchi marta brak yozmasin
  useEffect(() => { if (state?.ok) setRows((rs) => rs.map((r) => ({ ...r, qty: "" }))); }, [state]);
  const ready = rows.every((r) => r.productId && r.reason && Number(r.qty) > 0);

  return (
    <div className="max-w-5xl space-y-5 rounded-(--radius-card) border border-slate-200/80 bg-white p-6 shadow-(--shadow-card)">
      <FormError error={state?.error} />
      {state?.ok && <FormSuccess text={state.note} />}
      <form onSubmit={submitKeepingState(action)} onKeyDown={blockEnterSubmit} className="space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Sana *" hint="Brak aniqlangan kun">
            <div className="relative">
              <CalendarDays size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400" />
              <Input name="date" type="date" defaultValue={today} min={minDate} max={today} required className="pl-9" />
            </div>
          </Field>
          <Field label="Izoh"><Input name="note" placeholder="Ixtiyoriy" /></Field>
        </div>
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <div className="hidden grid-cols-[32px_minmax(0,1fr)_180px_190px_100px_40px] gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-500 sm:grid">
            <span className="text-center">№</span><span>Mahsulot</span><span>Brigada</span><span>Sabab</span><span className="text-right">Brak, dona</span><span />
          </div>
          {rows.map((r, i) => (
            <div key={r.key} className="grid grid-cols-[32px_minmax(0,1fr)_40px] items-center gap-2 border-b border-slate-100 px-2 py-2 last:border-b-0 sm:grid-cols-[32px_minmax(0,1fr)_180px_190px_100px_40px]">
              <span className="text-center text-sm text-slate-400 tabular">{i + 1}</span>
              <div className="min-w-0">
                <input type="hidden" name="productId[]" value={r.productId} />
                <ProductSelect products={products} groups={groups} canCreate={false} value={r.productId} onChange={(id) => update(r.key, { productId: id })} />
              </div>
              <div className="col-start-2 sm:col-start-3">
                <Select name="brigadeId[]" value={r.brigadeId} aria-label={`${i + 1}-qator brigadasi`} onChange={(e) => update(r.key, { brigadeId: e.target.value })}>
                  <option value="">Umumiy hovli</option>
                  {brigades.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </div>
              <div className="col-start-2 sm:col-start-4">
                <Select name="reason[]" value={r.reason} required aria-label={`${i + 1}-qator sababi`} onChange={(e) => update(r.key, { reason: e.target.value })}>
                  {reasons.map((x) => <option key={x} value={x}>{x}</option>)}
                </Select>
              </div>
              <div className="col-start-2 sm:col-start-5">
                <Input name="qty[]" type="number" step="1" min="1" placeholder="0" required aria-label={`${i + 1}-qator: brak soni`} value={r.qty}
                  onChange={(e) => update(r.key, { qty: e.target.value })} className="text-right" />
              </div>
              <div className="col-start-3 row-start-1 flex justify-end sm:col-start-6 sm:row-start-auto">
                {rows.length > 1 && (
                  <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`${i + 1}-qatorni olib tashlash`}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"><X size={16} /></button>
                )}
              </div>
            </div>
          ))}
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={addRow}><Plus size={15} /> Qator qo&apos;shish</Button>
        <FormActions>
          <Button type="submit" variant="danger" disabled={pending || !ready}><TriangleAlert size={16} /> {pending ? "Yozilmoqda…" : "Brak deb yozish"}</Button>
          <LinkButton href="/stock?tab=balance&bolim=hovli" variant="secondary">Bekor</LinkButton>
        </FormActions>
      </form>
    </div>
  );
}
