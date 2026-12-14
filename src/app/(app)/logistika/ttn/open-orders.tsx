"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock } from "lucide-react";
import { Fold } from "@/components/fold";
import { Button, FormError, FormSuccess, Table, Td, Th, Tr } from "@/components/ui";
import { OrderRestButton } from "@/components/order-rest-dialog";
import { shiftRestAction } from "@/app/(app)/orders/rest-actions";
import { isoDate } from "@/lib/format";
import type { TtnOrder } from "./ttn-form";

/**
 * Yangi TTN ostida — TTN to'liq yozilmagan zayavkalar (qoldig'i bor). Har qatorda «Qoldiq» tugmasi: boshqa kunga,
 * boshqa zayavkaga yoki bekor qilish (`lib/order-rest.ts`). O'tgan kunlarda qolib ketganlarini belgilab birdan ertaga ko'chirish mumkin.
 */
export function OpenOrders({ orders, today }: { orders: TtnOrder[]; today: string }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [pending, start] = useTransition();
  const sorted = useMemo(() => [...orders].sort((a, b) => a.date.localeCompare(b.date) || a.orderNo.localeCompare(b.orderNo)), [orders]);
  const past = sorted.filter((o) => o.date && o.date < today);
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return isoDate(d); })();
  const shiftAll = () => {
    if (!sel.size || !confirm(`${sel.size} ta zayavka qoldig'i ertaga (${tomorrow.split("-").reverse().join(".")}) ko'chirilsinmi?`)) return;
    start(async () => {
      let ok = 0; const errs: string[] = [];
      for (const id of sel) {
        const r = await shiftRestAction(id, tomorrow, "TTN ro'yxatidan, ommaviy");
        if ("ok" in r) ok++; else errs.push(`${orders.find((o) => o.id === id)?.orderNo ?? ""}: ${r.error}`);
      }
      setMsg({ ok: ok ? `${ok} ta zayavka ertaga ko'chirildi` : undefined, err: errs.join("; ") || undefined });
      setSel(new Set()); router.refresh();
    });
  };
  if (!orders.length) return null;
  return (
    <Fold title="Ochiq zayavkalar (qoldig'i bor)" meta={<span className="text-sm text-slate-500">{orders.length} ta{past.length ? ` · muddati o'tgan: ${past.length}` : ""}</span>}
      hint="TTN to'liq yozilgan zayavka o'zi chiqib ketadi. Qolganini «Qoldiq» tugmasi bilan boshqa kunga, boshqa zayavkaga o'tkazing yoki bekor qiling.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!past.length || pending} onClick={() => setSel(new Set(past.map((o) => o.id)))}>
            Muddati o&apos;tganlarni belgilash ({past.length})
          </Button>
          {sel.size > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => setSel(new Set())}>Belgini olish</Button>}
          <Button type="button" size="sm" disabled={!sel.size || pending} onClick={shiftAll}><CalendarClock size={16} /> Ertaga ko&apos;chirish ({sel.size})</Button>
        </div>
        <FormError error={msg.err} />
        <FormSuccess text={msg.ok} />
        <Table maxHeight="60vh">
          <thead><tr><Th className="w-10" /><Th>Sana</Th><Th>Zayavka</Th><Th>Mijoz</Th><Th>Manzil</Th><Th right>Qoldi / jami</Th><Th right>Qoldiq</Th></tr></thead>
          <tbody>
            {sorted.map((o) => (
              <Tr key={o.id} className="cursor-pointer" onClick={() => toggle(o.id)}>
                <Td><input type="checkbox" checked={sel.has(o.id)} onChange={() => toggle(o.id)} onClick={(e) => e.stopPropagation()} aria-label={`${o.orderNo} belgilash`} /></Td>
                <Td className={o.date && o.date < today ? "text-red-600" : undefined}>{o.date ? o.date.split("-").reverse().join(".") : "—"}</Td>
                <Td>{o.orderNo}</Td>
                <Td>{o.customerName}</Td>
                <Td>{o.destination}</Td>
                <Td right>{o.restText}</Td>
                <Td right><OrderRestButton orderId={o.id} restText={o.restShort} size="sm" /></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Fold>
  );
}
