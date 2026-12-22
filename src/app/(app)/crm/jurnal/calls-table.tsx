"use client";

import { useState } from "react";
import Link from "next/link";
import { FileSpreadsheet, ListTodo, MessageCircle, PhoneIncoming, PhoneMissed, PhoneOutgoing, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { downloadXlsx, useExcelAccess } from "@/components/excel-export";
import { CallButton } from "../call-button";
import { CallNumber } from "../callcenter/ui";
import { ClientAvatar } from "../client-avatar";
import { bulkTaskAction } from "../bulk-actions";
import { BulkTaskDialog } from "../bulk-ui";

export type CallRow = {
  id: string; time: string; direction: string; bad: boolean; title: string; phone: string | null; phoneFmt: string | null;
  user: string | null; outcome: string; customerId: string | null; customerName: string | null; tel: string | null; needContact: boolean;
};

/**
 * Jurnal qo'ng'iroqlari jadvali (amoCRM ro'yxati kabi): har qatorda belgilash; belgilansa sarlavha qatori amallar paneliga
 * aylanadi — tanlangan mijozlarga vazifa qo'yish, Excel'ga yuklab olish.
 */
export function CallsTable({ rows, pbx, canWrite, canTask, manager, users, myId }: {
  rows: CallRow[]; pbx: boolean; canWrite: boolean; canTask: boolean; manager: boolean; users: { id: string; label: string }[]; myId: string;
}) {
  const canExcel = useExcelAccess();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [taskOpen, setTaskOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const all = rows.length > 0 && sel.size === rows.length;
  const picked = rows.filter((r) => sel.has(r.id));
  const customerIds = [...new Set(picked.map((r) => r.customerId).filter((x): x is string => !!x))];
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const flash = (ok: boolean, text: string) => { setMsg({ ok, text }); setTimeout(() => setMsg(null), 6000); };

  const exportXlsx = () => {
    void downloadXlsx(`Qo'ng'iroqlar ${picked.length} ta`, [{
      name: "Qo'ng'iroqlar",
      rows: [["Vaqt", "Yo'nalish", "Mijoz", "Telefon", "Xodim", "Natija"],
        ...picked.map((r) => [r.time, r.direction === "OUT" ? "Chiquvchi" : r.direction === "MISSED" ? "O'tkazib yuborilgan" : "Kiruvchi", r.customerName ?? "", r.phoneFmt ?? "", r.user ?? "", r.outcome])],
    }]);
  };
  const btn = "inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 font-medium";

  return (
    <div>
      {/* Sarlavha: oddiy holatda ustun nomlari, belgilanganda — amallar */}
      <div className={cn("flex min-h-12 items-center gap-3 border-b px-4 py-2", sel.size ? "border-blue-200 bg-blue-50/60" : "border-slate-100")}>
        <input type="checkbox" aria-label="Hammasini belgilash" checked={all} ref={(el) => { if (el) el.indeterminate = sel.size > 0 && !all; }}
          onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} className="h-4 w-4 shrink-0 accent-slate-900" />
        {sel.size === 0 ? (
          <div className="grid min-w-0 flex-1 grid-cols-[3rem_minmax(0,1fr)_auto] gap-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400 xl:grid-cols-[3rem_minmax(0,2fr)_9.5rem_minmax(0,1fr)_8rem_6.5rem]">
            <span>Vaqt</span><span className="pl-12">Nomi</span><span className="hidden xl:block">Telefon</span><span className="hidden xl:block">Xodim</span><span className="hidden xl:block">Natija</span><span className="text-right">Amal</span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px]">
            <span className="font-semibold text-slate-900">{sel.size} ta tanlandi</span>
            {canTask && (
              <button type="button" onClick={() => customerIds.length ? setTaskOpen(true) : flash(false, "Tanlanganlar orasida saqlangan mijoz yo'q")}
                className={cn(btn, "bg-slate-900 text-white hover:bg-slate-800")}>
                <ListTodo size={15} /> Vazifa qo&apos;yish{customerIds.length ? ` · ${customerIds.length}` : ""}
              </button>
            )}
            {canExcel && <button type="button" onClick={exportXlsx} className={cn(btn, "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50")}>
              <FileSpreadsheet size={15} /> Excel
            </button>}
            <button type="button" onClick={() => setSel(new Set())} className={cn(btn, "ml-auto text-slate-500 hover:text-slate-800")}>
              <X size={15} /> Bekor
            </button>
          </div>
        )}
      </div>
      {taskOpen && (
        <BulkTaskDialog count={customerIds.length} manager={manager} users={users} myId={myId} onClose={() => setTaskOpen(false)}
          onSave={async (input) => {
            const r = await bulkTaskAction({ customerIds }, input);
            if (!r?.error) { flash(true, r?.note ?? "Saqlandi"); setSel(new Set()); }
            return r;
          }} />
      )}
      {msg && <div role="status" className={cn("border-b px-4 py-2 text-[13px]", msg.ok ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-red-100 bg-red-50 text-red-700")}>{msg.text}</div>}

      <ul className="divide-y divide-slate-100">
        {rows.map((k) => {
          const Icon = k.direction === "MISSED" ? PhoneMissed : k.direction === "OUT" ? PhoneOutgoing : PhoneIncoming;
          const on = sel.has(k.id);
          return (
            <li key={k.id} className={cn("flex items-center gap-3 px-4 py-2.5", on && "bg-blue-50/40")}>
              <input type="checkbox" aria-label={`Belgilash: ${k.title}`} checked={on} onChange={() => toggle(k.id)} className="h-4 w-4 shrink-0 accent-slate-900" />
              <div className="grid min-w-0 flex-1 grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3 xl:grid-cols-[3rem_minmax(0,2fr)_9.5rem_minmax(0,1fr)_8rem_6.5rem]">
                <span className="text-[13px] font-semibold tabular text-slate-700">{k.time}</span>
                <Link href={`/crm/callcenter/${k.id}`} prefetch={false} className="flex min-w-0 items-center gap-2 hover:underline">
                  <ClientAvatar className="mr-1" />
                  <Icon size={16} className={cn("shrink-0", k.bad ? "text-red-500" : k.direction === "OUT" ? "text-blue-600" : "text-emerald-600")} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900">{k.title}</span>
                    <span className="block truncate text-[12px] text-slate-500 xl:hidden">{[k.customerName ? k.phoneFmt : null, k.user, k.outcome].filter(Boolean).join(" · ")}</span>
                  </span>
                </Link>
                <span className="hidden truncate text-[13px] tabular text-slate-600 xl:block">{k.phoneFmt ?? "—"}</span>
                <span className="hidden truncate text-[13px] text-slate-600 xl:block">{k.user ?? "—"}</span>
                <span className={cn("hidden truncate text-[13px] xl:block", k.bad ? "text-red-600" : "text-slate-600")}>{k.outcome}</span>
                <div className="flex shrink-0 items-center justify-end gap-1.5">
                  {canWrite && k.customerId && k.needContact && (
                    <Link href={`/crm/mijozlar/${k.customerId}/aloqa?back=bugun`} prefetch={false} aria-label={`Aloqa yozish: ${k.customerName}`} title="Aloqa yozish"
                      className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50">
                      <MessageCircle size={16} />
                    </Link>
                  )}
                  {k.phone && (k.customerId
                    ? <CallButton customerId={k.customerId} tel={k.tel} pbx={pbx} variant="round" label={`Qo'ng'iroq: ${k.customerName}`} />
                    : <CallNumber phone={k.phone} pbx={pbx} label="Qayta" />)}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
