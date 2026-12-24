"use client";

import { createContext, startTransition, useActionState, useCallback, useContext, useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Check, Clock, HandCoins, Pencil, X } from "lucide-react";
import { approveEntriesAction, approveTripPaysAction, createMasterPayAction, priceTripAction, rejectEntryAction, rejectTripPayAction, updateEntryAction } from "../actions";
import { today } from "@/lib/davomat";
import { Button, Field, FormError, FormSuccess, IconButton, Input, Select } from "@/components/ui";
import type { ActionState } from "@/lib/action";

/** To'lov turi tanlovi: naqd — kassa beradi, oylik — vedomostga tushadi (ikkalasi ham ish boshqaruvchi tasdig'idan keyin). */
function PayTypeSelect({ value, className }: { value?: string | null; className?: string }) {
  return (
    <Select name="payType" defaultValue={value ?? ""} required className={className} aria-label="To'lov turi">
      <option value="" disabled>To&apos;lov turi</option>
      <option value="PAYROLL">Oylik</option>
      <option value="CASH">Naqd</option>
    </Select>
  );
}

/**
 * Bitta reysga narx: taklif oldindan yozilgan, dispetcher tasdiqlaydi yoki o'zgartiradi. Narxlangan reysni tuzatish — sabab bilan.
 * «Narxlangan» — `priced` (narx qo'yilgan vaqt bor) bo'yicha: summasi yozilgan, lekin narxi qo'yilmagan reys hali narxsiz.
 * Saqlangach darhol «yuborildi» ko'rinadi va ro'yxat yangilanadi (reys tasdiqqa o'tadi).
 */
