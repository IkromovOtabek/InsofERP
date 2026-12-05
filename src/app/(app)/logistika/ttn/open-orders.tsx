"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck } from "lucide-react";
import { Fold } from "@/components/fold";
import { Button, FormError, FormSuccess, Table, Td, Th, Tr } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import { markOrdersTtnDoneAction } from "./actions";
import type { TtnOrder } from "./ttn-form";

/**
 * Yangi TTN ostida — «Zayavka» ro'yxatidagi ochiq zayavkalar. O'tgan kunlarda qolib ketganlarini belgilab «Tugallash»:
 * ular ro'yxatdan chiqadi (zayavka holati, reys va realizatsiyaga ta'sir qilmaydi).
 */
export function OpenOrders({ orders, today }: { orders: TtnOrder[]; today: string }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [state, setState] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  const sorted = useMemo(() => [...orders].sort((a, b) => a.date.localeCompare(b.date) || a.orderNo.localeCompare(b.orderNo)), [orders]);
  const past = sorted.filter((o) => o.date && o.date < today);
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const run = () => {
    if (!sel.size || !confirm(`${sel.size} ta zayavka TTN ro'yxatidan olinsinmi? Zayavkaning o'zi o'zgarmaydi.`)) return;
    start(async () => {
      const r = await markOrdersTtnDoneAction([...sel]);
      setState(r);
      if (r?.ok) { setSel(new Set()); router.refresh(); }
    });
  };
  if (!orders.length) return null;
  return (
    <Fold title="Ochiq zayavkalar" meta={<span className="text-sm text-slate-500">{orders.length} ta{past.length ? ` · o'tgan kunlar: ${past.length}` : ""}</span>}
      hint="TTN to'liq yozilgan zayavka o'zi chiqib ketadi. Qolib ketganlarini belgilab «Tugallash» bosing — faqat shu ro'yxatdan olinadi.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!past.length || pending} onClick={() => setSel(new Set(past.map((o) => o.id)))}>
            O&apos;tgan kunlarni belgilash ({past.length})
          </Button>
          {sel.size > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => setSel(new Set())}>Belgini olish</Button>}
          <Button type="button" size="sm" disabled={!sel.size || pending} onClick={run}><CheckCheck size={16} /> Tugallash ({sel.size})</Button>
        </div>
        <FormError error={state?.error} />
        <FormSuccess text={state?.ok ? state.note : undefined} />
        <Table maxHeight="60vh">
          <thead><tr><Th className="w-10" /><Th>Sana</Th><Th>Zayavka</Th><Th>Mijoz</Th><Th>Manzil</Th><Th right>Qoldi (TTN'dan keyin)</Th></tr></thead>
          <tbody>
            {sorted.map((o) => (
              <Tr key={o.id} className="cursor-pointer" onClick={() => toggle(o.id)}>
                <Td><input type="checkbox" checked={sel.has(o.id)} onChange={() => toggle(o.id)} onClick={(e) => e.stopPropagation()} aria-label={`${o.orderNo} belgilash`} /></Td>
                <Td className={o.date && o.date < today ? "text-red-600" : undefined}>{o.date ? o.date.split("-").reverse().join(".") : "—"}</Td>
                <Td>{o.orderNo}</Td>
                <Td>{o.customerName}</Td>
                <Td>{o.destination}</Td>
                <Td right>{o.restText}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Fold>
  );
}
