import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpFromLine, FileUp, HardHat, Pencil, Plus, Rows3, Wallet, Percent, Sigma, Search, ScanText } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { canSeePrixod } from "@/lib/stock-journal-access";
import { pathAllowed } from "@/lib/nav";
import { visionEnabled } from "@/lib/ai/vision";
import { dateRu, fmtNum, opAt } from "@/lib/format";
import { unitShort } from "@/lib/unit";
import { cn } from "@/lib/utils";
import { prixodJournal, prixodTotals, type PrixodPayment, type PrixodRow } from "@/lib/receipts";
import { stockPeriod, StockPeriodBar } from "@/components/stock-period";
import { Badge, Button, Callout, Empty, InfoButton, Input, LinkButton, PageHeader, Select, Sheet, SheetFoot, SheetHead, SheetTd, SheetTh, SheetTr, StatCard } from "@/components/ui";
import { ExcelButton } from "../../logistika/excel-button";
import { BulkStorno } from "./bulk-storno";

/** Sahifada ko'rinadigan qatorlar chegarasi (jami va Excel — hamma qatorlardan). */
const MAX_ROWS = 2000;
const PAY_LABEL: Record<PrixodPayment, string> = { BANK: "Bank o'tkazma", CASH: "Naqd pul" };
/** Excel'da «To'lov turi» to'liq: naqd yoki bank o'tkazmasi ekani aniq bo'lsin. */
const PAY_EXCEL: Record<PrixodPayment, string> = { BANK: "O'tkazma (bank)", CASH: "Naqd (kassa)" };

const money = (v: number) => fmtNum(v, 2);
/** Kartalardagi jami summalar — Chiqim jurnalidagi kabi butun so'mda («… so'm»). */
const soum = (v: number) => `${fmtNum(v, 0)} so'm`;

function PayChip({ p }: { p: PrixodPayment | null }) {
  if (!p) return <span className="text-slate-400">—</span>;
  return <Badge color={p === "BANK" ? "blue" : "amber"} dot={false}>{PAY_LABEL[p]}</Badge>;
}

/** Uzun matn (Manzil, Maqsad) — bir qatorda, to'liq matn sichqoncha ostida. */
function Clip({ text, w = "max-w-[200px]" }: { text: string | null; w?: string }) {
  if (!text) return <span className="text-slate-400">—</span>;
  return <div className={`${w} truncate`} title={text}>{text}</div>;
}

/** «Hujjat» (Excel): storno qatori — «Storno K-…», storno qilingan asl qator — «K-… (storno)». */
const docLabel = (r: PrixodRow) => (r.storno ? `Bekor qilish ${r.docNo}` : r.cancelled ? `${r.docNo} (bekor qilingan)` : r.docNo);
/** «Izoh» ustuni: kirim izohi, «Maqsad» (nima uchun olindi) ham shu yerda. */
const noteText = (r: PrixodRow) => [r.note, r.purpose ? `Maqsad: ${r.purpose}` : null].filter(Boolean).join(" · ") || null;

/**
 * Sklad → «Kirim» (avval «Приход»): kirim jurnali foydalanuvchi Excel'idagi ustunlar bilan (matn o'zbekcha, «Рус» — lug'atdan).
 * Har qator — kirim hujjatining bitta qatori. Storno qilingan kirim o'z sanasida ustidan chizilgan, storno sanasida — manfiy
 * «Storno» qatori (jami «Qoldiqlar» dagi «Kirim» bilan bir xil). Ma'lumot `lib/receipts.ts#prixodJournal` dan, yangi kirim — /stock/prixod/new.
 * Ko'rish ruxsati — `lib/stock-journal-access.ts#canSeePrixod`.
 */
