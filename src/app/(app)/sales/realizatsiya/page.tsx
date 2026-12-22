import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { randomUUID } from "crypto";
import { FileSpreadsheet, PenLine, Receipt, Search, Trash2, Truck, Wallet } from "lucide-react";
import { requirePage } from "@/lib/page-guard";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { dateRu, fmtJami, fmtNum, fmtTiyin, isoDate, opAt } from "@/lib/format";
import { LINE_CELLS, SOURCE_LINE_CELLS, SOURCE_NOTE_CELLS, realizationLog, realizationOptions, type AutoCell, type LogRow, type LogSource } from "@/lib/realization-log";
import { PAY_GROUPS, type PayGroupKey } from "@/lib/order-day-sheet";
import { Button, Callout, Input, LinkButton, PageHeader, Select, SheetTd, SheetTr, StatCard, Tabs } from "@/components/ui";
import { DateRangeBar } from "@/components/date-range-bar";
import { ConfirmButton } from "@/app/(app)/payments/confirm-button";
import { deleteRealizationAction } from "./actions";
import { CellEdit, EntryButton, NoteButton, OptionsProvider, type CellList } from "./forms";
import { RealizationSheet, type RealCol, type RealRow } from "./realization-sheet";
import { cn } from "@/lib/utils";

/**
 * Sotuv → «Realizatsiya» (2026-11-14 Logistikadan ko'chdi; eski Sotuv reestri o'rniga): jo'natmalar reestri Google varag'idagi
 * ustunlar bilan. Reys (TTN) qatorlari zayavkadan o'zi tushadi — dispetcher ortilgan joy, manzil, izohni to'ldiradi
 * (`logistika.real_auto`); tizimga tushmagan jo'natma qo'lda qo'shiladi (`logistika.real_manual`). Barcha qatorlar
 * (Naqd/Perech./Qarz) mijoz debitorkasiga «Sotib olgan» bo'lib tushadi (`lib/debt-sales.ts`); kassa va skladga ta'sir qilmaydi. Hisob — `lib/realization-log.ts`.
 */
type SP = { from?: string; to?: string; tur?: string; guruh?: string; manba?: string; joy?: string; q?: string; import?: string };

const PAY_COLOR: Record<PayGroupKey, string> = { BANK: "text-blue-700", CASH: "text-emerald-700", DEBT: "text-red-700" };
/** Varaqda qisqa (to'liq nomi — ustiga olib borilsa) */
const PAY_SHORT: Record<PayGroupKey, string> = { BANK: "Perech.", CASH: "Naqd", DEBT: "Qarz" };
const SOURCES: { key: LogSource; label: string }[] = [{ key: "AUTO", label: "Reysdan" }, { key: "MANUAL", label: "Qo'lda" }];
const NO_PLACE = "—";

/** Summa 3 xonali kasr bilan («1 000 000.000»), nol — bo'sh katak */
const n0 = (v: number) => (v ? fmtTiyin(v) : "");
/** «Jami» ustuni va jami qatori — kasrsiz («4 200 000») */
const nj = (v: number) => (v ? fmtJami(v) : "");
/** Varaqda kun.oy (yil — davr sarlavhasida, to'liq sana — ustiga olib borilsa) */
const dayMonth = (d: Date) => dateRu(d).slice(0, 5);
const nq = (v: number) => fmtNum(v, 3);
const parse = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : null);

