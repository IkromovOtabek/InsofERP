"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, ArrowRightLeft, LoaderCircle, X } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { loadTransferForm, loadTxForm } from "../cashflow/form-data";
import { TransferForm } from "../cashflow/transfer-form";
import { TxForm } from "../cashflow/tx-form";

type TxData = Awaited<ReturnType<typeof loadTxForm>>;
type TransferData = Awaited<ReturnType<typeof loadTransferForm>>;
type Win = "tx" | "transfer";

/**
 * Kassa / bank sarlavhasidagi «Kirim / Chiqim» va «Perekit» — forma oynada ochiladi. Ro'yxatlar tugma bosilganda yuklanadi.
 * Saqlangach oyna ochiq qoladi (ketma-ket kiritish uchun), orqadagi matritsa va jurnal yangilanadi.
 */
export function CashActions({ canCreate, canTransfer }: { canCreate: boolean; canTransfer: boolean }) {
  const [win, setWin] = useState<Win | null>(null);
  const [tx, setTx] = useState<TxData | null>(null);
  const [transfer, setTransfer] = useState<TransferData | null>(null);
  const [error, setError] = useState("");
  const close = useCallback(() => setWin(null), []);

  const open = async (w: Win) => {
    setWin(w); setError(""); setTx(null); setTransfer(null);
    try {
      if (w === "tx") setTx(await loadTxForm()); else setTransfer(await loadTransferForm());
    } catch { setError("Forma ochilmadi. Oynani yopib, qayta urinib ko'ring."); }
  };

  const loading = <p className="flex items-center gap-2 py-10 text-sm text-slate-500"><LoaderCircle size={16} className="animate-spin" /> Yuklanmoqda…</p>;
  return (
    <>
      {canCreate && <Button type="button" onClick={() => open("tx")}><ArrowLeftRight size={15} /> Kirim / Chiqim</Button>}
      {canTransfer && <Button type="button" variant="secondary" onClick={() => open("transfer")}><ArrowRightLeft size={15} /> Perekit</Button>}
      {win && (
        <Modal title={win === "tx" ? "Yangi kirim / chiqim" : "Perekit — o'z hisoblararo o'tkazma"} onClose={close}>
          {error ? <FormError error={error} />
            : win === "tx" ? (tx ? <TxForm {...tx} /> : loading)
            : !transfer ? loading
            : transfer.accounts.length < 2 ? <p className="text-sm text-slate-500">O&apos;tkazma uchun kamida ikkita faol hisob kerak (Sozlamalar → Kassa / hisoblar).</p>
            : <TransferForm {...transfer} />}
        </Modal>
      )}
    </>
  );
}

/** Tashqariga bosilganda yopilmaydi — yarim to'ldirilgan forma tasodifan yo'qolmasin; «×» yoki Esc bilan yopiladi. */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const id = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ustida «+» / «i» oynasi ochiq bo'lsa — Esc faqat o'shani yopadi
      if (e.key === "Escape" && document.querySelectorAll('[role="dialog"]').length < 2) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal((
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:py-10">
      <div role="dialog" aria-modal="true" aria-labelledby={id} className="w-full max-w-4xl rounded-(--radius-card) border border-slate-200 bg-white p-5 shadow-(--shadow-pop)">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id={id} className="text-lg font-semibold tracking-tight text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Yopish" className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-900"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  ), document.body);
}
