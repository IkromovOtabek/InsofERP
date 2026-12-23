"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, CalendarClock, History, Layers, PackageCheck, Undo2, X } from "lucide-react";
import { Button, Callout, FormError, FormSuccess, Input, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { isoDate } from "@/lib/format";
import { cancelRestAction, closeRestAction, moveRestAction, orderRestInfoAction, setAutoCarryAction, shiftRestAction } from "@/app/(app)/orders/rest-actions";
import type { OrderRestInfo } from "@/lib/order-rest";

type Tab = "shift" | "move" | "cancel";
const ACTION_LABEL: Record<string, string> = { SHIFT: "Boshqa kunga", AUTO_SHIFT: "Avto ko'chirish", MOVE: "Boshqa zayavkaga", CANCEL: "Bekor qilindi" };
const REASONS = ["Mijoz olmadi", "Obyekt tayyor emas", "Ob-havo", "Ortiqcha buyurtma"];
const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);
const dmy = (d: string | null) => (d ? d.split("-").reverse().join(".") : "—");
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const plusDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDate(d); };

/**
 * «Qoldiq» tugmasi + oyna: zayavkaning TTN yozilmagan qismi bilan uch amal — boshqa kunga, boshqa zayavkaga, bekor qilish.
 * Istalgan vaqtda (TTN'dan keyin majburiy savol yo'q). Ma'lumot oyna ochilganda yuklanadi (`lib/order-rest.ts`).
 */
export function OrderRestButton({ orderId, restText, size = "md", className }: { orderId: string; restText: string; size?: "sm" | "md"; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" size={size} onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        className={cn("border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100", className)} title="Qoldiqni boshqa kunga, boshqa zayavkaga yoki bekor qilish">
        <Layers size={size === "sm" ? 14 : 16} /> Qoldiq: {restText}
      </Button>
      {open && <RestDialog orderId={orderId} onClose={() => setOpen(false)} />}
    </>
  );
}