export function PriceForm({ tripId, suggested, amount, payType, priced }: { tripId: string; suggested: number; amount: number | null; payType?: string | null; priced: boolean }) {
  const [state, action, pending] = useActionState(priceTripAction.bind(null, tripId), undefined);
  const [edit, setEdit] = useState(!priced);
  const router = useRouter();
  useEffect(() => { if (state?.ok) router.refresh(); }, [state, router]);
  if (state?.ok) return <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700"><Check size={12} /> Tasdiqqa yuborildi</span>;
  if (!edit) {
    return (
      <button type="button" onClick={() => setEdit(true)} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900">
        <Pencil size={12} /> Tuzatish
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center justify-end gap-1.5">
      <Input name="amount" type="number" min="0" step="1000" defaultValue={amount ?? suggested} className="h-8 w-28 text-right tabular" aria-label="Reys haqi" required />
      <PayTypeSelect value={payType} className="h-8 w-28 py-0 text-sm" />
      {priced && <Input name="note" placeholder="Sabab" className="h-8 w-32" required />}
      <Button size="sm" variant="success" disabled={pending} title="Narxni tasdiqlash"><Check size={14} /></Button>
      {state?.error && <div className="w-full text-right text-xs text-red-700">{state.error}</div>}
    </form>
  );
}

/** Ish boshqaruvchi: bitta yoki hamma reys haqini (`entry` — qo'lda yozilgan haqni) tasdiqlash. */
export function ApproveButton({ ids, label, entry }: { ids: string[]; label: string; entry?: boolean }) {
  const [pending, start] = useTransition();
  const [res, setRes] = useState<ActionState>(undefined);
  const what = entry ? "qo'lda yozilgan haq" : "reys haqi";
  return (
    <span className="inline-flex items-center gap-2">
      {res?.error && <span className="text-xs text-red-700">{res.error}</span>}
      <Button size="sm" variant="success" disabled={pending || !ids.length}
        onClick={() => { if (ids.length === 1 || confirm(`${ids.length} ta ${what} tasdiqlansinmi? Naqdlari kassaga, oyliklari vedomostga o'tadi.`)) start(async () => setRes(await (entry ? approveEntriesAction(ids) : approveTripPaysAction(ids)))); }}>
        <Check size={14} /> {label}
      </Button>
    </span>
  );
}

/**
 * Ish boshqaruvchi: rad etish (sabab bilan). Reysda — narx olib tashlanadi, dispetcher qayta qo'yadi;
 * qo'lda yozuvda (`entryId`) — yozuv sababi bilan bekor bo'ladi.
 */
export function RejectPayForm({ tripId, entryId }: { tripId?: string; entryId?: string }) {
  const [state, action, pending] = useActionState(entryId ? rejectEntryAction.bind(null, entryId) : rejectTripPayAction.bind(null, tripId!), undefined);
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><X size={14} /> Rad</Button>;
  return (
    <form action={action} className="mt-1 flex flex-wrap items-center justify-end gap-1.5">
      <Input name="reason" placeholder="Rad etish sababi" className="h-8 w-44" required minLength={3} autoFocus />
      <Button size="sm" variant="danger" disabled={pending}>Rad etish</Button>
      {state?.error && <div className="w-full text-right text-xs text-red-700">{state.error}</div>}
    </form>
  );
}

/**
 * Dispetcher: remont usta puli (ta'mir, vulkanizatsiya, zapchast). «Joyida berish» — ish boshqaruvchi va kassaga;
 * «N kunda berish» — muddat kuni tasdiqqa o'tadi, «<usta> ga remont puli berish vaqti keldi» eslatmasi keladi.
 */
export function MasterPayForm({ vehicles, payees, problems }: { vehicles: { id: string; plate: string }[]; payees: string[]; problems: readonly string[] }) {
  const [state, action, pending] = useActionState(createMasterPayAction, undefined);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
      <Field label="Transport"><Select name="vehicleId" defaultValue="" required><option value="" disabled>Tanlang</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}</Select></Field>
      <Field label="Turi"><Select name="problem" defaultValue={problems[0]} required>{problems.map((p) => <option key={p} value={p}>{p}</option>)}</Select></Field>
      <Field label="Usta ismi">
        <Input name="payee" list="usta-list" placeholder="Masalan: Akmal usta" required minLength={2} />
        <datalist id="usta-list">{payees.map((p) => <option key={p} value={p} />)}</datalist>
      </Field>
      <Field label="Summa, so'm"><Input name="amount" type="number" min="1000" step="1000" required className="text-right tabular" /></Field>
      <Field label="Izoh" className="lg:col-span-2"><Input name="note" placeholder="Nima qilindi" maxLength={300} /></Field>
      <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-6">
        <Button name="mode" value="now" disabled={pending}><HandCoins size={15} /> Joyida berish</Button>
        <span className="mx-1 text-sm text-slate-400">yoki</span>
        <Input name="days" type="number" min="1" max="365" placeholder="Necha kun" className="w-28 text-right tabular" aria-label="Necha kunda berish" />
        <Button name="mode" value="later" variant="secondary" disabled={pending}><Clock size={15} /> N kunda berish</Button>
        <div className="basis-full"><FormError error={state?.error} />{state?.ok && <FormSuccess text={state.note ?? "Yuborildi — ish boshqaruvchi tasdig'ini kutmoqda"} />}</div>
      </div>
    </form>
  );
}

type Opt = { id: string; label: string };

/** Tahrir oynasi ro'yxatlari — jadvalda bir marta beriladi (har qatorga takrorlanmasin). */
type EntryEditOptions = { drivers: Opt[]; vehicles: Opt[] };
const EntryEditCtx = createContext<EntryEditOptions | null>(null);
export function EntryEditProvider({ options, children }: { options: EntryEditOptions; children: React.ReactNode }) {
  return <EntryEditCtx.Provider value={options}>{children}</EntryEditCtx.Provider>;
}

export type EntryEditEntry = {
  id: string; when: string; date: string; driverId: string | null; driver: string | null; vehicleId: string | null; plate: string | null;
  trips: number; km: number | null; pay: number; payType: string | null; revenue: number; note: string; approved: boolean;
};

/**
 * «Qo'lda yozuvlar» qatoridagi qalam: sana, haydovchi, transport, ish, haq, kirim va izohni tuzatish. Qoidalar —
 * `lib/logistics-entry.ts` → `updateLogisticsEntry` (kassaga o'tgan naqd / yopilgan oy rad, tasdiqlangan haq o'zgarsa — qayta tasdiq).
 */
