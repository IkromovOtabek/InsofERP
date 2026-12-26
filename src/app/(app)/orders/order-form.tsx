"use client";

import { X, Plus, Search, Split, History, UserPlus, Users, ShieldAlert, ChevronDown, FileSignature, Truck, Star, Wallet, FileText, Check, Smartphone, Building2 } from "lucide-react";
import { AddressPicker, type SavedPlace } from "@/components/address-picker";
import { fmtNum, isoDate, moneyShort, date as fmtDate } from "@/lib/format";
import { startTransition, useActionState, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createOrder } from "./actions";
import { customerDefaults, type CustomerDefaults } from "./customer-defaults-action";
import { TripPlanPanel } from "./trip-plan-panel";
import { lookupAppByPhone } from "../customers/app-actions";
import { SimilarCustomers, useSimilarCustomers } from "@/components/similar-customers";
import { Badge, Button, Callout, Field, FormError, InfoButton, Input, LinkButton, Textarea, FormActions } from "@/components/ui";
import { ProductPicker, type CatalogGroup, type CatalogProduct } from "@/components/product-picker";
import type { ProductCreate } from "@/lib/catalog";
import { ProductField } from "@/components/product-field";
import { MoneyInput } from "@/components/money-input";
import { BlockField } from "@/components/site-blocks";
import type { BrigadeStockMap } from "@/lib/brigade-stock-source";
import { BrigadeSourceCell, BrigadeSourceToggle, SourceSplitEditor, partsSum, type SplitPart } from "./brigade-source";
import { ndsOf } from "@/lib/nds";
import { cn } from "@/lib/utils";
import { BruSelect, LoadSelect, type BruOpt } from "./bru-select";

type Product = CatalogProduct;
export type CustomerOpt = {
  id: string; name: string; phone: string | null; inn: string | null; address: string | null;
  since: number; // mijoz ro'yxatga olingan vaqt (ms)
  limit: number; used: number; free: number; debt: number; blacklisted: boolean;
  contracted: boolean; // mijoz bilan shartnoma tuzilgan (bekor qilinmagan shartnomali zayavkasi bor)
  bought: number; // bizdan olgan mahsulot summasi (qabul qilingan zayavkalar)
  orders: number; // qabul qilingan zayavkalar soni
  paid: number; // hozirgacha to'lagan summa
  lastOrderAt: number | null; // so'nggi zayavka sanasi (ms)
  stars: 0 | 1 | 2 | 3 | 4 | 5; // ishonch reytingi, 0 — yangi mijoz
  label: string;
  sites: SitePlace[]; // faol obyektlari — oxirgi zayavka ochilgani birinchi
};
/** Mijoz obyekti va uning bloklari (A blok, B blok… — obyekt ichidagi binolar) */
export type SitePlace = SavedPlace & { blocks: string[] };
/** Manzil bo'yicha obyekt — serverdagi `ensureSite` bilan bir xil taqqoslash (bo'sh joylar, katta-kichik harf) */
const normAddr = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
export const siteByAddress = (sites: SitePlace[], address: string) => sites.find((x) => normAddr(x.address) === normAddr(address)) ?? null;

/** Mijoz tanlanganda «Obyekt»ga tushadigan manzil: so'ralgan obyekt → oxirgi ishlatilgan obyekt → mijoz manzili. */
function defaultSite(c: CustomerOpt | null, siteId?: string): { address: string; lat: number | null; lng: number | null } | null {
  if (!c) return null;
  const s = c.sites.find((x) => x.id === siteId) ?? c.sites[0];
  if (s) return s;
  return c.address ? { address: c.address, lat: null, lng: null } : null;
}
/**
 * Har bir mahsulot bo'yicha joriy qoldiq (sklad xodimi ma'lumoti):
 * kind="piece" — hovlidagi dona mahsulot (Sklad → Ishlab chiqarish imkoni; erkin/band), kind="concrete" — beton (zakaz olingach tayyorlanadi,
 * shuning uchun tayyor qoldiq emas, xomashyo yetishi hisobga olinadi).
 * canMake — hozirgi xomashyo qoldig'i bilan retsept bo'yicha yana qancha ishlab chiqarish mumkin.
 */
export type ProductStock = Record<string, { free: number; total: number; owned: number; canMake: number | null; by: string | null; kind: "piece" | "concrete" }>;
const rowsSig = (rs: Row[]) => rs.map((r) => [r.productId, r.qtyM3, r.price, r.nds, r.bru, r.load, r.src, r.parts?.length ?? 0].join("|")).join(";");
/** `price` — kelishilgan narx (NDS'siz); `nds` — shu narxga NDS 12% qo'shilsinmi. */
type Row = {
  key: number; productId: string; qtyM3: string; price: string; nds: boolean; /** Obyekt bloki nomi, "" — blokka bog'lanmagan */ block: string;
  /** «Brigadadan olish» belgilangan va qaysi brigada omboridan (dona mahsulot) */ src: boolean; srcId: string;
  /** Beton qatori — qaysi BRU dan (majburiy) */ bru: string;
  /** Dona qatori — ortish joyi brigadasi (majburiy) */ load: string;
  /**
   * «Qayerdan chiqadi» taqsimoti (bo'sh — qator bitta manbadan): dona — brigada omborlari / umumiy, beton — BRU lar.
   * Saqlanganda har bo'lak alohida zayavka qatori; `qtyM3` — bo'laklar jami.
   */
  parts?: SplitPart[] | null;
};
export type CashAccountOpt = { id: string; name: string; type: "CASH" | "BANK" };

const money = (n: number) => `${fmtNum(n)} so'm`;

/**
 * Uzun zayavka formasida Enter yashirin «Saqlash» bo'lib ishlamasin (brauzer odati): xodim Excel'dagidek soni yozib
 * Enter bosadi — zayavka qoralama bo'lib saqlanib, forma yopilib ketardi. Saqlash faqat tugma bilan.
 * Katakning o'z Enter'i (mahsulot ro'yxatidan tanlash) ishlayveradi — bu faqat yuborishni to'xtatadi.
 */
export const blockEnterSubmit = (e: React.KeyboardEvent<HTMLFormElement>) => {
  if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
};

/**
 * Yuborish `onSubmit` + `startTransition` orqali (`stock/rasxod` dagi kabi): `<form action>` bo'lsa React 19 xato bilan
 * qaytgan action'dan keyin ham formani reset qiladi — narxlar, izoh, sana o'chib, xodim hammasini qaytadan terardi.
 * Spravochnik oynasidagi ichki forma (portal orqali shu yerga ko'tariladi) — unga tegilmaydi.
 */
export const submitKeepingState = (action: (fd: FormData) => void) => (e: React.FormEvent<HTMLFormElement>) => {
  if (e.target !== e.currentTarget) return;
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  startTransition(() => action(fd));
};

/** Ishonch reytingi: 5 yulduz, to'ldirilgani — reyting. 0 yulduz — hali xarid qilmagan yangi mijoz. */
export function Stars({ n, size = 13 }: { n: number; size?: number }) {
  return (
    <span className="inline-flex items-center gap-px" title={`${n} / 5`} aria-label={`${n} yulduz`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} className={i <= n ? "fill-amber-400 text-amber-400" : "text-slate-300"} />)}
    </span>
  );
}

const daysAgo = (ms: number | null) => (ms == null ? null : Math.max(0, Math.floor((Date.now() - ms) / 86400000)));
const agoText = (ms: number | null) => {
  const d = daysAgo(ms);
  if (d == null) return "—";
  if (d === 0) return "bugun";
  if (d === 1) return "kecha";
  if (d < 30) return `${d} kun oldin`;
  if (d < 365) return `${Math.floor(d / 30)} oy oldin`;
  return `${Math.floor(d / 365)} yil oldin`;
};

