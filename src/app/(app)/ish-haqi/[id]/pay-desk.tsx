"use client";

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Ban, HandCoins, Loader2 } from "lucide-react";
import { money } from "@/lib/format";
import { Field, FormError, FormSuccess, Select } from "@/components/ui";
import { ConfirmButton } from "../../payments/confirm-button";
import { payLineAction, refuseLinesAction } from "../actions";
import type { PayAccount } from "../forms";

/**
 * Kassir stoli: vedomost jadvali ustida kassa (va plastik uchun bank) tanlanadi, har to'lanmagan qatorda «Berdim» —
 * pul xodimga berilib, imzo varag'iga qo'l qo'yilgach bosiladi. Har bosish — shu xodimga alohida «Ish haqi» chiqimi.
 */
const NO_CASH = "__kassasiz";
type Desk = { runId: string; cash: string; bank: string; setMsg: (m: { error?: string; ok?: string } | null) => void };
const Ctx = createContext<Desk | null>(null);

export function PayDesk({ runId, accounts, needBank, allowNoCash = false, children }: { runId: string; accounts: PayAccount[]; needBank: boolean; allowNoCash?: boolean; children: ReactNode }) {
  const [cash, setCash] = useState(accounts.find((a) => a.type === "CASH")?.id ?? accounts[0]?.id ?? "");
  const [bank, setBank] = useState(accounts.find((a) => a.type === "BANK")?.id ?? "");
  const [msg, setMsg] = useState<{ error?: string; ok?: string } | null>(null);
  const opt = (a: PayAccount) => <option key={a.id} value={a.id}>{a.name} · {a.type === "CASH" ? "naqd" : "bank"} · qoldiq {money(a.balance)}</option>;
  return (
    <Ctx.Provider value={{ runId, cash, bank, setMsg }}>
      <div className="space-y-2 px-5 pt-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="«Berdim» — qaysi kassadan"><Select value={cash} onChange={(e) => setCash(e.target.value)}>{accounts.map(opt)}{allowNoCash && <option value={NO_CASH}>Kassasiz — pul oldin berilgan (chiqim yozilmaydi)</option>}</Select></Field>
          {needBank && cash !== NO_CASH && (
            <Field label="Plastik qismi — qaysi hisobdan">
              <Select value={bank} onChange={(e) => setBank(e.target.value)}><option value="">— bank hisobi —</option>{accounts.map(opt)}</Select>
            </Field>
          )}
        </div>
        <p className="text-xs text-slate-500">Pulni xodimga bering, imzo varag&apos;iga qo&apos;l qo&apos;ydiring, keyin qatordagi «Berdim» ni bosing.</p>
        <FormError error={msg?.error} />
        <FormSuccess text={msg?.ok} />
      </div>
      {children}
    </Ctx.Provider>
  );
}

export function PayRowButton({ lineId, fullName, net, final }: { lineId: string; fullName: string; net: number; final: boolean }) {
  const d = useContext(Ctx);
  const router = useRouter();
  const [busy, start] = useTransition();
  if (!d) return null;
  const click = () => {
    const noCash = d.cash === NO_CASH;
    if (!confirm(`${fullName} — ${money(net)} berildimi?\n\n${noCash ? "Kassasiz: kassadan chiqim yozilmaydi, faqat «berildi» belgilanadi." : "Kassadan «Ish haqi» chiqimi yoziladi"} va xodimga xabar boradi.`)) return;
    start(async () => {
      let r: { error?: string; note?: string } | undefined;
      try { r = await payLineAction(d.runId, lineId, noCash ? "" : d.cash, noCash ? null : d.bank || null, noCash); } catch { r = { error: "Bajarilmadi — internet yoki sessiyani tekshiring" }; }
      if (r?.error) d.setMsg({ error: r.error });
      else { d.setMsg({ ok: `${fullName}: ${r?.note ?? "berildi"}` }); router.refresh(); }
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
    <button type="button" onClick={click} disabled={busy}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60">
      {busy ? <Loader2 size={13} className="animate-spin" /> : <HandCoins size={13} />} Berdim
    </button>
    <ConfirmButton action={(why) => refuseLinesAction(d.runId, [lineId], why)} label={<><Ban size={13} /> Berilmadi</>} reason="required" okText="Belgilandi"
      question={`${fullName} pulni olmadi — kassaga yozilmaydi, ${final ? "summa keyingi oy yakuniga qo'shiladi" : "oy yakunida ushlanmaydi"}. Sababi?`}
      className="h-7 gap-1 rounded-md border border-slate-300 bg-white px-2 py-0 text-xs text-slate-700 hover:bg-slate-50" />
    </div>
  );
}
