"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Undo2 } from "lucide-react";
import { Fold } from "@/components/fold";
import { Button, FormError, FormSuccess, Input, Table, Td, Th, Tr } from "@/components/ui";
import { OrderRestButton } from "@/components/order-rest-dialog";
import { closeRestAction, shiftRestAction } from "@/app/(app)/orders/rest-actions";
import { isoDate } from "@/lib/format";
import { orderWhen, type TtnOrder } from "./ttn-form";

const REASONS = ["Mijoz olmadi", "Obyekt tayyor emas", "Ob-havo", "Ortiqcha buyurtma"];

/**
 * Yangi TTN ostida — TTN to'liq yozilmagan zayavkalar (qoldig'i bor). Har qatorda «Qoldiq» tugmasi: boshqa kunga,
 * boshqa zayavkaga yoki bekor qilish (`lib/order-rest.ts`). Belgilanganlarni birdan tanlangan sanaga ko'chirish
 * yoki qoldig'ini bekor qilib yopish mumkin (hali hech narsa berilmagan bo'lsa — zayavkaning o'zi bekor qilinadi).
 */
export function OpenOrders({ orders, today }: { orders: TtnOrder[]; today: string }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [pending, start] = useTransition();
  const sorted = useMemo(() => [...orders].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.orderNo.localeCompare(b.orderNo)), [orders]);
  const past = sorted.filter((o) => o.date && o.date < today);
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [day, setDay] = useState(() => { const d = new Date(); d.setDate(d.getDate() + 1); return isoDate(d); });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const dmy = (iso: string) => iso.split("-").reverse().join(".");
  const name = (id: string) => { const o = orders.find((x) => x.id === id); return o ? `${o.customerName} (${orderWhen(o)})` : ""; };
  const bulk = (fn: (id: string) => Promise<{ ok: true; note: string; gone?: boolean } | { error: string }>, done: (ok: number, gone: number) => string) => start(async () => {
    let ok = 0, gone = 0; const errs: string[] = [];
    for (const id of sel) {
      const r = await fn(id);
      if ("ok" in r) { ok++; if (r.gone) gone++; } else errs.push(`${name(id)}: ${r.error}`);
    }
    setMsg({ ok: ok ? done(ok, gone) : undefined, err: errs.join("; ") || undefined });
    setSel(new Set()); setCancelOpen(false); setReason(""); router.refresh();
  });
  const shiftAll = () => {
    if (!sel.size || !day || !confirm(`${sel.size} ta zayavka qoldig'i ${dmy(day)} kuniga ko'chirilsinmi?`)) return;
    bulk((id) => shiftRestAction(id, day, "TTN ro'yxatidan, ommaviy"), (ok) => `${ok} ta zayavka ${dmy(day)} kuniga ko'chirildi`);
  };
  const cancelAll = () => {
    if (!sel.size || reason.trim().length < 3) return;
    if (!confirm(`${sel.size} ta zayavkaning berilmagan qoldig'i bekor qilinib, zayavka berilgan miqdorda yopilsinmi? Hali hech narsa berilmaganlari butunlay bekor qilinadi (tizimdan o'chadi): rejadagi reyslari ham bekor bo'ladi, zames betoni skladda qoladi.`)) return;
    bulk((id) => closeRestAction(id, reason), (ok, gone) => `${ok} ta zayavka qoldig'i bekor qilinib yopildi${gone ? ` (${gone} tasidan hech narsa berilmagan — butunlay bekor qilindi)` : ""}`);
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
          <Button type="button" variant="ghost" size="sm" disabled={!sel.size} onClick={() => setSel(new Set())}>Belgini olish</Button>
          <span className="mx-1 h-6 w-px bg-slate-200" aria-hidden />
          <Input type="date" value={day} min={today} onChange={(e) => setDay(e.target.value)} className="h-9 w-40" aria-label="Qaysi kunga ko'chirish" />
          <Button type="button" size="sm" disabled={!sel.size || !day || pending} onClick={shiftAll}><CalendarClock size={16} /> Shu kunga ko&apos;chirish ({sel.size})</Button>
          <Button type="button" variant="danger" size="sm" disabled={!sel.size || pending} onClick={() => setCancelOpen((v) => !v)}><Undo2 size={16} /> Qoldiqni bekor qilib yopish ({sel.size})</Button>
        </div>
        {cancelOpen && sel.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50/60 p-3">
            {REASONS.map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} className={`rounded-full border px-3 py-1 text-xs ${reason === r ? "border-red-300 bg-white text-red-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>{r}</button>
            ))}
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sabab (majburiy)" className="h-9 min-w-56 flex-1" aria-label="Bekor qilish sababi" />
            <Button type="button" variant="danger" size="sm" disabled={pending || reason.trim().length < 3} onClick={cancelAll}>Tasdiqlash</Button>
          </div>
        )}
        <FormError error={msg.err} />
        <FormSuccess text={msg.ok} />
        <Table maxHeight="60vh">
          <thead><tr><Th className="w-10" /><Th>Sana</Th><Th>Mijoz</Th><Th>Manzil</Th><Th right>Qoldi / jami</Th><Th right>Qoldiq</Th></tr></thead>
          <tbody>
            {sorted.map((o) => (
              <Tr key={o.id} className="cursor-pointer" onClick={() => toggle(o.id)}>
                <Td><input type="checkbox" checked={sel.has(o.id)} onChange={() => toggle(o.id)} onClick={(e) => e.stopPropagation()} aria-label={`${o.customerName}, ${orderWhen(o)} — belgilash`} /></Td>
                <Td className={`whitespace-nowrap tabular${o.date && o.date < today ? " text-red-600" : ""}`}>{orderWhen(o)}</Td>
                <Td>{o.customerName}{o.opened && <div className="text-xs text-slate-500">ochilgan {o.opened}</div>}</Td>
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
