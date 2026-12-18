"use client";

import { Select } from "@/components/ui";
import { cn } from "@/lib/utils";

export type BruOpt = { id: string; name: string };

/** Eski qatorda saqlangan nofaol BRUni qayta tanlash mumkin emas. */
export function BruSelect({ brus, value, onChange, className }: { brus: BruOpt[]; value: string; onChange: (id: string) => void; className?: string }) {
  if (!brus.length) return null;
  const historical = value && !brus.some((b) => b.id === value);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} required aria-label="Ortish joyi (BRU)" title="Beton qaysi BRUdan ortiladi"
      className={cn("h-8 text-xs", !value && "border-amber-400 bg-amber-50", className)}>
      <option value="" disabled>Ortish joyi (BRU) *</option>
      {historical && <option value={value} hidden disabled>Avvalgi BRU (nofaol)</option>}
      {brus.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </Select>
  );
}

/** Dona qatori — ortish joyi brigadasi (`OrderItem.loadBrigadeId`, Yangi zayavkada majburiy): TTN «Ortish joyi»ga shu nom tushadi. */
export function LoadSelect({ brigades, value, onChange, className }: { brigades: BruOpt[]; value: string; onChange: (id: string) => void; className?: string }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} required aria-label="Ortish joyi" title="Mahsulot qaysi brigadadan ortiladi"
      className={cn("h-8 text-xs", !value && "border-amber-400 bg-amber-50", className)}>
      <option value="">Ortish joyi (brigada) *</option>
      {brigades.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </Select>
  );
}
