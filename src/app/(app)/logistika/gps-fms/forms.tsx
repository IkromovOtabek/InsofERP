"use client";

import { useState, useTransition } from "react";
import { Check, Copy, RefreshCw, Send, Unlink } from "lucide-react";
import { Button, Select } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import type { ActionState } from "@/lib/action";
import { disconnectFmsAccount, linkFmsDevice, renewFmsInvite, syncFmsNow } from "./actions";

function useAct() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<ActionState>(undefined);
  const run = (fn: () => Promise<ActionState>) => start(async () => setMsg(await fn()));
  return { pending, msg, run };
}

function Msg({ s }: { s: ActionState }) {
  if (!s) return null;
  if (s.error) return <span className="text-xs text-red-600">{s.error}</span>;
  return s.note ? <span className="text-xs text-emerald-700">{s.note}</span> : null;
}

/** Taklif havolasi: nusxalash, Telegramda yuborish, yangilash. */
export function InviteLink({ url, canEdit }: { url: string; canEdit: boolean }) {
  const [copied, setCopied] = useState(false);
  const { pending, msg, run } = useAct();
  const text = "FMS GPS qurilmangizni Insof ERP logistikasiga ulang: havolani oching va FMS API kalitingizni kiriting";
  const tg = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-800">{url}</code>
        <Button type="button" variant="secondary" onClick={() => { void navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? "Nusxalandi" : "Nusxalash"}
        </Button>
        <a href={tg} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#229ed9] px-4 text-sm font-semibold text-white hover:opacity-90">
          <Send className="size-4" />Telegramda yuborish
        </a>
      </div>
      {canEdit && (
        <div className="flex items-center gap-3">
          <Button type="button" variant="ghost" size="sm" disabled={pending}
            onClick={() => { if (confirm("Yangi havola yaratilsinmi? Eski havola ishlamay qoladi (ulangan hisoblar qoladi).")) run(renewFmsInvite); }}>
            <RefreshCw className="size-4" />Havolani yangilash
          </Button>
          <Msg s={msg} />
        </div>
      )}
    </div>
  );
}

export function AccountActions({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { pending, msg, run } = useAct();
  if (!canEdit) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <Msg s={msg} />
      <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => run(() => syncFmsNow(id))}>
        <RefreshCw className={pending ? "size-4 animate-spin" : "size-4"} />Yangilash
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={pending}
        onClick={() => { if (confirm("Hisob uzilsinmi? Uning qurilmalari xaritadan tushadi.")) run(() => disconnectFmsAccount(id)); }}>
        <Unlink className="size-4" />Uzish
      </Button>
    </div>
  );
}

/** Qurilma → transport tanlovi. */
export function DeviceVehicle({ imei, vehicleId, vehicles, canEdit }: { imei: string; vehicleId: string | null; vehicles: { id: string; plate: string }[]; canEdit: boolean }) {
  const { pending, msg, run } = useAct();
  if (!canEdit) return <span><PlateNo plate={vehicles.find((v) => v.id === vehicleId)?.plate ?? "—"} /></span>;
  return (
    <div className="flex items-center gap-2">
      <Select className="h-9 w-44" defaultValue={vehicleId ?? ""} disabled={pending} onChange={(e) => run(() => linkFmsDevice(imei, e.target.value))}>
        <option value="">— bog'lanmagan —</option>
        {vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}
      </Select>
      {msg?.error && <Msg s={msg} />}
    </div>
  );
}
