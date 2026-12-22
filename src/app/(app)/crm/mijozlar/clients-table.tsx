"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { FileSpreadsheet, ListTodo, UserCog, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { ClientAvatar } from "../client-avatar";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/phone";
import { CRM_STATUSES, STATUS_COLOR, STATUS_LABEL } from "@/lib/crm/labels";
import type { CrmClientStatus } from "@/generated/prisma";
import { downloadXlsx, useExcelAccess } from "@/components/excel-export";
import { bulkClientsAction } from "./actions";
import { bulkTaskAction } from "../bulk-actions";
import { BulkTaskDialog } from "../bulk-ui";

export type TableRow = {
  id: string; name: string; phone: string | null; status: CrmClientStatus; inCrm: boolean;
  owner: string | null; source: string | null; region: string | null; next: string | null; blocked?: boolean;
};

const dmy = (iso: string | null) => (iso ? iso.split("-").reverse().join(".") : "");

/**
 * Mijozlar ro'yxati (amoCRM kabi): har qatorda belgilash; belgilansa sarlavha qatori amallar paneliga aylanadi —
 * mas'ulni / holatni almashtirish (menejer), tanlanganlarni Excel'ga yuklab olish.
 */
export function ClientsTable({ rows, manager, users, notCrmLabel, canTask = false, myId = "" }: {
  rows: TableRow[]; manager: boolean; users: { id: string; label: string }[]; notCrmLabel: string; canTask?: boolean; myId?: string;
}) {
  const canExcel = useExcelAccess();
  const [taskOpen, setTaskOpen] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const all = rows.length > 0 && sel.size === rows.length;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const run = (op: { ownerId?: string | null; status?: string }) => start(async () => {
    const r = await bulkClientsAction([...sel], op);
    setMsg(r?.error ? { ok: false, text: r.error } : { ok: true, text: r?.note ?? "Saqlandi" });
    if (!r?.error) setSel(new Set());
    setTimeout(() => setMsg(null), 6000);
  });
  const exportXlsx = () => {
    const pick = rows.filter((r) => sel.has(r.id));
    void downloadXlsx(`Mijozlar ${pick.length} ta`, [{
      name: "Mijozlar",
      rows: [["Nomi", "Telefon", "Holat", "Mas'ul", "Manba", "Lokatsiya", "Keyingi aloqa"],
        ...pick.map((r) => [r.name, r.phone ? formatPhone(r.phone) : "", r.inCrm ? STATUS_LABEL[r.status] : "", r.owner ?? "", r.source ?? "", r.region ?? "", dmy(r.next)])],
    }]);
  };
  const sel_ = "h-9 rounded-lg border border-slate-200 bg-white px-2 text-[13px] text-slate-700 outline-none focus:border-slate-400";

  return (
    <div>
      {/* Sarlavha: oddiy holatda ustun nomlari, belgilanganda — amallar */}
      <div className={cn("flex min-h-12 items-center gap-3 border-b px-4 py-2", sel.size ? "border-blue-200 bg-blue-50/60" : "border-slate-100")}>
        <input type="checkbox" aria-label="Hammasini belgilash" checked={all} ref={(el) => { if (el) el.indeterminate = sel.size > 0 && !all; }}
          onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} className="h-4 w-4 shrink-0 accent-slate-900" />
        {sel.size === 0 ? (
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400 md:grid-cols-[minmax(0,2fr)_9rem_8rem_minmax(0,1fr)_7rem]">
            <span>Nomi</span><span className="hidden md:block">Telefon</span><span>Holat</span><span className="hidden md:block">Mas&apos;ul</span><span className="hidden md:block">Keyingi aloqa</span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px]">
            <span className="font-semibold text-slate-900">{sel.size} ta tanlandi</span>
            {canTask && (
              <button type="button" onClick={() => setTaskOpen(true)} disabled={pending}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 font-medium text-white hover:bg-slate-800">
                <ListTodo size={15} /> Vazifa qo&apos;yish
              </button>
            )}
            {manager && (
              <>
                <label className="inline-flex items-center gap-1.5 text-slate-600"><UserCog size={15} />
                  <select className={sel_} value="" disabled={pending} aria-label="Mas'ulni almashtirish"
                    onChange={(e) => { if (e.target.value) run({ ownerId: e.target.value === "-" ? null : e.target.value }); }}>
                    <option value="">Mas&apos;ulni almashtirish…</option>
                    <option value="-">— mas&apos;ulsiz</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
                  </select>
                </label>
                <select className={sel_} value="" disabled={pending} aria-label="Holatni almashtirish"
                  onChange={(e) => { if (e.target.value) run({ status: e.target.value }); }}>
                  <option value="">Holatni almashtirish…</option>
                  {CRM_STATUSES.map((st) => <option key={st} value={st}>{STATUS_LABEL[st]}</option>)}
                </select>
              </>
            )}
            {canExcel && <button type="button" onClick={exportXlsx} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 font-medium text-slate-700 hover:bg-slate-50">
              <FileSpreadsheet size={15} /> Excel
            </button>}
            <button type="button" onClick={() => setSel(new Set())} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 font-medium text-slate-500 hover:bg-white">
              <X size={15} /> Bekor qilish
            </button>
            {pending && <span className="text-slate-500">Saqlanmoqda…</span>}
          </div>
        )}
      </div>
      {taskOpen && (
        <BulkTaskDialog count={sel.size} manager={manager} users={users} myId={myId} onClose={() => setTaskOpen(false)}
          onSave={async (input) => {
            const r = await bulkTaskAction({ customerIds: [...sel] }, input);
            if (!r?.error) { setMsg({ ok: true, text: r?.note ?? "Saqlandi" }); setSel(new Set()); setTimeout(() => setMsg(null), 6000); }
            return r;
          }} />
      )}
      {msg && <div role="status" className={cn("border-b px-4 py-2 text-[13px]", msg.ok ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-red-100 bg-red-50 text-red-700")}>{msg.text}</div>}

      <ul className="divide-y divide-slate-100">
        {rows.map((c) => {
          const on = sel.has(c.id);
          return (
            <li key={c.id} className={cn("flex items-center gap-3 px-4 transition", on ? "bg-blue-50/50" : "hover:bg-slate-50")}>
              <input type="checkbox" aria-label={`Belgilash: ${c.name}`} checked={on} onChange={() => toggle(c.id)} className="h-4 w-4 shrink-0 accent-slate-900" />
              <Link href={`/crm/mijozlar/${c.id}`} prefetch={false} className="grid min-h-14 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 md:grid-cols-[minmax(0,2fr)_9rem_8rem_minmax(0,1fr)_7rem]">
                <span className="flex min-w-0 items-center gap-3">
                  <ClientAvatar className="hidden sm:flex" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900">{c.name}</span>
                    <span className="block truncate text-[12px] text-slate-500">
                      {[c.region, c.source].filter(Boolean).join(" · ") || (c.phone ? formatPhone(c.phone) : "—")}
                      {!c.inCrm && <span className="ml-1 text-slate-400">· {notCrmLabel}</span>}
                    </span>
                  </span>
                </span>
                <span className="hidden truncate text-[13px] tabular text-slate-700 md:block">{c.phone ? formatPhone(c.phone) : "—"}</span>
                <span>{c.blocked ? <Badge color="red">Blokda</Badge> : c.inCrm ? <Badge color={STATUS_COLOR[c.status]}>{STATUS_LABEL[c.status]}</Badge> : null}</span>
                <span className="hidden truncate text-[13px] text-slate-600 md:block">{c.owner ?? "—"}</span>
                <span className="hidden text-[13px] tabular text-slate-600 md:block">{dmy(c.next) || "—"}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
