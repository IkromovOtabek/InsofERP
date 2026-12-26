"use client";

import { useActionState, useEffect, useState } from "react";
import { ScanLine, X } from "lucide-react";
import { Button, Field, FormError, FormSuccess, Input, Select, Table, Td, Th, Tr } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import { unitLabel } from "@/lib/unit";
import { cn } from "@/lib/utils";
import { cancelBruCount, saveBruCount } from "./actions";

type Row = { id: string; name: string; unit: string; now: number; counted: string | null };

export function BruCountForm({ rows, today }: { rows: Row[]; today: string }) {
  const [state, action, pending] = useActionState(saveBruCount, undefined);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today), [moment, setMoment] = useState("start"), [note, setNote] = useState("");
  useEffect(() => { if (state?.ok) { setQty({}); setNote(""); } }, [state]);
  const filled = rows.filter((r) => (qty[r.id] ?? "").trim() !== "");
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="rows" value={JSON.stringify(filled.map((r) => ({ materialId: r.id, qty: qty[r.id] })))} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Qaysi kuni sanaldi *"><Input type="date" name="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} required /></Field>
        <Field label="Kunning qaysi paytida *">
          <Select name="moment" value={moment} onChange={(e) => setMoment(e.target.value)}>
            <option value="start">Ertalab, ishdan oldin</option>
            <option value="end">Kechqurun, ishdan keyin</option>
          </Select>
        </Field>
        <Field label="Izoh"><Input name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Kim sanadi" autoComplete="off" /></Field>
      </div>
      <Table>
        <thead><tr><Th>Xomashyo</Th><Th right>Haqiqiy qoldiq</Th><Th right>Hozir hisobda</Th><Th>Oxirgi sanoq</Th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <Tr key={r.id}>
              <Td className="font-medium">{r.name}</Td>
              <Td right>
                <span className="inline-flex items-center gap-2">
                  <Input value={qty[r.id] ?? ""} inputMode="decimal" placeholder="—" aria-label={`${r.name} — haqiqiy qoldiq`} className="h-9 w-28 text-right"
                    onChange={(e) => setQty((c) => ({ ...c, [r.id]: e.target.value }))} />
                  <span className="w-8 text-left text-slate-500">{unitLabel(r.unit)}</span>
                </span>
              </Td>
              <Td right className={cn("whitespace-nowrap tabular", r.now < 0 && "text-red-600")}>{fmtNum(r.now, 3)} {unitLabel(r.unit)}</Td>
              <Td className="whitespace-nowrap text-slate-500">{r.counted ?? "sanalmagan"}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <FormError error={state?.error} />
      {state?.ok && <FormSuccess text={state.note ?? "Saqlandi"} />}
      <div className="flex justify-end">
        <Button disabled={pending || !filled.length}><ScanLine size={16} /> {pending ? "Yozilmoqda…" : filled.length ? `Sanoqni saqlash (${filled.length} ta)` : "Sanoqni saqlash"}</Button>
      </div>
    </form>
  );
}

export function CancelCount({ id }: { id: string }) {
  const [state, action, pending] = useActionState(cancelBruCount, undefined);
  return (
    <form action={action} onSubmit={(e) => { if (!confirm("Sanoq bekor qilinsinmi? BRU qoldig'i oldingi sanoqdan hisoblanadi.")) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <Button size="sm" variant="secondary" disabled={pending}><X size={14} /> Bekor qilish</Button>
      <FormError error={state?.error} />
    </form>
  );
}
