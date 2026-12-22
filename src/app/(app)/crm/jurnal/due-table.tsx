"use client";

import { useState } from "react";
import Link from "next/link";
import { FileSpreadsheet, ListTodo, MessageCircle, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { cn } from "@/lib/utils";
import { downloadXlsx, useExcelAccess } from "@/components/excel-export";
import { STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import type { CrmClientStatus } from "@/generated/prisma";
import { CallButton } from "../call-button";
import { ClientAvatar } from "../client-avatar";
import { bulkTaskAction } from "../bulk-actions";
import { BulkTaskDialog } from "../bulk-ui";

export type DueRow = {
  id: string; name: string; status: CrmClientStatus; phoneFmt: string | null; owner: string | null; tel: string | null;
  due: string; dueTone: "red" | "blue" | "slate"; last: string | null;
};

/**
 * «Aloqa qilish kerak» jadvali (amoCRM ro'yxati kabi): chap tomonda belgilash; belgilansa sarlavha qatori amallar
 * paneliga aylanadi — vazifa qo'yish, Excel'ga yuklab olish.
 */
export function DueTable({ rows, pbx, canWrite, canTask, manager, users, myId }: {
  rows: DueRow[]; pbx: boolean; canWrite: boolean; canTask: boolean; manager: boolean; users: { id: string; label: string }[]; myId: string;
}) {
  const canExcel = useExcelAccess();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [taskOpen, setTaskOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const all = rows.length > 0 && sel.size === rows.length;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const exportXlsx = () => {
    const pick = rows.filter((r) => sel.has(r.id));
    void downloadXlsx(`Aloqa qilish kerak ${pick.length} ta`, [{
      name: "Aloqa qilish kerak",
      rows: [["Mijoz", "Telefon", "Holat", "Mas'ul", "Muddat", "Oxirgi aloqa"], ...pick.map((r) => [r.name, r.phoneFmt ?? "", STATUS_LABEL[r.status], r.owner ?? "", r.due, r.last ?? ""])],
    }]);
  };
  const btn = "inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 font-medium";
  const grid = "grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 xl:grid-cols-[minmax(0,2fr)_9.5rem_minmax(0,1fr)_10rem_minmax(0,2fr)_6rem]";

  return (
    <div>
      <div className={cn("flex min-h-12 items-center gap-3 border-b px-4 py-2", sel.size ? "border-blue-200 bg-blue-50/60" : "border-slate-100")}>
        <input type="checkbox" aria-label="Hammasini belgilash" checked={all} ref={(el) => { if (el) el.indeterminate = sel.size > 0 && !all; }}
          onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} className="h-4 w-4 shrink-0 accent-slate-900" />
        {sel.size === 0 ? (
          <div className={cn(grid, "text-[11px] font-semibold uppercase tracking-wide text-slate-400")}>
            <span className="pl-12">Mijoz</span><span className="hidden xl:block">Telefon</span><span className="hidden xl:block">Mas&apos;ul</span><span className="hidden xl:block">Muddat</span><span className="hidden xl:block">Oxirgi aloqa</span><span className="text-right">Amal</span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px]">
            <span className="font-semibold text-slate-900">{sel.size} ta tanlandi</span>
            {canTask && <button type="button" onClick={() => setTaskOpen(true)} className={cn(btn, "bg-slate-900 text-white hover:bg-slate-800")}><ListTodo size={15} /> Vazifa qo&apos;yish</button>}
            {canExcel && <button type="button" onClick={exportXlsx} className={cn(btn, "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50")}><FileSpreadsheet size={15} /> Excel</button>}
            <button type="button" onClick={() => setSel(new Set())} className={cn(btn, "ml-auto text-slate-500 hover:text-slate-800")}><X size={15} /> Bekor</button>
          </div>
        )}
      </div>
      {taskOpen && (
        <BulkTaskDialog count={sel.size} manager={manager} users={users} myId={myId} onClose={() => setTaskOpen(false)}
          onSave={async (input) => {
            const r = await bulkTaskAction({ customerIds: [...sel] }, input);
            if (!r?.error) { setMsg(r?.note ?? "Saqlandi"); setSel(new Set()); setTimeout(() => setMsg(null), 6000); }
            return r;
          }} />
      )}
      {msg && <div role="status" className="border-b border-emerald-100 bg-emerald-50 px-4 py-2 text-[13px] text-emerald-800">{msg}</div>}

      <ul className="divide-y divide-slate-100">
        {rows.map((r) => {
          const on = sel.has(r.id);
          return (
            <li key={r.id} className={cn("flex items-center gap-3 px-4 py-2.5", on && "bg-blue-50/40")}>
              <input type="checkbox" aria-label={`Belgilash: ${r.name}`} checked={on} onChange={() => toggle(r.id)} className="h-4 w-4 shrink-0 accent-slate-900" />
              <div className={grid}>
                <Link href={`/crm/mijozlar/${r.id}`} prefetch={false} className="flex min-w-0 items-center gap-3 hover:underline">
                  <ClientAvatar />
                  <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate font-medium text-slate-900">{r.name}</span>
                    <span className="shrink-0"><Badge color={STATUS_COLOR[r.status]}>{STATUS_LABEL[r.status]}</Badge></span>
                  </span>
                  <span className="block truncate text-[12px] text-slate-500 xl:hidden">{[r.phoneFmt, r.owner, r.due].filter(Boolean).join(" · ")}</span>
                  </span>
                </Link>
                <span className="hidden truncate text-[13px] tabular text-slate-600 xl:block">{r.phoneFmt ?? "—"}</span>
                <span className="hidden truncate text-[13px] text-slate-600 xl:block">{r.owner ?? "—"}</span>
                <span className={cn("hidden truncate text-[13px] font-medium xl:block", r.dueTone === "red" ? "text-red-600" : r.dueTone === "blue" ? "text-blue-700" : "text-slate-700")}>{r.due}</span>
                <span className="hidden truncate text-[13px] text-slate-500 xl:block" title={r.last ?? undefined}>{r.last ?? "—"}</span>
                <div className="flex shrink-0 items-center justify-end gap-1.5">
                  {canWrite && (
                    <Link href={`/crm/mijozlar/${r.id}/aloqa?back=bugun`} prefetch={false} aria-label={`Aloqa yozish: ${r.name}`} title="Aloqa yozish"
                      className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50">
                      <MessageCircle size={16} />
                    </Link>
                  )}
                  <CallButton customerId={r.id} tel={r.tel} pbx={pbx && !!r.tel} variant="round" label={`Qo'ng'iroq: ${r.name}`} />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
