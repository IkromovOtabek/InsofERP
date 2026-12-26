"use client";

import { memo } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { SheetTd, SheetTr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { ConfirmButton } from "@/app/(app)/payments/confirm-button";
import { fmtJami, fmtNum, fmtTiyin } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PayGroupKey } from "@/lib/order-day-sheet";
import type { LogFields } from "@/lib/realization-log";
import { deleteRealizationAction } from "./actions";
import { CellEdit, EntryButton, NoteButton, type CellList } from "./forms";

/** Varaq qatorining ma'lumoti: serverdan faqat shu keladi (tayyor chizilgan qator ~10 barobar og'ir edi), katak brauzerda chiziladi. */
export type RealRow = {
  key: string; ref: string; auto: boolean;
  /** Sana YYYY-MM-DD va varaqdagi ko'rinishi («14.12 13:12») */
  iso: string; when: string;
  pay: PayGroupKey; seller: string; customer: string; typedName?: string; product: string; group: string; ttn: string | null; tripTtn?: string; vehicle: string | null;
  unitKey: string; unit: string; qty: number; price: number; delivery: number; net: number; vat: number; total: number;
  loadPlace: string; destination: string; note: string; refName: string; warehouseId?: string;
  orderId?: string; tripId?: string; line?: string;
  filled?: LogFields; suggest?: LogFields; orig?: Partial<Record<string, string>>;
};
/** Huquqlar va umumiy ro'yxatlar — hamma qatorga bitta. `source` — reysning o'ziga yoziladigan, `line` — mahsulot qatoriga yoziladigan ustunlar. */
export type RealCan = {
  auto: boolean; manual: boolean; ttn: boolean; sourceRow: boolean; orderLink: boolean; tripLink: boolean;
  source: string[]; line: string[]; pays: Record<PayGroupKey, string>;
};

const PAY_COLOR: Record<PayGroupKey, string> = { BANK: "text-blue-700", CASH: "text-emerald-700", DEBT: "text-red-700" };
/** Varaqda qisqa (to'liq nomi — ustiga olib borilsa) */
const PAY_SHORT: Record<PayGroupKey, string> = { BANK: "Perech.", CASH: "Naqd", DEBT: "Qarz" };
/** Summa 3 xonali kasr bilan («1 000 000.000»), nol — bo'sh katak */
const n0 = (v: number) => (v ? fmtTiyin(v) : "");
/** «Jami» ustuni — kasrsiz («4 200 000») */
const nj = (v: number) => (v ? fmtJami(v) : "");
const nq = (v: number) => fmtNum(v, 3);
/** YYYY-MM-DD → «14.12.2026» */
export const dmy = (iso: string) => iso.split("-").reverse().join(".");
const clip = (text: string | null | undefined, width: string, node?: React.ReactNode) =>
  <span className={cn("block truncate", width)} title={text ?? undefined}>{node ?? text}</span>;