function CustomerPicker({ customers, value, onChange }: { customers: CustomerOpt[]; value: CustomerOpt | null; onChange: (c: CustomerOpt | null) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const all = t ? customers.filter((c) => [c.name, c.phone ?? "", c.inn ?? ""].some((x) => x.toLowerCase().includes(t))) : customers;
    // Ishonchli va ko'p xarid qilgan mijozlar yuqorida; qora ro'yxatdagilar pastda
    return [...all].sort((a, b) => Number(a.blacklisted) - Number(b.blacklisted) || b.stars - a.stars || b.bought - a.bought || a.name.localeCompare(b.name)).slice(0, 30);
  }, [customers, q]);

  return (
    <div className="relative">
      <input type="hidden" name="customerId" value={value?.id ?? ""} />
      {value ? (
        <div className={cn("flex items-center justify-between gap-3 rounded-lg border px-3 py-2", value.blacklisted ? "border-red-300 bg-red-50" : "border-slate-200 bg-slate-50")}>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-slate-900">{value.name}</span>
              <Stars n={value.stars} />
              <span className="hidden text-xs text-slate-500 sm:inline">{value.label}</span>
              {value.blacklisted && <Badge color="red">Qora ro&apos;yxat</Badge>}
              {value.contracted && <Badge color="blue">Shartnoma</Badge>}
            </div>
            <div className="truncate text-xs text-slate-500">{[value.phone, value.inn && `INN ${value.inn}`].filter(Boolean).join(" · ") || "—"}</div>
          </div>
          <button type="button" onClick={() => { onChange(null); setQ(""); setOpen(true); }} className="shrink-0 text-xs font-medium text-slate-600 hover:underline">O'zgartirish</button>
        </div>
      ) : (
        <div className="relative">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Mijozni qidiring: nomi, telefon, INN" className="pl-9 pr-9" autoComplete="off" />
          <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          {open && (
            <div className="absolute z-20 mt-1 max-h-80 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
              {list.length === 0 && <div className="px-3 py-2 text-sm text-slate-500">Topilmadi. Pastdagi &quot;Yangi mijoz&quot; orqali qo&apos;shing.</div>}
              {list.map((c) => (
                <button type="button" key={c.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(c); setOpen(false); }}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-slate-50">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-slate-900">{c.name}</span>
                      {c.blacklisted ? <Badge color="red" dot={false}>Qora ro&apos;yxat</Badge> : c.orders === 0 ? <Badge color="blue" dot={false}>Yangi</Badge> : null}{c.contracted && <Badge color="blue" dot={false}>Shartnoma</Badge>}
                    </div>
                    <div className="truncate text-xs text-slate-500">{[c.phone, c.inn && `INN ${c.inn}`].filter(Boolean).join(" · ") || "—"}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="flex items-center justify-end gap-1.5"><Stars n={c.stars} /><span className="text-[11px] text-slate-500">{c.label}</span></div>
                    <div className="text-xs text-slate-500">
                      {c.orders > 0 ? <>xarid <span className="font-medium text-slate-900">{moneyShort(c.bought)}</span> · {c.orders} ta</> : <span className="text-slate-400">hali xarid yo&apos;q</span>}
                      {c.debt > 0 && <span className="text-amber-700"> · qarz {moneyShort(c.debt)}</span>}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Sayt arizasidan (`/leads` → "Zayavka ochish") kelgan boshlang'ich ma'lumot. */
export type OrderPrefill = { productId?: string | null; qty?: number | null; address?: string | null; note?: string | null; /** amoCRM kelishuvi (`?amo=`) — zayavka unga bog'lanadi */ amoDealId?: string | null; /** CRM aloqasi (`?crm=`) */ crmContactId?: string | null };

/** Kichik tanlov tugmalari (blanka ichida): «Kerak | Yo'q», «Naqd | Perechisleniye | Qarzga»… */
type SegOpt<T> = { v: T; l: string; danger?: boolean; disabled?: boolean };
function Seg<T extends string | boolean>({ value, options, onChange, label }: { value: T | null; options: SegOpt<T>[]; onChange: (v: T) => void; label: string }) {
  return (
    <span role="group" aria-label={label} className="inline-flex divide-x divide-slate-300 overflow-hidden rounded-md border border-slate-300 bg-white align-middle text-xs font-semibold not-italic">
      {options.map((o) => (
        <button key={String(o.v)} type="button" aria-pressed={value === o.v} disabled={o.disabled} onClick={() => onChange(o.v)}
          className={cn("px-2.5 py-1 transition disabled:cursor-not-allowed disabled:opacity-40",
            value === o.v ? (o.danger ? "bg-red-600 text-white" : "bg-[#25236b] text-white") : "text-slate-600 hover:bg-slate-100")}>
          {o.l}
        </button>
      ))}
    </span>
  );
}

/** Mahsulot qatori ostidagi qisqa qoldiq izohi: beton — xomashyodan qancha chiqadi, dona — hovlidagi erkin qoldiq. */
function StockNote({ st, need, unit }: { st?: ProductStock[string]; need: number; unit: string }) {
  if (!st) return <div className="text-[11px] text-slate-400">Sklad ma&apos;lumoti yo&apos;q</div>;
  if (st.kind === "concrete") {
    if (st.canMake == null) return <div className="text-[11px] text-slate-400">Retsept kiritilmagan — xomashyo yetishi hisoblanmaydi</div>;
    const short = need > 0 && st.canMake < need;
    return <div className={cn("text-[11px]", short ? "text-red-600" : "text-slate-500")}>Xomashyodan {fmtNum(st.canMake)} {unit} chiqadi{short ? ` — yana ${fmtNum(need - st.canMake)} ${unit} lik xomashyo kerak` : ""}</div>;
  }
  const short = Math.max(0, need - st.free);
  const canMake = st.canMake ?? 0;
  const enough = short === 0 || (st.canMake != null && canMake >= short);
  return (
    <div className={cn("text-[11px]", short > 0 && !enough ? "text-red-600" : short > 0 ? "text-amber-700" : "text-slate-500")}>
      Hovlida erkin {fmtNum(st.free)} {unit}{st.canMake != null ? `, xomashyodan yana ${fmtNum(canMake)}` : ""}
      {short > 0 && (enough ? ` — ${fmtNum(short)} ${unit} ishlab chiqariladi` : st.canMake == null ? ` — ${fmtNum(short)} ${unit} yetishmaydi` : ` — xomashyo yetmaydi`)}
    </div>
  );
}

/**
 * Yangi zayavka — «Hujjat ko'rinishi»: mijozga beriladigan tijorat taklifi blankasi ko'rinishida to'ldiriladi
 * (rekvizitlar, mijoz bloki, QQS ustunli jadval, dastavka qatori, to'lov va bosh to'lov). Dizayn manbasi:
 * `docs/design/zayavka-shablonlar.html`; oldingi forma — `git tag zayavka-forma-eski`.
 */
export function OrderForm({ customers, products, groups, canCreateProduct, stock, brigadeStock = {}, preselectCustomer, preselectSite, contractAccept, geoSearch, prefill, newCustomerLimit = 0, docHeader, managerName, brus = [], loadBrigades = [] }: { customers: CustomerOpt[]; products: Product[]; groups: CatalogGroup[]; canCreateProduct: ProductCreate; stock: ProductStock; /** «Brigadadan olish»: mahsulot → brigada omborlari (erkin qoldiq bilan) */ brigadeStock?: BrigadeStockMap; cashAccounts?: CashAccountOpt[]; preselectCustomer?: string; /** Mijoz kartasidagi obyektdan ochilgan zayavka (`?site=`) */ preselectSite?: string; contractAccept: string; geoSearch: boolean; prefill?: OrderPrefill; /** Yangi mijozga standart kredit limiti (Sozlamalar → Limitlar) */ newCustomerLimit?: number; /** Blanka sarlavhasi: nom, rasm, rekvizitlar (serverda yig'iladi) */ docHeader?: ReactNode; /** Zayavkani ochayotgan xodim — «Menejer» */ managerName: string; /** Faol BRU lar — beton qatorida tanlanadi */ brus?: BruOpt[]; /** Faol brigadalar (BRU emas) — dona qatorining ortish joyi */ loadBrigades?: BruOpt[] }) {
  const [state, action, pending] = useActionState(createOrder, undefined);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  // "Yangi mijoz" telefoni ilovada ro'yxatdan o'tganmi — saqlanganda hisob o'zi ulanadi, sotuvchi buni oldindan ko'radi
  const [appHint, setAppHint] = useState<{ fullName: string | null; orgName: string; registered: boolean } | null>(null);
  const checkApp = (phone: string) => {
    setAppHint(null);
    if (phone.replace(/\D/g, "").length < 9) return;
    void lookupAppByPhone(phone).then((r) => setAppHint(r && r.registered ? r : null)).catch(() => setAppHint(null));
  };
  // Yangi mijoz yozilayotganda o'xshash kartalar — bosilsa «Mavjud mijoz»ga o'tib, o'shani tanlaydi
  const { list: similar, check: checkSimilar } = useSimilarCustomers();
  const onNewBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const fd = e.currentTarget.form ? new FormData(e.currentTarget.form) : null;
    checkSimilar(String(fd?.get("newName") ?? ""), String(fd?.get("newPhone") ?? ""));
  };
  const [customer, setCustomer] = useState<CustomerOpt | null>(customers.find((c) => c.id === preselectCustomer) ?? null);
  // Mijoz tanlanganda — har mahsulotga shu mijozning oxirgi narxi (QQS'siz, oxirgi zayavkadan). Narx katagiga tushadi
  // (spravochnik narxi o'zgartirilmagan bo'lsa); katak tepasida spravochnik (katalog) narxi, ostida — oxirgi narx qayerdan
  const [lastInfo, setLastInfo] = useState<{ id: string; d: CustomerDefaults } | null>(null);
  const custId = customer?.id ?? null;
  const last = lastInfo && lastInfo.id === custId ? lastInfo.d : null;
  const lastPriceOf = (productId: string) => { const v = last?.prices[productId]; return v != null ? String(v) : null; };
  // «Obyekt» katagi mijoz almashganda qayta ochiladi (key) va uning obyekti bilan to'ladi;
  // obyekti ham, manzili ham yo'q mijozda yozilgan manzil o'chmaydi. Birinchi ochilishda ariza/amoCRM manzili (prefill) ustun.
  const [site, setSite] = useState(() => (prefill?.address ? { address: prefill.address, lat: null, lng: null } : defaultSite(customer, preselectSite)));
  const [siteKey, setSiteKey] = useState(0);
  // «Obyekt» katagidagi joriy manzil — shu bo'yicha mijozning obyekti va uning bloklari topiladi
  const [addr, setAddr] = useState(site?.address ?? "");
  const [blocksOn, setBlocksOn] = useState(false);
  // To'lov turi: naqd (kassa) / perechisleniye (bank) — oldindan to'lov (`payment=prepay`), qarzga — kredit limitdan
  const [kind, setKind] = useState<"cash" | "bank" | "credit">("cash");
  const payment: "prepay" | "credit" = kind === "credit" ? "credit" : "prepay";
  // Qarzga zayavkada QQS ixtiyoriy: «QQS 12%» tugmasi bosilsa QQS ustunlari chiqadi va hisoblanadi
  const [creditVat, setCreditVat] = useState(false);
  // Qarzga zayavkadagi bosh to'lov qanday keladi (sukut — naqd)
  const [depMethod, setDepMethod] = useState<"CASH" | "BANK">("CASH");
  const [prepay, setPrepay] = useState("");
  const [hasDeposit, setHasDeposit] = useState(false);
  const [dateKnown, setDateKnown] = useState(true); // «Aniq emas» — qoralamada keyin belgilanadi
  // Reys va transport hisobi uchun: tanlangan sana va zavoddan masofa (AddressPicker hisoblaydi)
  const [deliveryDay, setDeliveryDay] = useState(() => isoDate(new Date(Date.now() + 86400000)));
  const [distance, setDistance] = useState<{ km: number; source: "ROUTE" | "LINE" } | null>(null);
  const [contract, setContract] = useState(false); // "Shartnoma qilish" belgilanganmi
  const [contractAmount, setContractAmount] = useState("");
  const [needsPump, setNeedsPump] = useState(false);
  const [isUrgent, setIsUrgent] = useState(false);
  // Dastavka — jadvaldagi alohida qator: reyslar soni × bitta reys narxi (+ QQS); serverga jami summa boradi
  const [needsDelivery, setNeedsDelivery] = useState(true);
  const [trips, setTrips] = useState("1");
  const [tripPrice, setTripPrice] = useState("");
  const [tripNds, setTripNds] = useState(false);
  // Arizadan kelgan mahsulot ro'yxatda bo'lsa — birinchi qator shu bilan to'ldiriladi
  const firstProduct = products.find((p) => p.id === prefill?.productId) ?? products[0];
  const defBru = brus.length === 1 ? brus[0]!.id : "";
  const [rows, setRows] = useState<Row[]>([{ key: 1, productId: firstProduct?.id ?? "", qtyM3: firstProduct && firstProduct.id === prefill?.productId && prefill?.qty ? String(prefill.qty) : "", price: firstProduct?.price ?? "0", nds: false, block: "", src: false, srcId: "", bru: defBru, load: "" }]);
  const [pickFor, setPickFor] = useState<number | null>(null); // qaysi qator uchun spravochnik ochiq
  // Qatorlar mijozning oxirgi zayavkasidan to'ldirilgan bo'lsa — jadval tepasida izoh va «Tozalash»
  // Effekt ichida joriy qatorlarni ko'rish uchun (mijoz ma'lumoti kelganda forma hali bo'shmi)
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; });
  /** Avto-to'ldirilgan qatorlar izi (blokdan tashqari) — o'zgartirilmagan bo'lsa boshqa mijoz tanlanganda almashtiriladi */
  const autoSig = useRef<string | null>(null);
  const [filledFrom, setFilledFrom] = useState<{ customerId: string; orderNo: string; date: string } | null>(null);
  const clearRows = () => {
    setRows([{ key: Date.now(), productId: products[0]?.id ?? "", qtyM3: "", price: products[0]?.price ?? "0", nds: showVat, block: "", src: false, srcId: "", bru: defBru, load: "" }]);
    setFilledFrom(null);
  };

  // Mahsulot yonidagi qoldiq izohi: beton — xomashyodan qancha chiqadi, dona mahsulot — hovlidagi erkin qoldiq
  const stockHint = (x: Product) => {
    const st = stock[x.id];
    if (!st) return null;
    return st.kind === "piece"
      ? `erkin ${fmtNum(st.free)}${st.canMake != null ? `, yana ${fmtNum(st.canMake)}` : ""} ${x.unit}`
      : st.canMake != null ? `xomashyodan ${fmtNum(st.canMake)} ${x.unit}` : null;
  };

  useEffect(() => {
    if (!custId) return;
    let live = true;
    void customerDefaults(custId).then((d) => {
      if (!live || !d) return;
      setLastInfo({ id: custId, d });
      // Forma hali bo'sh (hech bir qatorda soni yozilmagan) — mijozning oxirgi zayavkasi qatorlarga tushadi: mahsulot, soni,
      // narx, QQS, blok, BRU; nasos va dastavka ham. Sotuvchi faqat farqini o'zgartiradi. Yozib bo'lingan forma buzilmaydi.
      const lastItems = (d.lastOrder?.items ?? []).filter((i) => products.some((p) => p.id === i.productId));
      // Oldingi mijozdan avto-to'ldirilgan va o'zgartirilmagan qatorlar ham almashtiriladi (bloklar mijoz almashganda tozalanadi)
      const fresh = !rowsRef.current.some((r) => Number(r.qtyM3) > 0) || (autoSig.current != null && rowsSig(rowsRef.current) === autoSig.current);
      if (!fresh) autoSig.current = null;
      if (fresh && d.last && lastItems.length) {
        const next: Row[] = lastItems.map((i, n) => ({
          key: Date.now() + n, productId: i.productId, qtyM3: String(i.qty), price: String(i.price), nds: i.nds, block: i.block,
          src: false, srcId: "", bru: brus.some((b) => b.id === i.bruId) ? i.bruId : defBru, load: loadBrigades.some((b) => b.id === i.loadBrigadeId) ? i.loadBrigadeId : "", parts: null,
        }));
        autoSig.current = rowsSig(next);
        setRows(next);
        setFilledFrom({ customerId: custId, ...d.last });
        setNeedsPump(!!d.lastOrder?.needsPump);
        setNeedsDelivery(d.lastOrder?.needsDelivery ?? true);
        return;
      }
      if (fresh && autoSig.current != null) { clearRows(); autoSig.current = null; } // yangi mijozning zayavkasi yo'q
      // Spravochnik narxida turgan (qo'lda o'zgartirilmagan) qatorlar — mijozning oxirgi narxiga
      setRows((rs) => rs.map((r) => {
        const lp = d.prices[r.productId];
        const cat = products.find((p) => p.id === r.productId)?.price ?? "0";
        return lp != null && (!r.price || r.price === "0" || r.price === cat) ? { ...r, price: String(lp) } : r;
      }));
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- faqat mijoz almashganda; brus/defBru o'zgarmaydi
  }, [custId, products]);
  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const setAllNds = (on: boolean) => { setRows((rs) => rs.map((r) => ({ ...r, nds: on }))); setTripNds(on); };

  /**
   * To'lov turi: perechisleniyeda barcha qatorlarga (dastavkaga ham) QQS 12% qo'shiladi; naqdda QQS hisoblanmaydi —
   * ustunlari ham ko'rinmaydi; qarzga — QQS'siz boshlanadi, «QQS 12%» tugmasi bilan yoqiladi.
   */
  const pickPayment = (v: "cash" | "bank" | "credit") => {
    setKind(v);
    setCreditVat(false);
    setAllNds(v === "bank");
  };
  const toggleCreditVat = () => { const on = !creditVat; setCreditVat(on); setAllNds(on); };
  const showVat = kind === "bank" || (kind === "credit" && creditVat);
  // Server uchun bosh to'lov usuli: naqd/perechisleniye — o'zi; qarzga — bosh to'lov bo'lsa tanlangani, bo'lmasa yuborilmaydi
  const payMethod = kind === "cash" ? "CASH" : kind === "bank" ? "BANK" : hasDeposit && Number(prepay) > 0 ? depMethod : null;
  // Izohlar uchun: bosh to'lov qaysi yo'l bilan keladi (summa hali kiritilmagan bo'lsa ham)
  const depBank = kind === "bank" || (kind === "credit" && depMethod === "BANK");
  // Mahsulot almashsa «Brigadadan olish» tanlovi tushadi — boshqa mahsulotning omborlari boshqa
  const onProduct = (key: number, productId: string) =>
    update(key, { productId, price: lastPriceOf(productId) ?? products.find((p) => p.id === productId)?.price ?? "0", src: false, srcId: "", parts: null });
  /** «Brigadadan olish»: yoqilganda erkin qoldig'i eng ko'p brigada tanlanadi */
  const toggleSource = (r: Row, on: boolean) => {
    const srcId = on ? (brigadeStock[r.productId]?.[0]?.brigadeId ?? "") : "";
    update(r.key, { src: on, srcId, ...(on && !r.load && loadBrigades.some((b) => b.id === srcId) ? { load: srcId } : {}) });
  };
  /** Boshqa qatorlar shu mahsulotdan brigadalar bo'yicha olgani — katakdagi «erkin» shu ayirilib ko'rsatiladi */
  const takenFor = (r: Row) => {
    const t: Record<string, number> = {};
    for (const x of rows) {
      if (x.key === r.key || x.productId !== r.productId) continue;
      if (x.parts) { for (const p of x.parts) if (p.src) t[p.src] = (t[p.src] ?? 0) + (Number(p.qty) || 0); }
      else if (x.src && x.srcId) t[x.srcId] = (t[x.srcId] ?? 0) + (Number(x.qtyM3) || 0);
    }
    return t;
  };
  /** «Qayerdan chiqadi»: qatorni bir nechta brigada / BRU ga bo'lish — joriy manba birinchi bo'lak, ikkinchisi bo'sh */
  const startSplit = (r: Row, concrete: boolean) => {
    const first = concrete ? r.bru : r.src ? r.srcId : "";
    const second = concrete
      ? brus.find((b) => b.id !== (first || brus[0]?.id))?.id ?? ""
      : (brigadeStock[r.productId] ?? []).find((b) => b.brigadeId !== first && b.free > 0)?.brigadeId ?? "";
    update(r.key, { parts: [{ key: 1, src: first, qty: r.qtyM3 }, { key: 2, src: second, qty: "" }] });
  };
  /** Bo'laklar o'zgardi: bittasi qolsa — qator yana oddiy (o'sha manba bilan) */
  const setParts = (r: Row, concrete: boolean, parts: SplitPart[]) => {
    if (parts.length > 1) return update(r.key, { parts, qtyM3: String(partsSum(parts)) });
    const p = parts[0];
    update(r.key, { parts: null, qtyM3: p ? p.qty : r.qtyM3, ...(concrete ? { bru: p?.src ?? r.bru } : { src: !!p?.src, srcId: p?.src ?? "" }) });
  };
  /** Tanlangan brigadada yetmasa: qatordan `qty` ajratilib, ostiga boshqa brigadadan olinadigan yangi qator */
  const splitSource = (key: number, brigadeId: string, qty: number) => setRows((rs) => {
    const i = rs.findIndex((x) => x.key === key);
    const cur = rs[i];
    if (!cur) return rs;
    const keep = Math.max(0, Math.round(((Number(cur.qtyM3) || 0) - qty) * 1000) / 1000);
    return [...rs.slice(0, i), { ...cur, qtyM3: String(keep) }, { ...cur, key: Date.now(), qtyM3: String(Math.round(qty * 1000) / 1000), srcId: brigadeId }, ...rs.slice(i + 1)];
  });
  const showSource = rows.some((r) => r.src && !r.parts);

  // Narx katagida QQS'siz narx turadi; QQS belgilangan qatorda soliq ustiga qo'shiladi (server ham shunday saqlaydi)
  const lineOf = (qty: string, price: string, nds: boolean) => {
    const sum = (Number(qty) || 0) * (Number(price) || 0);
    const vat = showVat && nds ? (Number(qty) || 0) * ndsOf(Number(price) || 0) : 0;
    return { sum, vat, total: sum + vat };
  };
  const lines = rows.map((r) => lineOf(r.qtyM3, r.price, r.nds));
  const fee = needsDelivery ? lineOf(trips, tripPrice, tripNds) : { sum: 0, vat: 0, total: 0 };
  const sumNoNds = lines.reduce((s, l) => s + l.sum, 0) + fee.sum;
  const ndsSum = lines.reduce((s, l) => s + l.vat, 0) + fee.vat;
  const total = sumNoNds + ndsSum; // mijoz to'laydigan summa — limit, bosh to'lov va shartnoma shu bo'yicha
  const units = new Set(rows.map((r) => products.find((p) => p.id === r.productId)?.unit ?? "m³"));
  const totalQty = rows.reduce((s, r) => s + (Number(r.qtyM3) || 0), 0);
  const tomorrow = isoDate(new Date(Date.now() + 86400000));
  const minDate = isoDate(new Date(Date.now() - 86400000)); // server ham kechagidan oldingi sanani qabul qilmaydi
  const prepayN = hasDeposit ? Number(prepay) || 0 : 0;
  const remaining = Math.max(0, total - prepayN);
  // Limitga faqat «Qarzga» zayavka tushadi: naqd/perechisleniyeda pul yetkazilgandan keyin keladi (`orderExposure`)
  const overLimit = mode === "existing" && customer && payment === "credit" ? customer.used + total > customer.limit : false;
  // Qora ro'yxat (kredit limiti yo'q/to'lgan): faqat «Qarzga» yopiq — naqd/perechisleniye zayavka ochilaveradi
  const noCredit = mode === "existing" && !!customer?.blacklisted;
  const blocked = noCredit && payment === "credit";
  const contractN = Number(contractAmount) || 0;
  const contractLeft = contractN - total; // shartnoma summasidan zayavka summasi ayirilgan qoldiq

  // Obyekt bloklari: tanlangan obyektniki + qatorlarda yangi yozilgani. Ustun — obyektda blok bo'lsa yoki qo'lda yoqilsa
  const curSite = mode === "existing" && customer ? siteByAddress(customer.sites, addr) : null;
  const siteBlocks = curSite?.blocks ?? [];
  const blockOpts = [...new Set([...siteBlocks, ...rows.map((r) => r.block.trim()).filter(Boolean)])];
  const showBlocks = blocksOn || siteBlocks.length > 0 || rows.some((r) => r.block.trim());

  const cell = "border border-slate-300 px-2 py-1";
  const th = `${cell} bg-slate-100 text-center font-serif text-[13px] font-bold italic leading-tight text-[#2f6fc9]`;
  const num = `${cell} text-right font-serif italic tabular-nums whitespace-nowrap`;
  const cols = (showVat ? 8 : 6) + (showBlocks ? 1 : 0) + (showSource ? 1 : 0);
  const lbl = "text-right font-serif text-[13px] font-bold italic text-slate-900";

  const pickCustomer = (c: CustomerOpt | null) => {
    setCustomer(c);
    const d = c && c.id !== customer?.id ? defaultSite(c) : null;
    if (d) { setSite(d); setSiteKey((k) => k + 1); }
    // Boshqa mijozning obyekti — eski obyekt bloklari qatorlarda qolmasin
    if (c?.id !== customer?.id) setRows((rs) => rs.map((r) => ({ ...r, block: "" })));
    // Kredit limiti yo'q mijoz: to'lov turi darhol "naqd" va bosh to'lov ochiq — sotuvchi summani kiritadi
    if (c?.blacklisted) { if (kind === "credit") pickPayment("cash"); setHasDeposit(true); }
  };
  return (
    // Katakda Enter formani yubormasin: soni yozib Enter bosilsa zayavka chala holda saqlanib, sahifa yopilardi
    <form onSubmit={submitKeepingState(action)} onKeyDown={blockEnterSubmit} className="space-y-4">
      <FormError error={state?.error} />
      <input type="hidden" name="customerMode" value={mode} />
      <input type="hidden" name="payment" value={payment} />
      {payMethod && <input type="hidden" name="payMethod" value={payMethod} />}
      {needsPump && <input type="hidden" name="needsPump" value="on" />}
      {isUrgent && <input type="hidden" name="isUrgent" value="on" />}
      {needsDelivery && <input type="hidden" name="needsDelivery" value="on" />}
      <input type="hidden" name="deliveryFee" value={needsDelivery ? String(Math.round(fee.total * 100) / 100) : "0"} />

      {/* ═══ Blanka ═══ */}
      <div className="rounded-(--radius-card) border border-slate-200/80 bg-white p-4 shadow-(--shadow-card) sm:p-6">
        {docHeader}

        {/* ── Sarlavha va mijoz bloki ── */}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:items-start">
          <div>
            <div className="font-serif text-base font-bold italic text-slate-900">Zayavka</div>
            <div className="font-serif text-[13px] font-bold italic text-slate-700">{fmtDate(new Date())}</div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">Nasos <Seg label="Nasos" value={needsPump} onChange={setNeedsPump} options={[{ v: true, l: "Kerak" }, { v: false, l: "Yo'q" }]} /></span>
              <span className="inline-flex items-center gap-1.5">Ustuvorlik <Seg label="Ustuvorlik" value={isUrgent} onChange={setIsUrgent} options={[{ v: true, l: "Zarur", danger: true }, { v: false, l: "Oddiy" }]} /></span>
            </div>
          </div>

          <div className="grid w-full max-w-[460px] grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center lg:justify-self-end">
            <span className={lbl}>{kind === "cash" ? "Mijoz:" : "Firma:"}</span>
            <div className="min-w-0">
              <div className="mb-1 flex justify-end gap-3 text-[11px] font-medium">
                <button type="button" onClick={() => setMode("existing")} className={cn("inline-flex items-center gap-1", mode === "existing" ? "text-slate-900 underline" : "text-slate-500 hover:text-slate-800")}><Users size={12} /> Mavjud mijoz</button>
                <button type="button" onClick={() => setMode("new")} className={cn("inline-flex items-center gap-1", mode === "new" ? "text-slate-900 underline" : "text-slate-500 hover:text-slate-800")}><UserPlus size={12} /> Yangi mijoz</button>
              </div>
              {mode === "existing" ? (
                <CustomerPicker customers={customers} value={customer} onChange={pickCustomer} />
              ) : (
                <Input name="newName" placeholder={kind === "cash" ? "Mijoz nomi" : "Firma nomi"} required aria-label="Yangi mijoz nomi" onBlur={onNewBlur} />
              )}
            </div>

            {/* Naqd to'lovda — kim olib ketishi / to'laydigan odamning ismi; perechisleniye va qarzga — firma, ism shart emas */}
            {kind === "cash" && (<>
              <span className={lbl}>Ism:</span>
              <Input name="contactName" placeholder="Mijozning ismi" aria-label="Mijozning ismi" className="h-9" />
            </>)}

            <span className={lbl}>Telefon:</span>
            {mode === "existing"
              ? <span className="border-b border-slate-300 px-1 py-1 text-center font-serif italic text-slate-900">{customer?.phone || "—"}</span>
              : <Input name="newPhone" placeholder="+998 __ ___ __ __" onBlur={(e) => { checkApp(e.target.value); onNewBlur(e); }} aria-label="Telefon" />}
            {mode === "new" && similar.length > 0 && (
              <div className="sm:col-span-2">
                <SimilarCustomers list={similar} onPick={(id) => { const c = customers.find((x) => x.id === id); if (c) { setMode("existing"); pickCustomer(c); } }} />
              </div>
            )}

            {mode === "new" && (<>
              <span className={lbl}>INN:</span>
              <Input name="newInn" placeholder="9 yoki 14 raqam" aria-label="INN" />
            </>)}

            <span className={lbl}>Yetkazish sanasi:</span>
            <div className="flex flex-wrap items-center gap-2">
              {dateKnown
                ? <Input name="deliveryDate" type="date" defaultValue={tomorrow} min={minDate} required aria-label="Yetkazish sanasi" className="w-auto min-w-0 flex-1" onChange={(e) => setDeliveryDay(e.target.value)} />
                : <><input type="hidden" name="dateUnknown" value="1" /><span className="flex-1 font-serif text-sm italic text-slate-500">kelishilmoqda — sanani keyin belgilaysiz</span></>}
              <Seg label="Sana aniqmi" value={dateKnown} onChange={setDateKnown} options={[{ v: true, l: "Aniq" }, { v: false, l: "Aniq emas" }]} />
            </div>

            <span className={lbl}>Menejer:</span>
            <span className="border-b border-slate-300 px-1 py-1 text-center font-serif italic text-slate-900">{managerName}</span>
          </div>
        </div>

        {/* ── Tanlangan mijoz: xarid tarixi, qarz va limit ── */}
        {mode === "existing" && customer && (
          <div className={cn("mt-4 rounded-lg border p-3 text-xs", customer.blacklisted ? "border-red-200 bg-red-50/60" : "border-slate-100 bg-slate-50/60")}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <div className="text-slate-500">Bizdan olgan mahsuloti</div>
                <div className="font-semibold text-slate-900">{money(customer.bought)}</div>
                <div className="text-slate-400">{customer.orders > 0 ? `${customer.orders} ta zayavka` : "hali xarid yo'q"}</div>
              </div>
              <div>
                <div className="text-slate-500">To&apos;lagan</div>
                <div className="font-semibold text-emerald-700">{money(customer.paid)}</div>
                <div className="text-slate-400">{customer.bought > 0 ? `xaridning ${fmtNum(Math.min(100, (customer.paid / customer.bought) * 100), 0)}%` : "—"}</div>
              </div>
              <div>
                <div className="text-slate-500">Qarz (qarz + ochiq)</div>
                <div className={cn("font-semibold", customer.used > 0 ? "text-amber-700" : "text-slate-900")}>{money(customer.used)}</div>
                <div className={cn(customer.free <= 0 ? "text-red-600" : "text-slate-400")}>bo&apos;sh limit {fmtNum(customer.free / 1e6, 1)} / {fmtNum(customer.limit / 1e6, 0)} mln</div>
              </div>
              <div>
                <div className="text-slate-500">So&apos;nggi zayavka</div>
                <div className="font-semibold text-slate-900">{customer.lastOrderAt ? fmtDate(new Date(customer.lastOrderAt)) : "—"}</div>
                <div className="text-slate-400">{customer.lastOrderAt ? agoText(customer.lastOrderAt) : `mijoz ${fmtDate(new Date(customer.since))} dan`}</div>
              </div>
            </div>
            {customer.address && <div className="mt-2 border-t border-slate-200/70 pt-2 text-slate-500">Manzil: <span className="text-slate-700">{customer.address}</span></div>}
            {customer.lastOrderAt && (daysAgo(customer.lastOrderAt) ?? 0) >= 90 && !customer.blacklisted && (
              <div className="mt-2 text-amber-700">{agoText(customer.lastOrderAt)} xarid qilmagan — aloqani tiklash uchun yaxshi imkoniyat.</div>
            )}
          </div>
        )}
        {noCredit && customer && (
          <div className="mt-3"><Callout tone="warning" title="Kredit limiti to'lgan — qarzga berilmaydi">
            Limit {money(customer.limit)}, qarz va ochiq zayavkalar {money(customer.used)}. Naqd yoki perechisleniye bilan zayavka ochiladi. Qarzga berish kerak bo&apos;lsa direktor limitni oshiradi.
          </Callout></div>
        )}
        {!noCredit && overLimit && customer && (
          <div className="mt-3"><Callout tone="warning" title="Limit yetmaydi">Bu zayavka bilan ishlatilgan summa {money(customer.used + total)} bo&apos;ladi, limit {money(customer.limit)}. Qabul qilinganda zayavka bloklanadi — direktor ochishi kerak.</Callout></div>
        )}
        {mode === "new" && (
          <div className="mt-3 space-y-2 text-xs text-slate-500">
            <p>
              {newCustomerLimit > 0
                ? <>Yangi mijozga standart kredit limiti <b>{money(newCustomerLimit)}</b> beriladi — undan oshgan qarz zayavkasi qabul qilinganda bloklanadi (direktor ochadi yoki limitni oshiradi).</>
                : <>Yangi mijozning kredit limiti <b>0</b> — qarzga zayavka qabul qilinganda bloklanadi (direktor ochadi yoki limit beradi). Naqd va perechisleniye zayavka limitga tushmaydi.</>}
              {" "}Mijoz zayavka bilan birga saqlanadi.
            </p>
            {appHint && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5 text-emerald-800">
                <Smartphone size={14} className="mt-0.5 shrink-0" />
                <span>Bu raqam ilovada ro&apos;yxatdan o&apos;tgan: <b>{appHint.fullName ?? appHint.orgName}</b>{appHint.fullName && appHint.orgName !== appHint.fullName ? ` (${appHint.orgName})` : ""}. Zayavka saqlangach mijoz o&apos;sha hisobga ulanadi va zayavkani ilovada kuzatadi.</span>
              </div>
            )}
          </div>
        )}

        {/* ── Obyekt: manzil, (izoh) va xarita ── */}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <AddressPicker
            key={mode === "existing" ? `c${siteKey}` : "new"}
            searchEnabled={geoSearch} required label="Obyekt" onDistance={setDistance} onAddress={setAddr}
            defaultAddress={mode === "existing" ? site?.address ?? "" : ""}
            defaultLat={mode === "existing" ? site?.lat : null} defaultLng={mode === "existing" ? site?.lng : null}
            saved={mode === "existing" ? customer?.sites ?? [] : []}
          />
          <div className="col-span-2 flex items-center gap-1 font-serif italic text-slate-600">
            (<Input name="addressNote" placeholder="izoh: mo'ljal, darvoza, qavat…" aria-label="Obyekt izohi" className="h-8 text-sm" />)
          </div>
          {siteBlocks.length > 0 && (
            <div className="col-span-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <Building2 size={13} className="text-indigo-400" /> <span className="font-medium text-slate-700">{curSite!.name}</span> obyektida {siteBlocks.length} ta blok:
              {siteBlocks.map((b) => <span key={b} className="rounded-md bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-800 ring-1 ring-indigo-200 ring-inset">{b}</span>)}
              <InfoButton title="Obyekt bloklari">Jadvalda har qatorga blokni tanlang.</InfoButton>
            </div>
          )}
        </div>

        {filledFrom && filledFrom.customerId === customer?.id && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
            <History size={14} className="shrink-0" />
            <span>Qatorlar mijozning oxirgi zayavkasidan to&apos;ldirildi: <b>№ {filledFrom.orderNo}</b> ({fmtDate(new Date(filledFrom.date))}). Soni va narxni tekshirib, kerakligini o&apos;zgartiring.</span>
            <button type="button" onClick={clearRows} className="ml-auto font-medium text-emerald-800 underline-offset-2 hover:underline">Tozalash</button>
          </div>
        )}

        {/* ── Jadval ── */}
        <div className="mt-4 overflow-x-auto">
          <table className={cn("w-full border-collapse text-[13px]", showSource ? (showVat ? "min-w-[1100px]" : "min-w-[920px]") : showVat ? "min-w-[860px]" : "min-w-[680px]")}>
            <thead>
              <tr>
                <th className={cn(th, "w-10")}>№</th>
                <th className={th}>Mahsulot nomi, turi</th>
                {showSource && <th className={cn(th, "w-64")} title="Tayyor mahsulot qaysi brigada omboridan beriladi — reys yuklanganda chiqim shu ombordan yoziladi">Brigada omboridan</th>}
                {showBlocks && <th className={cn(th, "w-40")}>Blok</th>}
                <th className={cn(th, "w-20")}>O&apos;lchov birligi</th>
                <th className={cn(th, "w-24")}>Soni</th>
                <th className={cn(th, "w-36")}>Narxi</th>
                <th className={cn(th, "w-32")}>Summa</th>
                {showVat && <th className={cn(th, "w-28")}>QQS 12%</th>}
                {showVat && <th className={cn(th, "w-36")}>Umumiy summa QQS bilan</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const p = products.find((x) => x.id === r.productId);
                const unit = p?.unit ?? "m³"; // mahsulotning o'z birligi: beton m³, ustun/blok dona
                const l = lines[i]!;
                return (
                  <tr key={r.key} className="align-top">
                    <td className={cn(cell, "text-center font-serif italic")}>
                      <div className="pt-2">{i + 1}</div>
                      {rows.length > 1 && <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="mt-1 text-slate-400 hover:text-red-600" aria-label="Qatorni o'chirish"><X size={14} /></button>}
                    </td>
                    <td className={cn(cell, "min-w-[220px]")}>
                      {/* Taqsimlangan qator: har bo'lak — alohida zayavka qatori (o'z brigadasi / BRU si bilan) */}
                      {(r.parts ? r.parts.filter((x) => Number(x.qty) > 0) : [null]).map((part) => (
                        <span key={part?.key ?? "one"} hidden>
                          <input type="hidden" name="productId[]" value={r.productId} />
                          <input type="hidden" name="nds[]" value={showVat && r.nds ? "1" : "0"} />
                          <input type="hidden" name="block[]" value={r.block} />
                          <input type="hidden" name="stockBrigade[]" value={unit === "m³" ? "" : part ? part.src : r.src ? r.srcId : ""} />
                          <input type="hidden" name="bru[]" value={p && unit === "m³" ? (part ? part.src : r.bru) : ""} />
                          <input type="hidden" name="load[]" value={p && unit !== "m³" ? r.load : ""} />
                          {part && <><input type="hidden" name="qtyM3[]" value={part.qty} /><input type="hidden" name="price[]" value={r.price} /></>}
                        </span>
                      ))}
                      {/* Yozilgan harflar bo'yicha qidiradi; "…" tugmasi papkali spravochnikni ochadi */}
                      <ProductField products={products} value={r.productId} onPick={(id) => onProduct(r.key, id)} onOpenPicker={() => setPickFor(r.key)} hint={stockHint} />
                      <div className="mt-1"><StockNote st={stock[r.productId]} need={Number(r.qtyM3) || 0} unit={unit} /></div>
                      {/* Plita, ustun, blok… (beton emas): tayyorini brigada omboridan olish — belgilansa «Brigada omboridan» ustuni chiqadi */}
                      {/* Dona mahsulot — ortish joyi (brigada), majburiy: TTN «Ortish joyi»ga shu tushadi */}
                      {p && unit !== "m³" && <LoadSelect className="mt-1 w-56" brigades={loadBrigades} value={r.load} onChange={(id) => update(r.key, { load: id })} />}
                      {p && r.parts ? (
                        <SourceSplitEditor kind={unit === "m³" ? "concrete" : "piece"} unit={unit} parts={r.parts} brigades={brigadeStock[r.productId]} brus={brus} taken={takenFor(r)}
                          onChange={(parts) => setParts(r, unit === "m³", parts)} />
                      ) : (<>
                        {p && unit === "m³" && <BruSelect className="mt-1 w-44" brus={brus} value={r.bru} onChange={(id) => update(r.key, { bru: id })} />}
                        {p && unit !== "m³" && <BrigadeSourceToggle className="mt-1" checked={r.src} options={brigadeStock[r.productId]} onChange={(on) => toggleSource(r, on)} />}
                        {/* Bitta qatorni bir nechta brigada omboriga / BRU ga bo'lish: 10 tadan 3 tasi — biridan, 7 tasi — boshqasidan */}
                        {p && (unit === "m³" ? brus.length > 1 : !!brigadeStock[r.productId]?.length) && (
                          <button type="button" onClick={() => startSplit(r, unit === "m³")} title={unit === "m³" ? "Betonni bir nechta BRU ga bo'lish" : "Bir nechta brigada omboridan (va umumiy sex/hovlidan) olish"}
                            className="mt-1 ml-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"><Split size={12} /> Bo&apos;lib berish</button>
                        )}
                      </>)}
                    </td>
                    {showSource && (
                      <td className={cn(cell, "min-w-[230px]")}>
                        {r.src && !r.parts && unit !== "m³"
                          ? <BrigadeSourceCell productId={r.productId} options={brigadeStock[r.productId]} unit={unit} need={Number(r.qtyM3) || 0} value={r.srcId}
                              onChange={(id) => update(r.key, { srcId: id })} taken={takenFor(r)} onSplit={(b, q) => splitSource(r.key, b, q)} />
                          : <span className="block pt-2 text-center text-xs text-slate-300">—</span>}
                      </td>
                    )}
                    {showBlocks && <td className={cell}><BlockField value={r.block} onChange={(v) => update(r.key, { block: v })} options={blockOpts} /></td>}
                    <td className={cn(cell, "pt-3 text-center font-serif italic")}>{unit}</td>
                    <td className={cell}>
                      <Input name={r.parts ? undefined : "qtyM3[]"} type="number" step={unit === "m³" ? "0.5" : "1"} min={unit === "m³" ? "0.5" : "1"} placeholder="0" aria-label="Soni"
                        value={r.qtyM3} onChange={(e) => update(r.key, { qtyM3: e.target.value })} required={!r.parts} readOnly={!!r.parts} title={r.parts ? "Bo'laklar jami — miqdorni «Qayerdan chiqadi» da o'zgartiring" : undefined}
                        className="h-9 text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
                    </td>
                    <td className={cell}>
                      {/* Tepada — spravochnik (katalog) narxi, ostida — shu mijozning oxirgi narxi qaysi zayavkadan */}
                      {p && <div className="mb-0.5 text-right text-[10px] leading-3 text-slate-400" title="Mahsulot spravochnikidagi narx">Katalog: {fmtNum(Number(p.price) || 0)}</div>}
                      <MoneyInput name={r.parts ? undefined : "price[]"} value={r.price} onChange={(v) => update(r.key, { price: v })} placeholder="0" suffix={null} required ariaLabel={`Narxi / ${unit}`} className="h-9" />
                      {last?.priceFrom[r.productId] && (
                        <div className={cn("mt-0.5 text-right text-[10px] leading-3", String(last.prices[r.productId]) === r.price ? "text-emerald-700" : "text-amber-700")}
                          title={`Shu mijoz oxirgi marta ${last.priceFrom[r.productId]!.orderNo} zayavkada shu narxda olgan`}>
                          Oxirgi: {fmtNum(last.prices[r.productId]!)} · {fmtDate(new Date(last.priceFrom[r.productId]!.date))}
                        </div>
                      )}
                    </td>
                    <td className={cn(num, "pt-3")}>{fmtNum(l.sum)}</td>
                    {showVat && (
                      <td className={cn(num, "pt-2")}>
                        {/* Qator QQS'i: bosilsa shu qatordan olib tashlanadi / qaytariladi */}
                        <button type="button" onClick={() => update(r.key, { nds: !r.nds })} aria-pressed={r.nds} title={r.nds ? "QQS 12% — olib tashlash" : "Shu qatorga QQS 12% qo'shish"}
                          className={cn("w-full rounded px-1 py-1 text-right hover:bg-slate-100", r.nds ? "text-slate-900" : "text-slate-400")}>{r.nds ? fmtNum(l.vat) : "QQSsiz"}</button>
                      </td>
                    )}
                    {showVat && <td className={cn(num, "pt-3 font-semibold")}>{fmtNum(l.total)}</td>}
                  </tr>
                );
              })}

              {/* Dastavka — alohida qator: reys soni × bitta reys narxi (+ QQS) */}
              {needsDelivery ? (
                <tr className="bg-amber-50/60 align-top">
                  <td className={cn(cell, "pt-3 text-center font-serif italic")}>{rows.length + 1}</td>
                  <td className={cell} colSpan={1 + (showBlocks ? 1 : 0) + (showSource ? 1 : 0)}>
                    <label className="flex cursor-pointer items-center gap-2 pt-1.5 font-serif font-bold italic text-slate-900">
                      <input type="checkbox" checked onChange={() => setNeedsDelivery(false)} className="h-[18px] w-[18px] accent-[#25236b]" /> Dastavka
                      <Truck size={14} className="text-slate-400" />
                    </label>
                  </td>
                  <td className={cn(cell, "pt-3 text-center font-serif italic")}>reys</td>
                  <td className={cell}>
                    <Input type="number" min="1" step="1" value={trips} onChange={(e) => setTrips(e.target.value)} aria-label="Reyslar soni"
                      className="h-9 text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
                  </td>
                  <td className={cell}><MoneyInput value={tripPrice} onChange={setTripPrice} placeholder="0" suffix={null} ariaLabel="Bitta reys narxi" className="h-9" /></td>
                  <td className={cn(num, "pt-3")}>{fmtNum(fee.sum)}</td>
                  {showVat && (
                    <td className={cn(num, "pt-2")}>
                      <button type="button" onClick={() => setTripNds((v) => !v)} aria-pressed={tripNds} title={tripNds ? "QQS 12% — olib tashlash" : "Dastavkaga QQS 12% qo'shish"}
                        className={cn("w-full rounded px-1 py-1 text-right hover:bg-slate-100", tripNds ? "text-slate-900" : "text-slate-400")}>{tripNds ? fmtNum(fee.vat) : "QQSsiz"}</button>
                    </td>
                  )}
                  {showVat && <td className={cn(num, "pt-3 font-semibold")}>{fmtNum(fee.total)}</td>}
                </tr>
              ) : (
                <tr>
                  <td className={cn(cell, "text-center font-serif italic")}>{rows.length + 1}</td>
                  <td className={cell} colSpan={cols - 1}>
                    <label className="flex cursor-pointer items-center gap-2 py-1 font-serif font-bold italic text-slate-900">
                      <input type="checkbox" checked={false} onChange={() => setNeedsDelivery(true)} className="h-[18px] w-[18px] accent-[#25236b]" /> Dastavka kerak
                      <span className="font-normal text-slate-500">— belgilanmagan: mijoz o&apos;zi olib ketadi</span>
                    </label>
                  </td>
                </tr>
              )}

              <tr>
                <td className={cn(cell, "text-center font-serif italic")}>{rows.length + 2}</td>
                <td className={cell} colSpan={cols - 1}>
                  <span className="flex flex-wrap items-center gap-x-5">
                    <button type="button" onClick={() => setRows((rs) => [...rs, { key: Date.now(), productId: products[0]?.id ?? "", qtyM3: "", price: products[0]?.price ?? "0", nds: showVat, block: "", src: false, srcId: "", bru: defBru, load: "" }])}
                      className="inline-flex items-center gap-1 py-1 font-serif text-sm italic text-[#2f6fc9] hover:underline"><Plus size={14} /> mahsulot qo&apos;shish</button>
                    {/* Obyektda hali blok kiritilmagan bo'lsa ham — qatorlarni A, B… bloklarga bo'lish (yangi nom obyektga qo'shiladi) */}
                    {!showBlocks && (
                      <button type="button" onClick={() => setBlocksOn(true)} className="inline-flex items-center gap-1 py-1 font-serif text-sm italic text-indigo-700 hover:underline"><Building2 size={14} /> bloklarga bo&apos;lish</button>
                    )}
                  </span>
                </td>
              </tr>

              <tr className="font-bold">
                <td className={cell} />
                <td className={cell} colSpan={1 + (showBlocks ? 1 : 0) + (showSource ? 1 : 0)} />
                <td className={cn(cell, "text-center font-serif italic")}>Jami</td>
                <td className={num}>{units.size === 1 ? fmtNum(totalQty) : ""}</td>
                <td className={cell} />
                <td className={num}>{fmtNum(sumNoNds)}</td>
                {showVat && <td className={num}>{fmtNum(ndsSum)}</td>}
                {showVat && <td className={num}>{fmtNum(total)}</td>}
              </tr>
            </tbody>
          </table>
        </div>

        <ProductPicker
          open={pickFor !== null}
          products={products}
          groups={groups}
          canCreate={canCreateProduct}
          onClose={() => setPickFor(null)}
          onPick={(id) => { if (pickFor !== null) onProduct(pickFor, id); }}
          hint={stockHint}
        />

        {/* ── Reys va transport hisobi: necha reys, nechta mikser/bort mashina, o'zimiznikidan qaysilari bo'sh ── */}
        {needsDelivery && (
          <div className="mt-4">
            <TripPlanPanel
              rows={rows.map((r) => { const p = products.find((x) => x.id === r.productId); return { code: p?.code ?? "", name: p?.name ?? "", unit: p?.unit ?? "m³", qty: Number(r.qtyM3) || 0, weightKg: p?.weightKg, perTrip: p?.perTrip }; })}
              km={distance?.km ?? null} kmSource={distance?.source ?? null} pump={needsPump}
              day={dateKnown ? deliveryDay : null} onApplyTrips={(n) => setTrips(String(n))} />
          </div>
        )}

        {/* ── To'lov va bosh to'lov ── */}
        <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div>
            <div className="mb-1.5 text-xs font-semibold text-slate-600">To&apos;lov</div>
            <div className="flex flex-wrap items-center gap-2">
              <Seg label="To'lov turi" value={kind} onChange={pickPayment} options={[
                { v: "cash", l: "Naqd" }, { v: "bank", l: "Perechisleniye" }, { v: "credit", l: "Qarzga", disabled: noCredit },
              ]} />
              {kind === "credit" && <Seg label="QQS" value={creditVat ? "on" : null} onChange={toggleCreditVat} options={[{ v: "on", l: "QQS 12%" }]} />}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {kind === "cash" && "Naqd to'lovda QQS hisoblanmaydi — QQS ustunlari olib tashlandi. Pulni Kassa xodimi qabul qiladi."}
              {kind === "bank" && "Perechisleniyeda barcha qatorlarga QQS 12% qo'shildi (qator QQS katagini bosib olib tashlash mumkin). Tushumni Buxgalter tasdiqlaydi."}
              {kind === "credit" && (creditVat ? "Qarzga, QQS 12% bilan." : "Qarzga, QQS'siz — kerak bo'lsa «QQS 12%» tugmasini bosing.")}
            </p>
            {kind === "credit" && (
              <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-amber-700"><FileSignature size={14} /> Saqlangach “Kafolat xati” ochiladi — mijoz to&apos;ldirib, imzo va muhr qo&apos;yadi.</p>
            )}
          </div>

          <div className="space-y-2 font-serif text-sm italic">
            <div className="flex items-center justify-between gap-3">
              <span>Bosh to&apos;lov</span>
              <Seg label="Bosh to'lov bormi" value={hasDeposit} onChange={(v) => { setHasDeposit(v); if (!v) setPrepay(""); }} options={[{ v: false, l: "Yo'q" }, { v: true, l: "Bor" }]} />
            </div>
            {hasDeposit && (
              <>
                {kind === "credit" && (
                  <div className="flex items-center justify-between gap-3 not-italic">
                    <span className="text-xs text-slate-500">qanday keladi</span>
                    <Seg label="Bosh to'lov usuli" value={depMethod} onChange={setDepMethod} options={[{ v: "CASH", l: "Naqd" }, { v: "BANK", l: "Perechisleniye" }]} />
                  </div>
                )}
                <MoneyInput name="prepayAmount" value={prepay} onChange={setPrepay} placeholder="Bosh to'lov summasi" ariaLabel="Bosh to'lov summasi" />
                <div className="flex flex-wrap items-center justify-end gap-1.5 not-italic">
                  {[30, 50, 100].map((pc) => (
                    <button key={pc} type="button" disabled={total <= 0} onClick={() => setPrepay(String(Math.round((total * pc) / 100)))}
                      className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40">{pc}%</button>
                  ))}
                </div>
                <p className="inline-flex items-center gap-1 text-xs not-italic text-slate-500"><Wallet size={13} /> {depBank ? "Buxgalterga «bankka tushum kutilmoqda» so'rovi boradi" : "Kassa xodimiga «pul keladi» so'rovi boradi"}</p>
                {total > 0 && prepayN > total + 0.005 && <p className="text-xs not-italic text-red-600">Bosh to&apos;lov zayavka summasidan katta!</p>}
              </>
            )}
            <div className="flex items-center justify-between gap-3"><span>Jami</span><b className="tabular-nums">{fmtNum(total)}</b></div>
            {prepayN > 0 && <div className="flex items-center justify-between gap-3"><span>Avans</span><b className="tabular-nums text-emerald-700">{fmtNum(prepayN)}</b></div>}
            <div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-1.5 text-base">
              <b>{payment === "credit" ? "Qarzga qoladi" : "Qoldiq"}</b><b className="tabular-nums">{fmtNum(remaining)} so&apos;m</b>
            </div>
          </div>
        </div>
      </div>

      {/* ═══ Blankadan tashqari: shartnoma va izoh ═══ */}
      <div className="space-y-4 rounded-(--radius-card) border border-slate-200/80 bg-white p-4 shadow-(--shadow-card) sm:p-6">
        <div>
          <input type="hidden" name="hasContract" value={contract ? "on" : ""} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-slate-700">Shartnoma</span>
            <button type="button" onClick={() => setContract((v) => !v)} aria-pressed={contract}
              className={cn("inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition", contract ? "border-blue-600 bg-blue-600 text-white hover:bg-blue-700" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50")}>
              {contract ? <Check size={15} /> : <FileText size={15} />} {contract ? "Shartnoma qilinadi" : "Shartnoma qilish"}
            </button>
          </div>
          {contract && (
            <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50/50 p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Shartnoma summasi *" hint="Shartnomada ko'rsatilgan umumiy summa">
                  <MoneyInput name="contractAmount" value={contractAmount} onChange={setContractAmount} required={contract} />
                </Field>
                <div className="flex flex-col justify-end gap-1 pb-1 text-xs">
                  <div className="flex justify-between gap-3"><span className="text-slate-500">Shartnoma summasi</span><b className="text-slate-900">{money(contractN)}</b></div>
                  <div className="flex justify-between gap-3"><span className="text-slate-500">− Zayavka summasi</span><b className="text-slate-900">{money(total)}</b></div>
                  <div className={cn("flex justify-between gap-3 border-t border-blue-200 pt-1", contractLeft < 0 ? "text-red-600" : "text-emerald-700")}>
                    <span>{contractLeft < 0 ? "Shartnomadan oshdi" : "Shartnoma qoldig'i"}</span><b>{money(Math.abs(contractLeft))}</b>
                  </div>
                </div>
              </div>
              <div className="mt-3">
                <Field label="Imzolangan shartnoma fayli (Didox'dan)" hint="PDF yoki rasm, 15 MB gacha"
                  help={<InfoButton title="Imzolangan shartnoma fayli">
                    <p>Hozir bo&apos;lmasa — zayavka sahifasida keyin yuklaysiz.</p>
                    <p>Saqlangach shartnoma raqami beriladi. Didox&apos;da imzolangan shartnoma tizimga isbot sifatida yuklanadi.</p>
                  </InfoButton>}>
                  <input name="contractFile" type="file" accept={contractAccept}
                    className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-slate-700" />
                </Field>
              </div>
              {contractN > 0 && contractLeft < 0 && <p className="mt-1 text-xs text-red-600">Zayavka summasi shartnoma summasidan katta — summani tekshiring.</p>}
            </div>
          )}
        </div>

        <Field label="Izoh"><Textarea name="note" defaultValue={prefill?.note ?? ""} /></Field>
        {prefill?.amoDealId ? <input type="hidden" name="amoDealId" value={prefill.amoDealId} /> : null}
        {prefill?.crmContactId ? <input type="hidden" name="crmContactId" value={prefill.crmContactId} /> : null}

        <FormActions>
          <Button disabled={pending || blocked || (mode === "existing" && !customer)}>{pending ? "Saqlanmoqda…" : "Saqlash (qoralama)"}</Button>
          <LinkButton href="/orders" variant="secondary">Bekor</LinkButton>
          {blocked && <span className="inline-flex items-center gap-1 text-xs text-red-600"><ShieldAlert size={14} /> Kredit limiti to&apos;lgan — naqd yoki perechisleniye tanlang</span>}
          {mode === "existing" && !customer && <span className="text-xs text-slate-500">Avval mijozni tanlang</span>}
        </FormActions>
      </div>
    </form>
  );
}
