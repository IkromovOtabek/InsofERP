"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { CalendarDays, Minus, Plus, X } from "lucide-react";
import { reduceStock } from "../actions";
import { ProductSelect } from "@/components/product-select";
import type { CatalogGroup, CatalogProduct } from "@/components/product-picker";
import { Button, Field, FormActions, FormError, FormSuccess, Input, LinkButton, Select } from "@/components/ui";
import { blockEnterSubmit, submitKeepingState } from "../../../orders/order-form";

type Opt = { id: string; name: string };
type Row = { key: number; productId: string; brigadeId: string; qty: string; all: boolean };

/**
 * Oddiy forma → «Kamaytirish» (`stock.yard_edit`, sukut: direktor): brigada o'sha kuni ishlab chiqargan (qo'lda kiritilgan)
 * sonni kamaytirish yoki «Hammasi (0)» — butunlay olib tashlash. Xomashyo sarfi qaytadi, brigada varag'idan ham kamayadi.
 * Qoidasi `lib/yard-moves.ts` → `reduceManualOutputLines`.
 */
export function ReduceForm({ products, groups, warehouses, brigades, today }: {
  products: CatalogProduct[]; groups: CatalogGroup[]; warehouses: Opt[]; brigades: Opt[]; today: string;
}) {
  const [state, action, pending] = useActionState(reduceStock, undefined);
  const nextKey = useRef(2);
  const [rows, setRows] = useState<Row[]>([{ key: 1, productId: products[0]?.id ?? "", brigadeId: "", qty: "", all: false }]);
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () => setRows((rs) => [...rs, { key: nextKey.current++, productId: products[0]?.id ?? "", brigadeId: rs[rs.length - 1]?.brigadeId ?? "", qty: "", all: false }]);
  // Saqlangach miqdorlar tozalanadi — qayta bosish ikkinchi marta kamaytirmasin
  useEffect(() => { if (state?.ok) setRows((rs) => rs.map((r) => ({ ...r, qty: "", all: false }))); }, [state]);
  const ready = rows.every((r) => r.productId && r.brigadeId && (r.all || Number(r.qty) > 0));

  return (
    <div className="max-w-4xl space-y-5 rounded-(--radius-card) border border-slate-200/80 bg-white p-6 shadow-(--shadow-card)">
      <FormError error={state?.error} />
      {state?.ok && <FormSuccess text={state.note} />}
      <form onSubmit={submitKeepingState(action)} onKeyDown={blockEnterSubmit} className="space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Sana *" hint="Qaysi kunda kiritilgan son kamaytiriladi">
            <div className="relative">
              <CalendarDays size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400" />
              <Input name="date" type="date" defaultValue={today} max={today} required className="pl-9" />
            </div>
          </Field>
          <Field label="Sklad *"><Select name="warehouseId" defaultValue={warehouses[0]?.id}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
        </div>
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <div className="hidden grid-cols-[32px_minmax(0,1fr)_180px_170px_40px] gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-500 sm:grid">
            <span className="text-center">№</span><span>Mahsulot</span><span>Brigada</span><span>Necha dona kam / 0</span><span />
          </div>
          {rows.map((r, i) => (
            <div key={r.key} className="grid grid-cols-[32px_minmax(0,1fr)_40px] items-center gap-2 border-b border-slate-100 px-2 py-2 last:border-b-0 sm:grid-cols-[32px_minmax(0,1fr)_180px_170px_40px]">
              <span className="text-center text-sm text-slate-400 tabular">{i + 1}</span>
              <div className="min-w-0">
                <input type="hidden" name="productId[]" value={r.productId} />
                <ProductSelect products={products} groups={groups} canCreate={false} value={r.productId} onChange={(id) => update(r.key, { productId: id })} />
              </div>
              <div className="col-start-2 sm:col-start-3">
                <Select name="brigadeId[]" value={r.brigadeId} required aria-label={`${i + 1}-qator brigadasi`} onChange={(e) => update(r.key, { brigadeId: e.target.value })}>
                  <option value="" disabled>Brigadani tanlang</option>
                  {brigades.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </div>
              <div className="col-start-2 flex items-center gap-2 sm:col-start-4">
                {r.all
                  ? <><input type="hidden" name="qty[]" value="all" /><span className="w-[72px] text-sm text-red-600">0 qilinadi</span></>
                  : <Input name="qty[]" type="number" step="1" min="1" placeholder="0" required aria-label={`${i + 1}-qator: necha dona kamaytirish`} value={r.qty}
                      onChange={(e) => update(r.key, { qty: e.target.value })} className="w-[72px] text-right" />}
                <label className="flex items-center gap-1.5 text-sm whitespace-nowrap text-slate-600" title="O'sha kungi qo'lda kiritilgan sonni butunlay olib tashlash">
                  <input type="checkbox" checked={r.all} onChange={(e) => update(r.key, { all: e.target.checked })} className="h-4 w-4 accent-red-600" /> Hammasi
                </label>
              </div>
              <div className="col-start-3 row-start-1 flex justify-end sm:col-start-5 sm:row-start-auto">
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
          <Button type="submit" variant="danger" disabled={pending || !ready}><Minus size={16} /> {pending ? "Yozilmoqda…" : "Kamaytirish"}</Button>
          <LinkButton href="/stock?tab=capacity" variant="secondary">Bekor</LinkButton>
        </FormActions>
      </form>
    </div>
  );
}