export default async function RealizatsiyaPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requirePage("/sales/realizatsiya");
  const sp = await searchParams;
  const now = new Date();
  let from = parse(sp.from) ?? new Date(now.getFullYear(), now.getMonth(), 1);
  let to = parse(sp.to) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (from > to) [from, to] = [to, from];

  const canAuto = canDo(s, "logistika", "real_auto");
  const canManual = canDo(s, "logistika", "real_manual");
  // Reysdan qatordagi tahrir zayavka/reysning o'ziga yoziladi (xaridor, sana, to'lov turi, mashina, mahsulot, miqdor, narx, dastavka)
  const canSource = canDo(s, "logistika", "real_source");
  const SOURCE = new Set<string>([...SOURCE_NOTE_CELLS, ...SOURCE_LINE_CELLS]);
  const autoOk = (field: string) => canAuto || (canSource && SOURCE.has(field));
  // TTN reysning o'zida — reys ochuvchi yoki reestrni yurituvchi dispetcher yozadi
  const canTtn = canAuto || canDo(s, "trips", "create");
  const [log, options] = await Promise.all([realizationLog(from, to), canAuto || canSource || canManual || canTtn ? realizationOptions() : null]);
  // Eng yangi kun tepada (bugun, bo'lmasa oxirgi jo'natma kuni); kun ichida varaqdagi tartib (TTN) qoladi — sort barqaror
  const all = log.sort((a, b) => isoDate(b.date).localeCompare(isoDate(a.date)));
  const orderLink = pathAllowed("/orders", s.role, s.perms);
  const tripLink = pathAllowed("/trips", s.role, s.perms);

  const tur = PAY_GROUPS.some((g) => g.key === sp.tur) ? (sp.tur as PayGroupKey) : null;
  const manba = SOURCES.some((x) => x.key === sp.manba) ? (sp.manba as LogSource) : null;
  const groups = [...new Set(all.map((r) => r.group))].sort((a, b) => a.localeCompare(b, "uz"));
  const guruh = sp.guruh && groups.includes(sp.guruh) ? sp.guruh : null;
  const places = [...new Set(all.map((r) => r.loadPlace || NO_PLACE))].sort((a, b) => a.localeCompare(b, "uz", { numeric: true }));
  const joy = sp.joy && places.includes(sp.joy) ? sp.joy : null;
  const needle = sp.q?.trim().toLowerCase() ?? "";
  const match = (r: LogRow) => !needle || [r.customer, r.typedName, r.refName, r.ttn, r.vehicle, r.seller, r.product, r.destination, r.note].some((v) => v?.toLowerCase().includes(needle));
  // Tab sonlari — boshqa filtrlar qo'llangan holda
  const base = all.filter((r) => (!guruh || r.group === guruh) && (!joy || (r.loadPlace || NO_PLACE) === joy) && match(r));
  const bySource = base.filter((r) => !manba || r.source === manba);
  const rows = bySource.filter((r) => !tur || r.pay === tur);

  const qs = (patch: Partial<SP>) => {
    const p = new URLSearchParams();
    const v: SP = { from: isoDate(from), to: isoDate(to), tur: tur ?? undefined, guruh: guruh ?? undefined, manba: manba ?? undefined, joy: joy ?? undefined, q: sp.q || undefined, ...patch };
    for (const [k, x] of Object.entries(v)) if (x) p.set(k, x);
    return `/sales/realizatsiya?${p}`;
  };

  const sum = (f: (r: LogRow) => number) => rows.reduce((t, r) => t + f(r), 0);
  const byUnit = new Map<string, number>();
  for (const r of rows) if (r.unit) byUnit.set(r.unit, (byUnit.get(r.unit) ?? 0) + r.qty);
  const qtyText = [...byUnit].map(([u, q]) => `${nq(q)} ${u}`).join(" · ") || "0";
  const trips = new Set(rows.map((r) => r.tripId).filter(Boolean)).size;
  const manual = rows.filter((r) => r.source === "MANUAL").length;
  const period = `${dateRu(from)} — ${dateRu(to)}`;
  // Excel importdan qaytganda: «qo'shildi-o'tkazib yuborildi[-o'lchovi nomidan qo'yilgan[-yangi mahsulot[-yangi mijoz]]]»
  const imported = /^(\d+)-(\d+)(?:-(\d+))?(?:-(\d+))?(?:-(\d+))?$/.exec(sp.import ?? "");

  // Excel — varaqdagi ustunlar tartibida
  const excelRows = rows.map((r) => ({
    "Sana": dateRu(r.date), "To'lov turi": r.payLabel, "Sotuvchi": r.seller, "Xaridor": r.customer, "Mahsulot": r.product,
    "TTN №": r.ttn, "Mashina (raqami)": r.vehicle, "O'lchov": r.unit, "Miqdor": r.qty, "Narx (QQSsiz)": r.price, "Dostavka (so'm)": r.delivery || null,
    "Summa (QQSsiz)": r.net, "QQS 12%": r.vat || null, "Jami": r.total, "Guruh": r.group, "Ortilgan joy (BSU / Sklad)": r.loadPlace,
    "Boradigan manzil": r.destination, "Izoh (TTN, mashina, telefon)": r.note, "Xaridor (spravka nomi)": r.refName,
    "Manba": r.source === "MANUAL" ? "Qo'lda" : "Reysdan",
  }));

  // Ixcham varaq: ustun mazmun kengligida, uzun matn bir qatorda kesiladi (to'liq matni — ustiga olib borilsa).
  // Sarlavhalar qisqa, to'liq nomi `title` da; Excel eksportida to'liq nomlar qoladi.
  const clip = (text: string | null | undefined, width: string, node?: React.ReactNode) =>
    <span className={cn("block truncate", width)} title={text ?? undefined}>{node ?? text}</span>;
  const COLS: RealCol[] = [
    { key: "date", title: "Sana", short: "Sana", kind: "date" }, { key: "pay", title: "To'lov turi", short: "To'lov", kind: "text" },
    { key: "seller", title: "Sotuvchi", short: "Sotuvchi", kind: "text" }, { key: "customer", title: "Xaridor", short: "Xaridor", kind: "text" },
    { key: "product", title: "Mahsulot", short: "Mahsulot", kind: "text" }, { key: "ttn", title: "TTN №", short: "TTN", kind: "text" },
    { key: "vehicle", title: "Mashina (raqami)", short: "Mashina", kind: "text" }, { key: "unit", title: "O'lchov birligi", short: "Birlik", kind: "text" },
    { key: "qty", title: "Miqdor", short: "Miqdor", kind: "num", right: true }, { key: "price", title: "Narx (QQSsiz)", short: "Narx", kind: "num", right: true, frac: 3 },
    { key: "delivery", title: "Dostavka (so'm)", short: "Dost.", kind: "num", right: true, frac: 3, tone: "yellow" },
    { key: "net", title: "Summa (QQSsiz)", short: "Summa", kind: "num", right: true, frac: 3 }, { key: "vat", title: "QQS 12%", short: "QQS", kind: "num", right: true, frac: 3 },
    { key: "total", title: "Jami (QQS bilan)", short: "Jami", kind: "num", right: true, frac: 3 }, { key: "group", title: "Guruh", short: "Guruh", kind: "text" },
    { key: "loadPlace", title: "Ortilgan joy (BSU / Sklad)", short: "Ortilgan", kind: "text" }, { key: "destination", title: "Boradigan manzil", short: "Manzil", kind: "text" },
    { key: "note", title: "Izoh (TTN, mashina, telefon)", short: "Izoh", kind: "text" }, { key: "refName", title: "Xaridor (spravka nomi)", short: "Spravka", kind: "text" },
  ];
  /** Filtr qiymati: son — 3 xonagacha yaxlitlangan matn, 0 — bo'sh katak */
  const fv = (v: number) => (Math.abs(v) < 0.0005 ? "" : String(Number(v.toFixed(3))));
  const realRows: RealRow[] = rows.map((r, i) => {
          const auto = r.source === "AUTO";
          // Reysdan qatorda to'ldirilmagan maydon — taklif, kulrang
          const hint = (k: "loadPlace" | "destination" | "note" | "refName") => auto && !r.filled?.[k] && "text-slate-400";
          // Har katakda qalamcha: qo'lda qatorda hamma ustun; reysdan qatorda xaridordan boshqasi — faqat reestrda tuzatiladi
          // (reys bo'yicha «a:», mahsulot qatori bo'yicha «l:»), bo'shatilsa zayavkadagi qiymat qaytadi
          const manual = !auto && canManual ? `m:${r.ref}` : null;
          const target = (field: string) => manual ?? (auto && autoOk(field) && r.line ? ((LINE_CELLS as readonly string[]).includes(field) ? `l:${r.line}` : `a:${r.ref}`) : null);
          type Opt = { kind?: "text" | "number" | "date" | "pay" | "unit"; list?: CellList; placeholder?: string; right?: boolean };
          const edit = (field: string, label: string, value: string, node: React.ReactNode, o: Opt = {}) => {
            const t = target(field);
            if (!t) return node;
            // Tuzatilgan qiymat — sariq nuqtali tagchiziq, ustida asl qiymat
            const was = r.orig[field as AutoCell];
            const shown = was === undefined ? node : <span title={`Tuzatilgan. Zayavkada: ${was}`} className="underline decoration-amber-500 decoration-dotted decoration-2 underline-offset-2">{node}</span>;
            return <CellEdit target={t} field={field} label={label} value={value} {...(was !== undefined && (!o.kind || o.kind === "number") ? { placeholder: was } : {})} {...o}>{shown}</CellEdit>;
          };
          // Ortilgan joy, manzil, izoh, spravka nomi: reysdan — bo'sh qoldirilsa taklif qaytadi
          const extra = (field: "loadPlace" | "destination" | "note" | "refName", label: string, node: React.ReactNode, list?: CellList) =>
            auto
              ? canAuto && r.filled && r.suggest
                ? <CellEdit target={`a:${r.ref}`} field={field} label={label} value={r.filled[field] ?? ""} placeholder={r.suggest[field] ?? ""} list={list}>{node}</CellEdit>
                : node
              : edit(field, label, field === "refName" && r.refName === r.customer ? "" : r[field], node, { list, placeholder: field === "refName" ? r.customer : undefined });
          const ttnNode = r.tripId && tripLink ? <Link href={`/trips/${r.tripId}`} prefetch={false} className="font-medium hover:underline">{r.ttn}</Link> : r.ttn;
          const node = (
            <SheetTr key={r.key} className={cn(!auto && "bg-amber-50/40")}>
              {/* Qo'lda qator — chap chetida sariq chiziq (alohida yozuv qatorni balandlatmasin) */}
              <SheetTd className={cn("whitespace-nowrap tabular", !auto && "shadow-[inset_3px_0_0_var(--color-amber-400)]")}>
                <span title={`${dateRu(r.date)}${auto ? "" : " · qo'lda kiritilgan qator"}`}>{edit("date", "Sana", isoDate(r.date), opAt(r.date, r.at, dayMonth), { kind: "date" })}</span>
              </SheetTd>
              <SheetTd className={cn("font-medium whitespace-nowrap", PAY_COLOR[r.pay])}>{edit("payGroup", "To'lov turi", r.pay, <span title={r.payLabel}>{PAY_SHORT[r.pay]}</span>, { kind: "pay" })}</SheetTd>
              <SheetTd>{edit("seller", "Sotuvchi", r.seller, clip(r.seller, "max-w-24"), { list: "sellers" })}</SheetTd>
              {/* Xaridor reysdan qatorda — zayavkaning mijozi («zayavka va reysni tahrirlash» huquqi bilan almashtiriladi) */}
              <SheetTd className="font-medium text-slate-900">{auto
                ? (() => {
                  const node = clip(r.customer, "max-w-36", orderLink && r.orderId ? <Link href={`/orders/${r.orderId}`} prefetch={false} className="hover:underline">{r.customer}</Link> : undefined);
                  return canSource ? <CellEdit target={`a:${r.ref}`} field="customerName" label="Xaridor" value={r.customer} list="customers">{node}</CellEdit> : node;
                })()
                // Qo'lda/Excel qator — mijoz kartasi nomi; Excel'da boshqacha yozilgani sichqoncha ustida
                : edit("customerName", "Xaridor", r.customer, clip(r.typedName ? `${r.customer} — Excel'da «${r.typedName}»` : r.customer, "max-w-36", r.customer), { list: "customers" })}</SheetTd>
              <SheetTd>{edit("productName", "Mahsulot", r.product, clip(r.product, "max-w-28"), { list: "products" })}</SheetTd>
              <SheetTd className="whitespace-nowrap tabular">
                {auto && r.tripId
                  ? canTtn
                    ? <CellEdit target={`t:${r.tripId}`} field="ttn" label="TTN" value={r.tripTtn ?? ""} placeholder={r.ttn ?? ""}>{ttnNode}</CellEdit>
                    : ttnNode
                  : edit("ttn", "TTN", r.ttn ?? "", r.ttn)}
              </SheetTd>
              <SheetTd className="whitespace-nowrap tabular">{edit("vehicle", "Mashina", r.vehicle ?? "", clip(r.vehicle, "max-w-24"), { list: "vehicles" })}</SheetTd>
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
              {(canAuto || canManual) && (
                <SheetTd className="whitespace-nowrap">
                  {auto && canAuto && r.filled && r.suggest && (
                    <NoteButton refKey={r.ref} title={`TTN ${r.ttn ?? "—"} · ${r.customer}`} filled={r.filled} suggest={r.suggest} />
                  )}
                  {!auto && canManual && (
                    <span className="inline-flex items-center gap-0.5">
                      <EntryButton entry={{
                        id: r.ref, date: isoDate(r.date), payGroup: r.pay, seller: r.seller, customerName: r.customer, productName: r.product, groupName: r.group,
                        unit: r.unitKey, ttn: r.ttn ?? "", vehicle: r.vehicle ?? "", qty: r.qty, price: r.price, delivery: r.delivery,
                        loadPlace: r.loadPlace, destination: r.destination, note: r.note, refName: r.refName === r.customer ? "" : r.refName,
                      }} />
                      <ConfirmButton action={deleteRealizationAction.bind(null, r.ref)} reason="optional" label="" title="O'chirish" icon={<Trash2 size={14} />}
                        question={`${dateRu(r.date)} · ${r.customer} · ${r.product} qatori o'chirilsinmi? Debitorka va Tahlil'dan ham chiqadi`} okText="O'chirildi" className="h-6 px-1 text-red-600" />
                    </span>
                  )}
                </SheetTd>
              )}
            </SheetTr>
          );
    return {
      key: r.key, node,
      v: {
        date: isoDate(r.date), pay: r.payLabel, seller: r.seller ?? "", customer: r.customer ?? "", product: r.product ?? "", ttn: r.ttn ?? "",
        vehicle: r.vehicle ?? "", unit: r.unit ?? "", qty: fv(r.qty), price: fv(r.price), delivery: fv(r.delivery), net: fv(r.net), vat: fv(r.vat),
        total: fv(r.total), group: r.group ?? "", loadPlace: r.loadPlace ?? "", destination: r.destination ?? "", note: r.note ?? "", refName: r.refName ?? "",
      },
      qty: r.qty, unit: r.unit, delivery: r.delivery, net: r.net, vat: r.vat, total: r.total, tripId: r.tripId ?? null, excel: excelRows[i]!,
    };
  });
  const sheet = <RealizationSheet cols={COLS} rows={realRows} actionCol={canAuto || canManual} file={`Realizatsiya ${period}`} />;

  // `data-wide` — qobiqning 1400px cheklovi olinadi, varaq ekranning ikki yoniga yoyiladi
  const body = (
    <div data-wide>
      <PageHeader
        title="Realizatsiya"
        subtitle={`${period} · ${trips} ta reys (TTN) · ${rows.length} qator`}
        info={canAuto || canSource ? <>
          {canSource ? <>
            <p>Reysdan tushgan qatorda har ustun katakdagi qalamcha bilan tuzatiladi (qalamcha katak ustiga olib borilganda chiqadi). Xaridor, sana, to&apos;lov turi, mashina, mahsulot, miqdor, narx va dastavka zayavka va reysning o&apos;ziga yoziladi — zayavka, reys, nakladnoy, sklad jo&apos;natmasi, Tahlil va debitorkada ham o&apos;zgaradi.</p>
            <p>Narx va mahsulot zayavka qatoriniki — shu qatorning hamma reysida o&apos;zgaradi; to&apos;lov turi, xaridor va dastavka — butun zayavkaniki. Miqdor reys yukiga yoziladi va sklad chiqimi farqqa tuzatiladi (ko&apos;p mahsulotli zayavkada miqdor faqat reestrda). Schyot yoki to&apos;lov bog&apos;langan zayavkada xaridor almashtirilmaydi.</p>
            <p>Sotuvchi, guruh, o&apos;lchov, ortilgan joy, manzil, izoh va spravka nomi — faqat shu reestrda. Summa, QQS va Jami miqdor, narx va dastavkadan hisoblanadi.</p>
          </> : <p>Reysdan tushgan qatorda xaridordan boshqa ustunlar katakdagi qalamcha bilan tuzatiladi (qalamcha katak ustiga olib borilganda chiqadi) — faqat shu reestrda (zayavka, kassa va sklad o&apos;zgarmaydi).</p>}
          <p>Har qator (reysdan ham, qo&apos;lda/Excel ham; Naqd, Perechisleniye, Qarz) mijoz debitorkasiga «Sotib olgan» bo&apos;lib tushadi — Tahlil → Mijoz debitorka, shu reestrdagi summa bilan. «To&apos;lagan» — kassada shu mijozga bog&apos;langan kirim. Ro&apos;yxatda yo&apos;q xaridor mijozlarga o&apos;zi qo&apos;shiladi.</p>
          <p>Qo&apos;lda kiritilgan qator — sariq fonda, chap chetida sariq chiziq. Uni oxirgi ustundagi savat belgisi bilan o&apos;chirish mumkin: qator debitorka va Tahlil&apos;dan ham chiqadi, shu qator uchun avtomatik qo&apos;shilgan va boshqa joyda ishlatilmagan mijoz yoki mahsulot ham o&apos;chadi. Reysdan tushgan qator reys sahifasida hal qilinadi.</p>
          <p>Tuzatilgan qiymat <span className="underline decoration-amber-500 decoration-dotted decoration-2 underline-offset-2">sariq tagchiziqli</span>, ustiga olib borilsa zayavkadagi qiymat ko&apos;rinadi; katak bo&apos;shatilsa o&apos;shanga qaytadi.</p>
        </> : undefined}
        action={(
          <div className="flex flex-wrap items-center gap-2">
            {canManual && <ExcelImportOnly module="sales" win="realizatsiya"><LinkButton href="/sales/realizatsiya/import" variant="secondary"><FileSpreadsheet size={16} /> Excel&apos;dan import</LinkButton></ExcelImportOnly>}
            {canManual && <EntryButton clientToken={randomUUID()} />}
          </div>
        )}
      />

      {imported && (
        <Callout tone="success" title="Excel'dan import qilindi">
          {imported[1]} ta qator «Qo&apos;lda» bo&apos;lib qo&apos;shildi{Number(imported[2]) > 0 && `, ${imported[2]} tasi reestrda bor edi — o'tkazib yuborildi`}.
          {Number(imported[4]) > 0 && ` Katalogga ${imported[4]} ta yangi mahsulot qo'shildi (narxi 0).`}
          {Number(imported[5]) > 0 && ` Mijozlar ro'yxatiga ${imported[5]} ta yangi xaridor qo'shildi.`}
          {Number(imported[3]) > 0 && ` ${imported[3]} tasida o'lchov ko'rsatilmagan yoki tanilmadi — mahsulot nomidan qo'yildi (m³ yoki dona), kerak bo'lsa mahsulotlar katalogida tuzating.`}
        </Callout>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Jo'natildi" value={qtyText} hint={`${trips} ta reys`} icon={Truck} />
        <StatCard label="Summa (QQSsiz)" value={fmtJami(sum((r) => r.net))} hint={`dastavka ${fmtJami(sum((r) => r.delivery))}`} icon={Receipt} />
        <StatCard label="Jami (QQS bilan)" value={fmtJami(sum((r) => r.total))} hint={`QQS 12%: ${fmtJami(sum((r) => r.vat))}`} icon={Wallet} tone="success" />
        <StatCard label="Qo'lda qatorlar" value={`${manual} ta`} hint="tizimga reys bo'lib tushmagan" icon={PenLine} href={manual ? qs({ manba: "MANUAL" }) : undefined} />
      </div>

      <DateRangeBar base="/sales/realizatsiya" from={from} to={to} names={{ from: "from", to: "to" }} keep={{ tur, guruh, manba, joy, q: sp.q }} yearStart />
      <form className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {tur && <input type="hidden" name="tur" value={tur} />}
        {guruh && <input type="hidden" name="guruh" value={guruh} />}
        {manba && <input type="hidden" name="manba" value={manba} />}
        <input type="hidden" name="from" value={isoDate(from)} />
        <input type="hidden" name="to" value={isoDate(to)} />
        <Select name="joy" defaultValue={joy ?? ""} className="h-9 w-44" aria-label="Ortilgan joy">
          <option value="">Barcha ortilgan joy</option>
          {places.map((p) => <option key={p} value={p}>{p === NO_PLACE ? "Ortilgan joy yo'q" : p}</option>)}
        </Select>
        <label className="relative">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400" />
          <Input name="q" defaultValue={sp.q} placeholder="Xaridor, TTN, mashina, manzil…" aria-label="Qidirish" className="h-9 w-72 pl-9" />
        </label>
        <Button variant="secondary" className="h-9 text-sm">Ko&apos;rsatish</Button>
        {(sp.from || sp.to || sp.q || guruh || tur || manba || joy) && <Link href="/sales/realizatsiya" className="text-xs text-slate-500 hover:underline">tozalash (joriy oy)</Link>}
      </form>

      <div className="flex flex-wrap items-start gap-x-3">
        <Tabs current={manba ?? ""} items={[
          { key: "", label: "Hammasi", href: qs({ manba: undefined }), count: base.length },
          ...SOURCES.map((x) => ({ key: x.key, label: x.label, href: qs({ manba: x.key }), count: base.filter((r) => r.source === x.key).length })),
        ]} />
        <Tabs current={tur ?? ""} items={[
          { key: "", label: "Barcha to'lov", href: qs({ tur: undefined }), count: bySource.length },
          ...PAY_GROUPS.map((g) => ({ key: g.key, label: g.label, href: qs({ tur: g.key }), count: bySource.filter((r) => r.pay === g.key).length })),
        ]} />
        {groups.length > 1 && (
          <Tabs current={guruh ?? ""} items={[{ key: "", label: "Barcha guruh", href: qs({ guruh: undefined }) }, ...groups.map((g) => ({ key: g, label: g, href: qs({ guruh: g }) }))]} />
        )}
      </div>

      {sheet}
    </div>
  );
  return options ? <OptionsProvider options={options}>{body}</OptionsProvider> : body;
}