export const RealizationRow = memo(function RealizationRow({ r, can }: { r: RealRow; can: RealCan }) {
  const auto = r.auto;
  // Reysdan qatorda to'ldirilmagan maydon — taklif, kulrang
  const hint = (k: "loadPlace" | "destination" | "note" | "refName") => auto && !r.filled?.[k] && "text-slate-400";
  // Har katakda qalamcha: qo'lda qatorda hamma ustun; reysdan qatorda xaridordan boshqasi — faqat reestrda tuzatiladi
  // (reys bo'yicha «a:», mahsulot qatori bo'yicha «l:»), bo'shatilsa zayavkadagi qiymat qaytadi
  const manual = !auto && can.manual ? `m:${r.ref}` : null;
  const target = (field: string) => manual ?? (auto && (can.auto || can.source.includes(field)) && r.line ? (can.line.includes(field) ? `l:${r.line}` : `a:${r.ref}`) : null);
  type Opt = { kind?: "text" | "number" | "date" | "pay" | "unit"; list?: CellList; placeholder?: string; right?: boolean };
  const edit = (field: string, label: string, value: string, node: React.ReactNode, o: Opt = {}) => {
    const t = target(field);
    if (!t) return node;
    // Tuzatilgan qiymat — sariq nuqtali tagchiziq, ustida asl qiymat
    const was = r.orig?.[field];
    const shown = was === undefined ? node : <span title={`Tuzatilgan. Zayavkada: ${was}`} className="underline decoration-amber-500 decoration-dotted decoration-2 underline-offset-2">{node}</span>;
    return <CellEdit target={t} field={field} label={label} value={value} {...(was !== undefined && (!o.kind || o.kind === "number") ? { placeholder: was } : {})} {...o}>{shown}</CellEdit>;
  };
  // Ortilgan joy, manzil, izoh, spravka nomi: reysdan — bo'sh qoldirilsa taklif qaytadi
  const extra = (field: "loadPlace" | "destination" | "note" | "refName", label: string, node: React.ReactNode, list?: CellList) =>
    auto
      ? can.auto && r.filled && r.suggest
        ? <CellEdit target={`a:${r.ref}`} field={field} label={label} value={r.filled[field] ?? ""} placeholder={r.suggest[field] ?? ""} list={list}>{node}</CellEdit>
        : node
      : edit(field, label, field === "refName" && r.refName === r.customer ? "" : r[field], node, { list, placeholder: field === "refName" ? r.customer : undefined });
  const ttnNode = r.tripId && can.tripLink ? <Link href={`/trips/${r.tripId}`} prefetch={false} className="font-medium hover:underline">{r.ttn}</Link> : r.ttn;
  return (
    <SheetTr className={cn(!auto && "bg-amber-50/40")}>
      {/* Qo'lda qator — chap chetida sariq chiziq (alohida yozuv qatorni balandlatmasin) */}
      <SheetTd className={cn("whitespace-nowrap tabular", !auto && "shadow-[inset_3px_0_0_var(--color-amber-400)]")}>
        <span title={`${dmy(r.iso)}${auto ? "" : " · qo'lda kiritilgan qator"}`}>{edit("date", "Sana", r.iso, r.when, { kind: "date" })}</span>
      </SheetTd>
      <SheetTd className={cn("font-medium whitespace-nowrap", PAY_COLOR[r.pay])}>{edit("payGroup", "To'lov turi", r.pay, <span title={can.pays[r.pay]}>{PAY_SHORT[r.pay]}</span>, { kind: "pay" })}</SheetTd>
      <SheetTd>{edit("seller", "Sotuvchi", r.seller, clip(r.seller, "max-w-24"), { list: "sellers" })}</SheetTd>
      {/* Xaridor reysdan qatorda — zayavkaning mijozi («zayavka va reysni tahrirlash» huquqi bilan almashtiriladi) */}
      <SheetTd className="font-medium text-slate-900">{auto
        ? (() => {
          const node = clip(r.customer, "max-w-36", can.orderLink && r.orderId ? <Link href={`/orders/${r.orderId}`} prefetch={false} className="hover:underline">{r.customer}</Link> : undefined);
          return can.sourceRow ? <CellEdit target={`a:${r.ref}`} field="customerName" label="Xaridor" value={r.customer} list="customers">{node}</CellEdit> : node;
        })()
        // Qo'lda/Excel qator — mijoz kartasi nomi; Excel'da boshqacha yozilgani sichqoncha ustida
        : edit("customerName", "Xaridor", r.customer, clip(r.typedName ? `${r.customer} — Excel'da «${r.typedName}»` : r.customer, "max-w-36", r.customer), { list: "customers" })}</SheetTd>
      <SheetTd>{edit("productName", "Mahsulot", r.product, clip(r.product, "max-w-28"), { list: "products" })}</SheetTd>
      <SheetTd className="whitespace-nowrap tabular">
        {auto && r.tripId
          ? can.ttn
            ? <CellEdit target={`t:${r.tripId}`} field="ttn" label="TTN" value={r.tripTtn ?? ""} placeholder={r.ttn ?? ""}>{ttnNode}</CellEdit>
            : ttnNode
          : edit("ttn", "TTN", r.ttn ?? "", r.ttn)}
      </SheetTd>
      <SheetTd className="whitespace-nowrap tabular">{edit("vehicle", "Mashina", r.vehicle ?? "", clip(r.vehicle, "max-w-32", r.vehicle ? <PlateNo plate={r.vehicle} /> : undefined), { list: "vehicles" })}</SheetTd>
      <SheetTd className="whitespace-nowrap">{edit("unit", "O'lchov", r.unitKey, r.unit, { kind: "unit" })}</SheetTd>
      <SheetTd right strong>{edit("qty", "Miqdor", String(r.qty), nq(r.qty), { kind: "number", right: true })}</SheetTd>
      <SheetTd right>{edit("price", "Narx", r.price ? String(r.price) : "", n0(r.price), { kind: "number", right: true })}</SheetTd>
      <SheetTd right tone="yellow">{edit("delivery", "Dostavka", r.delivery ? String(r.delivery) : "", n0(r.delivery), { kind: "number", right: true })}</SheetTd>
      <SheetTd right>{n0(r.net)}</SheetTd>
      <SheetTd right muted={!r.vat}>{r.vat ? n0(r.vat) : "—"}</SheetTd>
      <SheetTd right strong>{nj(r.total)}</SheetTd>
      <SheetTd>{edit("groupName", "Guruh", r.group, clip(r.group, "max-w-24"), { list: "groups" })}</SheetTd>
      <SheetTd className={cn(hint("loadPlace"))}>{extra("loadPlace", "Ortilgan joy", clip(r.loadPlace, "max-w-20"), "loadPlaces")}</SheetTd>
      <SheetTd className={cn(hint("destination"))}>{extra("destination", "Boradigan manzil", clip(r.destination, "max-w-32"), "destinations")}</SheetTd>
      <SheetTd className={cn(hint("note"))}>{extra("note", "Izoh", clip(r.note, "max-w-32"))}</SheetTd>
      <SheetTd className={cn(hint("refName"))}>{extra("refName", "Spravka nomi", clip(r.refName, "max-w-28"))}</SheetTd>
      {(can.auto || can.manual) && (
        <SheetTd className="whitespace-nowrap">
          {auto && can.auto && r.filled && r.suggest && (
            <NoteButton refKey={r.ref} title={`TTN ${r.ttn ?? "—"} · ${r.customer}`} filled={r.filled} suggest={r.suggest} />
          )}
          {!auto && can.manual && (
            <span className="inline-flex items-center gap-0.5">
              <EntryButton entry={{
                id: r.ref, date: r.iso, payGroup: r.pay, seller: r.seller, customerName: r.customer, productName: r.product, groupName: r.group,
                unit: r.unitKey, ttn: r.ttn ?? "", vehicle: r.vehicle ?? "", qty: r.qty, price: r.price, delivery: r.delivery,
                loadPlace: r.loadPlace, destination: r.destination, note: r.note, refName: r.refName === r.customer ? "" : r.refName, warehouseId: r.warehouseId ?? "",
              }} />
              <ConfirmButton action={deleteRealizationAction.bind(null, r.ref)} reason="optional" label="" title="O'chirish" icon={<Trash2 size={14} />}
                question={`${dmy(r.iso)} · ${r.customer} · ${r.product} qatori o'chirilsinmi? Debitorka va Tahlil'dan ham chiqadi`} okText="O'chirildi" className="h-6 px-1 text-red-600" />
            </span>
          )}
        </SheetTd>
      )}
    </SheetTr>
  );
});
