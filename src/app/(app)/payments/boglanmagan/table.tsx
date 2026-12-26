"use client";

import { startTransition, useActionState, useCallback, useState } from "react";
import { Link2 } from "lucide-react";
import { Badge, Button, FormError, Table, Td, Th, Tr } from "@/components/ui";
import { SearchSelect } from "@/components/ui/search-select";
import type { ActionState } from "@/lib/action";
import { linkUnlinkedAction } from "../actions";

type Opt = { id: string; name: string };
type Row = { id: string; date: string; account: string; who: string; note: string; amount: string; hint: { id: string; name: string; why: string; sure: boolean } | null };

export function UnlinkedTable({ rows, customers, canLink }: { rows: Row[]; customers: Opt[]; canLink: boolean }) {
  return (
    <Table>
      <thead>
        <tr><Th>Sana</Th><Th>Hisob</Th><Th>Kimdan (kassada)</Th><Th>Izoh</Th><Th right>Summa</Th><Th>{canLink ? "Mijoz" : "Taklif"}</Th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Tr key={r.id}>
            <Td className="whitespace-nowrap">{r.date}</Td>
            <Td>{r.account}</Td>
            <Td className="font-medium">{r.who || "—"}</Td>
            <Td className="text-slate-500">{r.note || "—"}</Td>
            <Td right className="whitespace-nowrap">{r.amount}</Td>
            <Td>{canLink ? <LinkCell row={r} customers={customers} /> : r.hint?.name ?? "—"}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

/** Taklif oldindan tanlangan bo'ladi; bog'lash — faqat tugma bilan. */
function LinkCell({ row, customers }: { row: Row; customers: Opt[] }) {
  const h = row.hint;
  const [id, setId] = useState(h?.id ?? "");
  const act = useCallback((p: ActionState, fd: FormData) => linkUnlinkedAction(row.id, p, fd), [row.id]);
  const [state, run, pending] = useActionState(act, undefined);
  // Nofaol mijoz ro'yxatda yo'q — taklif shu bo'lsa nomi ko'rinsin
  const list = h && !customers.some((c) => c.id === h.id) ? [{ id: h.id, name: h.name }, ...customers] : customers;
  return (
    <form className="min-w-72 space-y-1" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => run(fd)); }}>
      <div className="flex items-center gap-2">
        <SearchSelect float name="customerId" options={list} value={id} onChange={setId} placeholder="Mijozni yozib qidiring…" ariaLabel={`Mijoz: ${row.who || row.date}`} className="min-w-0 flex-1" />
        <Button disabled={pending || !id || !!state?.ok}><Link2 size={15} /> {pending ? "Saqlanmoqda…" : "Bog'lash"}</Button>
      </div>
      {h && id === h.id && <Badge color={h.sure ? "green" : "amber"}>{h.sure ? "Telefon yoki nom mos" : `Tekshiring: ${h.why}`}</Badge>}
      <FormError error={state?.error} />
    </form>
  );
}