export function EntryEditButton({ entry }: { entry: EntryEditEntry }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <IconButton type="button" icon={Pencil} label="Tahrirlash" onClick={() => setOpen(true)} className="h-7 w-7" />
      {open && <EntryEditDialog entry={entry} onClose={close} />}
    </>
  );
}

function EntryEditDialog({ entry, onClose }: { entry: EntryEditEntry; onClose: () => void }) {
  const o = useContext(EntryEditCtx) ?? { drivers: [], vehicles: [] };
  const [state, action, pending] = useActionState(updateEntryAction.bind(null, entry.id), undefined);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { router.refresh(); onClose(); } }, [state, onClose, router]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Ro'yxatda yo'q (ko'chadan, faol emas) haydovchi va transport ham tanlovda tursin
  const drivers = entry.driverId && !o.drivers.some((d) => d.id === entry.driverId) ? [{ id: entry.driverId, label: entry.driver ?? "—" }, ...o.drivers] : o.drivers;
  const vehicles = entry.vehicleId && !o.vehicles.some((v) => v.id === entry.vehicleId) ? [{ id: entry.vehicleId, label: entry.plate ?? "—" }, ...o.vehicles] : o.vehicles;

  return createPortal((
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" onMouseDown={onClose}>
      <form role="dialog" aria-label="Qo'lda yozuvni tahrirlash" onMouseDown={(e) => e.stopPropagation()}
        // `<form action>` xato bilan qaytganda maydonlarni tozalaydi — onSubmit + startTransition
        onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }}
        className="w-full max-w-2xl space-y-4 rounded-(--radius-card) border border-slate-200 bg-white p-5 shadow-(--shadow-pop)">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold tracking-tight">{entry.when} — tahrirlash</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-900" aria-label="Yopish"><X size={18} /></button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 [&>*]:min-w-0">
          <Field label="Sana *"><Input name="date" type="date" defaultValue={entry.date} max={today()} required /></Field>
          <Field label="Haydovchi">
            <Select name="driverId" defaultValue={entry.driverId ?? ""}><option value="">—</option>{drivers.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</Select>
          </Field>
          <Field label="Transport">
            <Select name="vehicleId" defaultValue={entry.vehicleId ?? ""}><option value="">—</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</Select>
          </Field>
          <Field label="Reys soni"><Input name="trips" type="number" min="0" max="1000" step="1" defaultValue={entry.trips || ""} className="text-right tabular" /></Field>
          <Field label="Km"><Input name="km" type="number" min="0" step="1" defaultValue={entry.km ?? ""} className="text-right tabular" /></Field>
          <div className="hidden sm:block" />
          <Field label="Haydovchi haqi, so'm"><Input name="payAmount" type="number" min="0" step="1000" defaultValue={entry.pay || ""} className="text-right tabular" /></Field>
          <Field label="To'lov turi">
            <Select name="payType" defaultValue={entry.payType ?? ""}><option value="">—</option><option value="PAYROLL">Oylik</option><option value="CASH">Naqd</option></Select>
          </Field>
          <Field label="Kirim, so'm"><Input name="revenue" type="number" min="0" step="1000" defaultValue={entry.revenue || ""} className="text-right tabular" /></Field>
          <Field label="Izoh *" className="sm:col-span-3"><Input name="note" defaultValue={entry.note} required minLength={3} maxLength={300} /></Field>
        </div>
        <p className="text-xs text-slate-500">
          {entry.approved ? "Haq tasdiqlangan: summa, to'lov turi, haydovchi yoki oy o'zgarsa — ish boshqaruvchi qayta tasdiqlaydi. " : ""}
          Avvalgi qiymatlar jurnalda (AuditLog) saqlanadi.
        </p>
        <FormError error={state?.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Yopish</Button>
          <Button disabled={pending}><Pencil size={15} /> {pending ? "Saqlanmoqda…" : "Saqlash"}</Button>
        </div>
      </form>
    </div>
  ), document.body);
}
