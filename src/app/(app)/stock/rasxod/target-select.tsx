"use client";

import { useState } from "react";
import { Select } from "@/components/ui";
import { RecipientAddDialog } from "@/components/quick-add";
import { NEW_RECIPIENT, brigadeLabel, driverLabel, isBruName, type TargetGroups } from "@/lib/issue-target";

/**
 * Chiqimdagi «Kimga» — tartib: 1) bizning brigadalar (brigadir ismi bilan, "b:<id>"), 1a) haydovchilar — mashina raqami va
 * F.I.O. («Yangi chiqim» formasi beradi, kaliti xodimniki "e:<id>"), 2) barcha xodimlar ("e:<id>"),
 * 3) tizimda yo'q nomlar — oluvchilar ("r:<id>"), 4) eng pastda «Qo'lda kiritish…» — yangi oluvchi oynasi ochiladi,
 * yozilgan nom darhol tanlanadi (brigada va xodim o'z bo'limlarida ochiladi).
 * `vehiclesOnly` — chiqim formasida «Avto zapchast» kategoriyasi: ro'yxatda faqat o'z parkimiz transportlari ("v:<id>").
 */
export function TargetSelect({ targets, value, onChange, invalid, canAdd = true, name = "to", required = true, emptyLabel = "— tanlang —", vehiclesOnly = false }: {
  targets: TargetGroups; value: string; onChange: (v: string) => void; invalid?: boolean; canAdd?: boolean; vehiclesOnly?: boolean;
  /** Kirim formasida: `autoIssueKey`, majburiy emas, bo'sh — «Skladga (chiqimsiz)» */
  name?: string; required?: boolean; emptyLabel?: string;
}) {
  const [recipients, setRecipients] = useState(targets.recipients);
  const [open, setOpen] = useState(false);
  const pick = (v: string) => {
    if (v === NEW_RECIPIENT) { setOpen(true); return; } // tanlov o'zgarmaydi — oyna yopilsa avvalgi qiymat qoladi
    onChange(v);
  };
  if (vehiclesOnly) {
    const list = targets.vehicles ?? [];
    return (
      <Select name={name} value={value} onChange={(e) => onChange(e.target.value)} required={required} aria-invalid={invalid || undefined}>
        <option value="">{list.length ? "— transportni tanlang —" : "Transport yo'q (Logistika → Transport)"}</option>
        {list.length > 0 && (
          <optgroup label="Transportlar">
            {list.map((v) => <option key={v.id} value={`v:${v.id}`}>{v.label}</option>)}
          </optgroup>
        )}
      </Select>
    );
  }
  // Haydovchi «Xodimlar» guruhida takrorlanmaydi (bir xil qiymatli ikki band bo'lmasin)
  const drivers = targets.drivers ?? [];
  const driverIds = new Set(drivers.map((d) => d.id));
  const employees = targets.employees.filter((e) => !driverIds.has(e.id));
  // «BRU (umumiy)» — komanda: BRU brigadalari yonida
  const teams = recipients.filter((r) => isBruName(r.name)), others = recipients.filter((r) => !isBruName(r.name));
  return (
    <>
      <Select name={name} value={value} onChange={(e) => pick(e.target.value)} required={required} aria-invalid={invalid || undefined}>
        <option value="">{emptyLabel}</option>
        {targets.brigades.length + teams.length > 0 && (
          <optgroup label="Brigada va komandalar">
            {targets.brigades.map((b) => <option key={b.id} value={`b:${b.id}`}>{brigadeLabel(b)}</option>)}
            {teams.map((r) => <option key={r.id} value={`r:${r.id}`}>{r.name}</option>)}
          </optgroup>
        )}
        {drivers.length > 0 && (
          <optgroup label="Haydovchilar">
            {drivers.map((d) => <option key={d.id} value={`e:${d.id}`}>{driverLabel(d)}</option>)}
          </optgroup>
        )}
        {employees.length > 0 && (
          <optgroup label="Xodimlar">
            {employees.map((e) => <option key={e.id} value={`e:${e.id}`}>{`${e.name} · ${e.position}`}</option>)}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label="Boshqa oluvchilar">
            {others.map((r) => <option key={r.id} value={`r:${r.id}`}>{r.name}</option>)}
          </optgroup>
        )}
        {canAdd && (
          <optgroup label="Ro'yxatda yo'q">
            <option value={NEW_RECIPIENT}>+ Qo'lda kiritish — yangi oluvchi…</option>
          </optgroup>
        )}
      </Select>
      {canAdd && (
        <RecipientAddDialog open={open} onClose={() => setOpen(false)}
          onCreated={(x) => { setRecipients((l) => [...l, { id: x.id, name: x.name }]); onChange(`r:${x.id}`); }} />
      )}
    </>
  );
}

/** Excel chiqimi sahifasi uchun: holatni o'zi saqlaydi (server sahifada `useState` yo'q). */
export function TargetField({ targets }: { targets: TargetGroups }) {
  const [to, setTo] = useState("");
  return <TargetSelect targets={targets} value={to} onChange={setTo} />;
}