export default async function PrixodPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; q?: string; wh?: string; saved?: string; bekor?: string }> }) {
  const s = await requirePage("/stock");
  // Xarid narxlari, yetkazuvchilar va QQS — /stock ni ko'radigan hamma rolga emas (`lib/stock-journal-access.ts`)
  if (!canSeePrixod(s)) redirect("/stock");
  const sp = await searchParams;
  const period = stockPeriod(sp);
  const q = (sp.q ?? "").trim().slice(0, 100);
  const saved = sp.saved && /^[A-Za-z0-9-]{1,40}$/.test(sp.saved) ? sp.saved : null;
  const warehouses = await db.warehouse.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const wh = warehouses.find((w) => w.id === sp.wh)?.id ?? null;
  const [all, savedRec] = await Promise.all([
    prixodJournal({ from: period.from, to: period.to, warehouseId: wh, q }),
    saved ? db.goodsReceipt.findUnique({ where: { docNo: saved }, select: { id: true, docNo: true } }) : Promise.resolve(null),
  ]);
  // Davr ichida kiritilib, shu davrda bekor qilingan kirim (asl qator + minus qatori, jami 0) standart ko'rinmaydi —
  // jamilar o'zgarmaydi; «bekor=1» bilan ko'rsatiladi
  const showCancelled = sp.bekor === "1";
  const voidIds = new Set(all.filter((r) => r.storno).map((r) => r.receiptId).filter((id) => all.some((r) => r.cancelled && r.receiptId === id)));
  const rows = showCancelled ? all : all.filter((r) => !voidIds.has(r.receiptId));
  const tot = prixodTotals(rows);
  const shown = rows.slice(0, MAX_ROWS);
  const canCreate = canDo(s, "stock", "receipt");
  // Kirim hujjati sahifasi (/receipts) hamma Sklad rollariga ochiq emas — havola faqat ochiladigan bo'lsa
  const canOpen = pathAllowed("/receipts", s.role, s.perms);
  const canDistribute = canDo(s, "stock", "brigade");
  const keep: Record<string, string> = { ...(q ? { q } : {}), ...(wh ? { wh } : {}), ...(showCancelled ? { bekor: "1" } : {}) };
  // «Ro'yxatdagi kirimlarni bekor qilish» — ko'rinib turgan faol kirimlar (yangilari oxirida bekor qilinsin deb — teskari tartibda)
  const canStorno = canDo(s, "stock", "receipt_storno");
  const activeIds = [...new Set(rows.filter((r) => !r.cancelled && !r.storno).map((r) => r.receiptId))].reverse();
  const activeTotal = rows.filter((r) => !r.cancelled && !r.storno).reduce((a, r) => a + r.total, 0);
  const toggleHref = `/stock/prixod?${new URLSearchParams({ from: period.fromStr, to: period.toStr, ...(q ? { q } : {}), ...(wh ? { wh } : {}), ...(showCancelled ? {} : { bekor: "1" }) }).toString()}`;

  // Ustunlar — foydalanuvchi Excel jurnali bilan bir xil (Izoh ichida «Maqsad» ham)
  const excel = [
    ...rows.map((r) => ({
      "Sana": dateRu(r.date), "Hujjat": docLabel(r), "Tovar": r.material, "TTN №": r.waybillNo ?? "", "O'lchov": unitShort(r.unit), "Miqdor": r.qty,
      "Ta'minotchi": r.supplier, "Kimga": r.recipient, "Darhol chiqim": r.autoIssueTo ?? "", "To'lov": r.payment ? PAY_EXCEL[r.payment] : "Ko'rsatilmagan", "Dostavka": r.delivery, "Narx (QQSsiz)": r.price,
      "Summa (QQSsiz)": r.sum, "QQS stavkasi": `${r.vatRate}%`, "QQS 12%": r.vat, "Jami (QQS bilan)": r.total, "Manzil": r.address ?? "", "Snabjenets": r.buyer ?? "", "Izoh": noteText(r) ?? "",
      "Mashina (kim olib keldi)": r.carrier ?? "", "Qayerdan yuklandi": r.loadedFrom ?? "",
    })),
    ...(rows.length ? [{ "Sana": "Jami", "Hujjat": "", "Tovar": "", "TTN №": "", "O'lchov": "", "Miqdor": null, "Ta'minotchi": "", "Kimga": "", "Darhol chiqim": "", "To'lov": "", "Dostavka": tot.delivery, "Narx (QQSsiz)": null, "Summa (QQSsiz)": tot.sum, "QQS stavkasi": "", "QQS 12%": tot.vat, "Jami (QQS bilan)": tot.total, "Manzil": "", "Snabjenets": "", "Izoh": "", "Mashina (kim olib keldi)": "", "Qayerdan yuklandi": "" }] : []),
  ];

  return (
    <div>
      <PageHeader
        back={pathAllowed("/stock", s.role, s.perms) ? { href: "/stock", label: "Sklad" } : undefined}
        title="Kirim"
        subtitle={`${period.label} · skladga kirimlar`}
        action={<>
          <ExcelButton file={`kirim_${period.fromStr}_${period.toStr}`} sheets={[{ name: "Kirim", rows: excel }]} />
          {canCreate && <ExcelImportOnly module="stock" win="kirim"><LinkButton href="/stock/prixod/jurnal" variant="secondary"><FileUp size={16} /> Excel'dan yuklash</LinkButton></ExcelImportOnly>}
          {canCreate && visionEnabled() && <LinkButton href="/stock/prixod/new?scan=1" variant="secondary"><ScanText size={16} /> Nakladnoyni skanerlash</LinkButton>}
          {canCreate && <LinkButton href="/stock/prixod/new"><Plus size={16} /> Yangi kirim</LinkButton>}
        </>}
      />

      {saved && (
        <Callout tone="success" title="Kirim saqlandi">
          {"Hujjat "}{savedRec && canOpen ? <Link href={`/receipts/${savedRec.id}`} prefetch={false} className="font-semibold underline">{savedRec.docNo}</Link> : <b>{saved}</b>}{" — "}{"skladdagi qoldiq oshdi."}
          {savedRec && canDistribute && <div className="mt-2"><LinkButton href={`/stock?tab=brigades&receipt=${savedRec.id}`} variant="secondary" size="sm"><HardHat size={15} /> Brigadalarga taqsimlash</LinkButton></div>}
        </Callout>
      )}

      <div className="mb-4 space-y-3">
        <StockPeriodBar base="/stock/prixod" period={period} hidden={keep} />
        <form action="/stock/prixod" className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="from" value={period.fromStr} />
          <input type="hidden" name="to" value={period.toStr} />
          <div className="relative w-full sm:w-80">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400" aria-hidden />
            <Input name="q" defaultValue={q} placeholder="Tovar yoki ta'minotchi" aria-label="Qidiruv" className="pl-9" />
          </div>
          {warehouses.length > 1 && (
            <Select name="wh" defaultValue={wh ?? ""} aria-label="Sklad" className="w-auto min-w-44">
              <option value="">Barcha skladlar</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          )}
          <Button type="submit" variant="secondary">Qidirish</Button>
          {(q || wh) && <Link href={`/stock/prixod?from=${period.fromStr}&to=${period.toStr}`} className="text-sm text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline">Tozalash</Link>}
        </form>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Qatorlar" value={fmtNum(tot.rows)} icon={Rows3} hint={`${new Set(rows.map((r) => r.receiptId)).size} ta hujjat`} href="#jurnal" />
        <StatCard label="Umumiy summa" value={soum(tot.sum)} icon={Wallet} hint={tot.delivery > 0 ? `shu jumladan yetkazib berish ${soum(tot.delivery)}` : "QQS'siz"} href="#jurnal" />
        <StatCard label="QQS" value={soum(tot.vat)} icon={Percent} tone="info" href="#jurnal" />
        <StatCard label="Jami summa" value={soum(tot.total)} icon={Sigma} tone="success" hint="QQS va yetkazib berish bilan" href="#jurnal" />
      </div>

      {/* Ro'yxat bo'shab qolsa ham joyida turadi — natija xabari yo'qolmasin (kirim bo'lmasa o'zi hech narsa chizmaydi) */}
      {canStorno && (activeIds.length > 0 || voidIds.size > 0) && (
        <div className="mb-3">
          <BulkStorno ids={activeIds} summary={`${period.label}${wh ? ` · ${warehouses.find((w) => w.id === wh)?.name ?? ""}` : ""}${q ? ` · qidiruv «${q}»` : ""}: ${fmtNum(activeIds.length)} ta hujjat (barcha qatorlari bilan), jami ${soum(activeTotal)}.`} />
        </div>
      )}

      {(rows.some((r) => r.cancelled || r.storno) || voidIds.size > 0) && (
        <p className="mb-3 text-xs text-slate-500">
          {voidIds.size > 0 && !showCancelled && `Shu davrda kiritilib bekor qilingan ${fmtNum(voidIds.size)} ta kirim yashirilgan (jamiga ta'siri yo'q). `}
          {voidIds.size > 0 && <Link href={toggleHref} className="font-medium text-slate-700 underline">{showCancelled ? "Bekor qilinganlarni yashirish" : "Ko'rsatish"}</Link>}
          {rows.some((r) => r.cancelled || r.storno) && (
            <InfoButton title="Bekor qilingan kirimlar" className="ml-1">
              Bekor qilingan kirim o&apos;z sanasida ustidan chizilgan holda qoladi, bekor qilingan sanada esa minus bilan «Bekor qilish» qatori chiqadi. Jamilar bekor qilish qatorlari bilan hisoblanadi, «Qoldiqlar» dagi «Kirim» kabi.
            </InfoButton>
          )}
        </p>
      )}

      {rows.length > shown.length && (
        <Callout tone="warning">{`${fmtNum(rows.length)} ta qatordan birinchi ${fmtNum(shown.length)} tasi ko'rsatildi — davr yoki qidiruvni toraytiring. Jamilar va Excel — barcha qatorlar bo'yicha.`}</Callout>
      )}

      <div id="jurnal" className="scroll-mt-20" />
      <Sheet>
        <SheetHead>
          <tr>
            <SheetTh>Sana</SheetTh>
            <SheetTh className="sticky left-0 z-20 min-w-[180px] text-left">Tovar</SheetTh>
            <SheetTh>TTN №</SheetTh>
            <SheetTh>O'lchov</SheetTh>
            <SheetTh right>Miqdor</SheetTh>
            <SheetTh>Ta'minotchi</SheetTh>
            <SheetTh>Kimga</SheetTh>
            <SheetTh title="Kirim bilan birga shu oluvchiga chiqim yozilgan — mol skladda qolmagan (Kirim formasidagi «Kimga (darhol chiqim)»)">Darhol chiqim</SheetTh>
            <SheetTh>To'lov</SheetTh>
            <SheetTh right>Dostavka</SheetTh>
            <SheetTh right>Narx (QQSsiz)</SheetTh>
            <SheetTh right>Summa (QQSsiz)</SheetTh>
            <SheetTh right>QQS 12%</SheetTh>
            <SheetTh right>Jami (QQS bilan)</SheetTh>
            <SheetTh>Manzil</SheetTh>
            <SheetTh>Snabjenets</SheetTh>
            <SheetTh>Izoh</SheetTh>
            <SheetTh>Mashina (kim olib keldi)</SheetTh>
            <SheetTh>Qayerdan yuklandi</SheetTh>
          </tr>
        </SheetHead>
        <tbody>
          {shown.length === 0 && <Empty text={q || wh ? "Hech narsa topilmadi — qidiruv yoki davrni o'zgartiring" : "Tanlangan davrda kirimlar yo'q"} />}
          {shown.map((r) => <Row key={r.id} r={r} canOpen={canOpen} canEdit={canOpen && canCreate} />)}
        </tbody>
        {rows.length > 0 && (
          <SheetFoot>
            <tr>
              <SheetTd colSpan={9}>{`Jami · ${fmtNum(tot.rows)} ta qator`}</SheetTd>
              <SheetTd right>{money(tot.delivery)}</SheetTd>
              <SheetTd />
              <SheetTd right>{money(tot.sum)}</SheetTd>
              <SheetTd right>{money(tot.vat)}</SheetTd>
              <SheetTd right>{money(tot.total)}</SheetTd>
              <SheetTd colSpan={5} />
            </tr>
          </SheetFoot>
        )}
      </Sheet>
    </div>
  );
}

/** `canEdit` — qalamcha: kirim sahifasida rekvizitlarni (TTN, manzil, izoh…) tahrirlash oynasi ochiladi. */
function Row({ r, canOpen, canEdit }: { r: PrixodRow; canOpen: boolean; canEdit: boolean }) {
  // Storno qilingan asl qator — kulrang, ustidan chizilgan; storno qatori (manfiy) — och qizil fon, qizil matn
  const tone = r.storno ? ("red" as const) : undefined;
  return (
    <SheetTr className={cn("group", r.cancelled && "[&>td]:text-slate-400 [&>td]:line-through", r.storno && "[&>td]:text-red-700")}>
      <SheetTd tone={tone} className="whitespace-nowrap">
        {canOpen ? <Link href={`/receipts/${r.receiptId}`} prefetch={false} title={`${r.docNo} hujjatini ochish`} className="font-medium hover:underline">{opAt(r.date, r.createdAt, dateRu)}</Link> : <span className="font-medium">{opAt(r.date, r.createdAt, dateRu)}</span>}
        {r.storno
          ? <span className="ml-1.5 text-[11px] font-semibold">{`Bekor qilish ${r.docNo}`}</span>
          : <span className="ml-1.5 text-[11px] text-slate-400">{r.docNo}</span>}
        {r.cancelled && <span className="ml-1.5" title="Kirim bekor qilingan"><Badge color="red" dot={false}>bekor qilingan</Badge></span>}
        {canEdit && !r.cancelled && !r.storno && (
          <Link href={`/receipts/${r.receiptId}?tahrir=1#rekvizit`} prefetch={false} title={`${r.docNo}: rekvizitlarni tahrirlash (TTN, manzil, izoh…)`} aria-label={`${r.docNo} rekvizitlarini tahrirlash`}
            className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-md align-middle text-slate-400 hover:bg-slate-100 hover:text-slate-900">
            <Pencil size={13} />
          </Link>
        )}
      </SheetTd>
      <SheetTd tone={tone} className="sticky left-0 z-[1] min-w-[180px] bg-white font-medium text-slate-900 group-hover:bg-slate-50">{r.material}</SheetTd>
      <SheetTd tone={tone} center className="whitespace-nowrap">{r.waybillNo ?? <span className="text-slate-400">—</span>}</SheetTd>
      <SheetTd tone={tone} center>{unitShort(r.unit)}</SheetTd>
      <SheetTd tone={tone} right>{fmtNum(r.qty, 3)}</SheetTd>
      <SheetTd tone={tone} className="whitespace-nowrap">{r.supplier}</SheetTd>
      <SheetTd tone={tone} className="whitespace-nowrap">{r.recipient}</SheetTd>
      <SheetTd tone={tone} className="whitespace-nowrap">{r.autoIssueTo
        ? <span className="inline-flex items-center gap-1 font-medium text-red-700"><ArrowUpFromLine size={13} aria-hidden />{r.autoIssueTo}</span>
        : <span className="text-slate-400">—</span>}</SheetTd>
      <SheetTd tone={tone} center><PayChip p={r.payment} /></SheetTd>
      <SheetTd tone={tone} right muted={!r.delivery}>{r.delivery ? money(r.delivery) : "—"}</SheetTd>
      <SheetTd tone={tone} right>{money(r.price)}</SheetTd>
      <SheetTd tone={tone} right>{money(r.sum)}</SheetTd>
      <SheetTd tone={tone} right muted={!r.vat}>{money(r.vat)}{r.vatRate > 0 && <span className="ml-1 text-[11px] text-slate-400">{r.vatRate}%</span>}</SheetTd>
      <SheetTd tone={tone} right strong>{money(r.total)}</SheetTd>
      <SheetTd tone={tone}><Clip text={r.address} /></SheetTd>
      <SheetTd tone={tone} className="whitespace-nowrap">{r.buyer ?? <span className="text-slate-400">—</span>}</SheetTd>
      <SheetTd tone={tone}><Clip text={noteText(r)} w="max-w-[240px]" /></SheetTd>
      <SheetTd tone={tone}><Clip text={r.carrier} w="max-w-[160px]" /></SheetTd>
      <SheetTd tone={tone}><Clip text={r.loadedFrom} w="max-w-[160px]" /></SheetTd>
    </SheetTr>
  );
}