function RestDialog({ orderId, onClose: onExit }: { orderId: string; onClose: () => void }) {
  const router = useRouter();
  // Sahifa oyna yopilganda yangilanadi: aks holda qoldiq tugagan zahoti tugma (va oyna) yo'qolib, natija xabari ko'rinmay qolardi
  const dirty = useRef(false);
  const onClose = useCallback(() => { onExit(); if (dirty.current) router.refresh(); }, [onExit, router]);
  const [info, setInfo] = useState<OrderRestInfo | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<Tab>("shift");
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [day, setDay] = useState(plusDays(1));
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();

  const load = useCallback(() => {
    void orderRestInfoAction(orderId).then((r) => {
      if ("error" in r) { setErr(r.error); return; }
      setInfo(r);
      setQtys(Object.fromEntries(r.items.filter((i) => i.rest > 0.0005).map((i) => [i.id, fmt(i.rest)])));
      setTab((t) => (r.can[t] ? t : r.can.shift ? "shift" : r.can.move ? "move" : "cancel"));
    }).catch(() => setErr("Ma'lumot yuklanmadi"));
  }, [orderId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = (fn: () => Promise<{ ok: true; note: string; gone?: boolean } | { error: string }>) => start(async () => {
    setErr(""); setNote("");
    const r = await fn();
    if ("error" in r) { setErr(r.error); return; }
    if (r.gone) { onExit(); if (window.location.pathname.includes(orderId)) router.push("/orders"); else router.refresh(); return; }
    dirty.current = true; setNote(r.note); setReason(""); load();
  });

  const rows = info?.items.filter((i) => i.rest > 0.0005) ?? [];
  const sameTargets = info?.targets.filter((t) => t.sameCustomer) ?? [];
  const otherTargets = info?.targets.filter((t) => !t.sameCustomer) ?? [];
  const tabs: { key: Tab; label: string; icon: typeof CalendarClock; can: boolean }[] = [
    { key: "shift", label: "Boshqa kunga", icon: CalendarClock, can: !!info?.can.shift },
    { key: "move", label: "Boshqa zayavkaga", icon: ArrowRightLeft, can: !!info?.can.move },
    { key: "cancel", label: "Bekor qilish / qaytarish", icon: Undo2, can: !!info?.can.cancel },
  ];

  return createPortal((
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" onMouseDown={onClose}>
      <div role="dialog" aria-label="Zayavka qoldig'i" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl space-y-4 rounded-(--radius-card) border border-slate-200 bg-white p-5 shadow-(--shadow-pop)">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Qoldiq{info ? ` — ${info.customerName}` : ""}</h2>
            {info && <div className="text-sm text-slate-500">yetkazish {dmy(info.deliveryDate)}{info.deliveryTime ? ` ${info.deliveryTime}` : ""}</div>}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Yopish"><X size={18} /></button>
        </div>

        {!info && !err && <div className="py-6 text-center text-sm text-slate-500">Yuklanmoqda…</div>}
        {info && (
          <>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr><th className="px-3 py-2 text-left">Mahsulot</th><th className="px-3 py-2 text-right">Zayavka</th><th className="px-3 py-2 text-right">Jo&apos;natildi</th><th className="px-3 py-2 text-right">Qoldiq</th>{tab !== "shift" && <th className="w-28 px-3 py-2 text-right">Miqdor</th>}</tr>
                </thead>
                <tbody>
                  {info.items.map((i) => (
                    <tr key={i.id} className={cn("border-t border-slate-100", i.rest <= 0.0005 && "text-slate-400")}>
                      <td className="px-3 py-2">{i.productName}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmt(i.qty)} {unitShort(i.unit)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmt(i.shipped)}</td>
                      <td className={cn("px-3 py-2 text-right font-semibold tabular-nums", i.rest > 0.0005 && "text-amber-700")}>{fmt(i.rest)}</td>
                      {tab !== "shift" && (
                        <td className="px-2 py-1">
                          {i.rest > 0.0005 && <Input inputMode="decimal" value={qtys[i.id] ?? ""} onChange={(e) => setQtys((p) => ({ ...p, [i.id]: e.target.value }))} className="h-8 text-right" aria-label={`${i.productName} miqdori`} />}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {!info.hasRest && <Callout tone="success" title="Qoldiq yo'q">Zayavkaning hamma miqdoriga TTN yozilgan.</Callout>}
            {info.zames && (
              <Callout tone="warning" title="Zames jo'natilganidan ko'p">
                Bu zayavkaga {fmt(info.zames.made)} m³ zames qilingan, jo&apos;natilgani {fmt(info.zames.shipped)} m³. Ortib qolgan beton bo&apos;lsa — Sklad&apos;da qaytgan beton sifatida yozing.
              </Callout>
            )}

            {info.hasRest && info.editable && (
              <>
                <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
                  {tabs.map((t) => (
                    <button key={t.key} type="button" disabled={!t.can} onClick={() => { setTab(t.key); setErr(""); }}
                      title={!t.can ? "Ruxsat yo'q" : undefined}
                      className={cn("inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
                        tab === t.key ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900")}>
                      <t.icon size={15} /> {t.label}
                    </button>
                  ))}
                </div>

                {tab === "shift" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input type="date" value={day} min={isoDate()} onChange={(e) => setDay(e.target.value)} className="w-44" aria-label="Yangi sana" />
                      <Button type="button" variant="ghost" size="sm" onClick={() => setDay(plusDays(1))}>Ertaga</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setDay(plusDays(2))}>Indinga</Button>
                    </div>
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Izoh (ixtiyoriy)" aria-label="Izoh" />
                    <p className="text-xs text-slate-500">Zayavka ({rows.map((r) => `${fmt(r.rest)} ${unitShort(r.unit)}`).join(" · ")}) shu kunga o&apos;tadi va TTN ro&apos;yxatida o&apos;sha kuni chiqadi. Kunlik limit tekshiriladi.</p>
                    <Button type="button" disabled={pending || !day} onClick={() => run(() => shiftRestAction(orderId, day, reason))}><CalendarClock size={16} /> {dmy(day)} ga ko&apos;chirish</Button>
                  </div>
                )}

                {tab === "move" && (
                  <div className="space-y-3">
                    <Select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Qaysi zayavkaga">
                      <option value="">— zayavkani tanlang —</option>
                      {sameTargets.length > 0 && <optgroup label={`Shu mijoz — ${info.customerName}`}>{sameTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</optgroup>}
                      {otherTargets.length > 0 && <optgroup label="Boshqa mijozlar">{otherTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</optgroup>}
                    </Select>
                    {target && !sameTargets.some((t) => t.id === target) && <p className="text-xs text-amber-700">Boshqa mijoz zayavkasi — narx shu zayavkadagidek o&apos;tadi, kerak bo&apos;lsa nishon zayavkani tahrirlang.</p>}
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Izoh (ixtiyoriy)" aria-label="Izoh" />
                    <p className="text-xs text-slate-500">Yuqoridagi «Miqdor» shu zayavkadan ayriladi va tanlangan zayavkaga qo&apos;shiladi (o&apos;sha mahsulot va narx bo&apos;lsa — qatoriga, bo&apos;lmasa yangi qator).</p>
                    <Button type="button" disabled={pending || !target} onClick={() => run(() => moveRestAction(orderId, target, qtys, reason))}><ArrowRightLeft size={16} /> O&apos;tkazish</Button>
                  </div>
                )}

                {tab === "cancel" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {REASONS.map((r) => (
                        <button key={r} type="button" onClick={() => setReason(r)} className={cn("rounded-full border px-3 py-1 text-xs", reason === r ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>{r}</button>
                      ))}
                    </div>
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sabab (majburiy)" aria-label="Sabab" />
                    {!info.shippedAny && <Callout tone="warning" title="Hali hech narsa jo&apos;natilmagan">Butun qoldiq tanlansa — zayavkaning o&apos;zi bekor qilinadi (tizimdan o&apos;chadi). Bir qismini kiritsangiz — faqat shu qism kamayadi.</Callout>}
                    <p className="text-xs text-slate-500">Zayavka summasi kamayadi, bron bo&apos;shaydi: tayyor dona mahsulot hovlida erkin qoldiq bo&apos;ladi, betonga xomashyo faqat zames paytida sarflanadi. Ortiqcha brigada topshirig&apos;i kamayadi.</p>
                    {info.shippedAny && <p className="text-xs text-slate-500">«Bekor qilib yopish» — berilmagan qismning hammasi bekor bo&apos;ladi va zayavka berilgan miqdorda yopiladi (yo&apos;ldagi reys bo&apos;lsa — u yetkazilgach o&apos;zi yopiladi).</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="danger" disabled={pending || reason.trim().length < 3}
                        onClick={() => { if (confirm(info.shippedAny ? "Qoldiq bekor qilinsinmi?" : "Hali hech narsa jo'natilmagan. Butun miqdor tanlangan bo'lsa, zayavka butunlay bekor qilinadi (rejadagi reyslari ham; zames betoni skladda qoladi). Davom etilsinmi?")) run(() => cancelRestAction(orderId, qtys, reason)); }}><Undo2 size={16} /> Qoldiqni bekor qilish</Button>
                      {info.shippedAny && (
                        <Button type="button" variant="secondary" disabled={pending || reason.trim().length < 3} title="Berilmagan qismi bekor qilinadi, zayavka berilgan miqdorda yopiladi"
                          onClick={() => { if (confirm(`Berilmagan ${info.restText} bekor qilinib, zayavka berilgan miqdorda yopilsinmi?`)) run(() => closeRestAction(orderId, reason)); }}><PackageCheck size={16} /> Qoldiqni bekor qilib yopish</Button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {info.can.auto && (
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <input type="checkbox" checked={info.autoCarry} disabled={pending}
                  onChange={(e) => { const on = e.target.checked; run(() => setAutoCarryAction(info.customerId, on)); }} />
                <span><b>{info.customerName}</b> — doimiy mijoz: qoldiq kun oxirida keyingi ish kuniga avtomatik ko&apos;chsin</span>
              </label>
            )}

            {info.history.length > 0 && (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><History size={13} /> Qoldiq tarixi</div>
                <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-slate-600">
                  {info.history.map((h) => (
                    <li key={h.id} className="rounded bg-slate-50 px-2 py-1">
                      <b>{ACTION_LABEL[h.action]}</b> · {h.restText}
                      {h.toDate && <> · {dmy(h.fromDate)} → {dmy(h.toDate)}</>}
                      {h.target && <> · {h.action === "MOVE" && !h.target.endsWith("keldi") ? `→ ${h.target}` : h.target}</>}
                      {h.reason && <> · {h.reason}</>}
                      <span className="text-slate-400"> · {h.by}, {dmy(h.at.slice(0, 10))}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        <FormError error={err || undefined} />
        <FormSuccess text={note || undefined} />
      </div>
    </div>
  ), document.body);
}

/** Mijoz kartasi: «Doimiy mijoz — qoldiq avtomatik keyingi ish kuniga ko'chsin» (`Customer.autoCarryRest`). */
export function AutoCarryToggle({ customerId, on, canEdit }: { customerId: string; on: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(on);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  return (
    <label className={cn("flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm", !canEdit && "opacity-70")}>
      <input type="checkbox" checked={v} disabled={!canEdit || pending} onChange={(e) => {
        const next = e.target.checked;
        start(async () => {
          const r = await setAutoCarryAction(customerId, next);
          if ("error" in r) { setErr(r.error); return; }
          setV(next); setErr(""); router.refresh();
        });
      }} />
      <span><b>Doimiy mijoz:</b> zayavka qoldig&apos;i kun oxirida keyingi ish kuniga avtomatik ko&apos;chsin</span>
      {err && <span className="text-red-600">{err}</span>}
    </label>
  );
}
