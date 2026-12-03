import Image from "next/image";
import Link from "next/link";
import { ArrowRight, LogIn, Phone, Play } from "lucide-react";
// Statik import: o'lcham va xira oldindan-ko'rinish (blur) build paytida — surat yuklanguncha to'q fon emas, xira zavod ko'rinadi
import heroImg from "../../../public/media/hero.jpg";

/**
 * Bosh sahifa hero — «yorqin B» maketi (2026-12-01): zavod surati butun ekran bo'ylab (100svh),
 * menyu fonsiz surat ustida turadi va sahifa bilan birga yuqorida qoladi (yopishmaydi).
 * Telefonda matn pastga, barmoq yetadigan joyga tushadi; qoplama pastdan qorayadi.
 * Server komponent: sarlavha (h1) SEO uchun HTML'da, harakat faqat CSS (lenta, jonli nuqta).
 */
const NAV: [string, string][] = [
  ["#zavod", "Zavod"],
  ["#mahsulotlar", "Mahsulotlar"],
  ["#zavod-haqida", "Zavod haqida"],
  ["#jarayon", "Qanday ishlaymiz"],
  ["#aloqa", "Aloqa"],
];

const TAPE = [
  "Beton M100–M400",
  "FBS bloklar",
  "PK yopma plitalari",
  "Temir-beton ustunlar",
  "Avtomikserda yetkazish",
  "Sifat pasporti",
  "Yuvilgan shag'al va qum",
];

const BTN_BLUE =
  "bg-linear-to-b from-[#7091e2] to-insof-600 text-white shadow-[0_10px_24px_-10px_#4667bf,inset_0_1px_0_rgba(255,255,255,.35)]";

export function LandingHero({ name, phone }: { name: string; phone: string | null }) {
  const tel = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : "#ariza";
  return (
    <section id="top" className="relative isolate flex h-svh min-h-[560px] items-center overflow-hidden bg-insof-900 text-white max-sm:min-h-[600px] max-sm:items-end">
      <Image
        src={heroImg}
        placeholder="blur"
        alt="Insof zavodi: ko'prik kran, FBS bloklar va yopma plitalar maydoni"
        fill
        priority
        sizes="100vw"
        className="-z-20 object-cover object-[70%_40%] max-sm:object-[74%_50%]"
      />
      {/* Kompyuterda chapdan, telefonda pastdan qorayadi — matn har doim o'qiladi, kran ochiq qoladi */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-[linear-gradient(95deg,rgba(15,30,80,.86)_0%,rgba(31,53,119,.66)_38%,rgba(79,110,190,.1)_70%,transparent),linear-gradient(0deg,rgba(15,30,80,.55),transparent_40%)] max-sm:bg-[linear-gradient(0deg,rgba(12,23,56,.96)_8%,rgba(20,38,95,.78)_48%,rgba(31,53,119,.15)_80%,transparent)]"
      />

      {/* Menyu: fonsiz, surat ustida; skrollda ergashmaydi */}
      <header className="absolute inset-x-0 top-0 z-20">
        <div className="mx-auto flex h-[74px] max-w-[1760px] items-center justify-between gap-4 px-5 lg:px-10 pt-2.5 sm:h-[90px] sm:pt-3.5">
          <Link href="/" aria-label={`${name} — bosh sahifa`} className="shrink-0">
            {/* /media/ — middleware'da mehmon uchun ochiq (/brand/ emas) */}
            <Image src="/media/logo-light.png" alt={`${name} — temir beton mahsulotlari`} width={940} height={172} priority className="h-7 w-auto sm:h-9" />
          </Link>
          <nav aria-label="Bo'limlar" className="hidden items-center gap-1 text-[14px] font-medium text-[#dbe5ff] lg:flex">
            {NAV.map(([href, label]) => (
              <a key={href} href={href} className="rounded-[10px] px-3 py-2 transition-colors hover:bg-white/12 hover:text-white">{label}</a>
            ))}
          </nav>
          <div className="flex items-center gap-2 sm:gap-3">
            {phone && <a href={tel} className="hidden font-mono text-[13px] text-[#dbe5ff] tabular-nums hover:text-white xl:inline">{phone}</a>}
            <Link href="/login" className="inline-flex items-center gap-2 rounded-xl border border-white/55 px-3 py-2.5 text-[14px] font-semibold transition-colors hover:bg-white/12 sm:px-4">
              <LogIn size={16} strokeWidth={2.2} /> Kirish
            </Link>
            <a href="#ariza" className={`hidden items-center rounded-xl px-[18px] py-[11px] text-[14px] font-semibold transition-transform hover:-translate-y-px sm:inline-flex ${BTN_BLUE}`}>
              Buyurtma berish
            </a>
            <a href={tel} aria-label={phone ? `Qo'ng'iroq qilish: ${phone}` : "Ariza qoldirish"} className={`grid size-[42px] place-items-center rounded-xl sm:hidden ${BTN_BLUE}`}>
              <Phone size={19} strokeWidth={2.2} />
            </a>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1760px] px-5 lg:px-10 pt-[110px] pb-[140px] max-sm:pt-24 max-sm:pb-[84px]">
        <div className="grid max-w-[720px] justify-items-start gap-[22px] max-sm:gap-4">
          <span className="inline-flex items-center gap-2.5 rounded-full border border-white/35 bg-white/14 py-1.5 pr-3.5 pl-1.5 text-[13px] font-medium backdrop-blur-md max-sm:text-[12px]">
            <b className="rounded-full bg-amber-400 px-2.5 py-0.5 text-[12px] text-[#1c1400]">Yangiyo&apos;l</b>
            <span className="live-dot relative size-2 rounded-full bg-[#3ddc84]" />
            Beton va temir-beton zavodi
          </span>
          <h1 className="max-w-[13ch] text-[clamp(44px,7.4vw,96px)] leading-[.95] font-black tracking-[-0.05em] text-balance max-sm:max-w-none max-sm:text-[clamp(38px,11vw,48px)]">
            Mustahkam qurilish{" "}
            <span className="bg-[linear-gradient(95deg,#ffd46b,#f6b324_40%,#ffe9b0)] bg-clip-text text-transparent">shu zavoddan</span>{" "}
            boshlanadi
          </h1>
          <p className="max-w-[46ch] text-[clamp(15.5px,1.6vw,19px)] text-[#dbe5ff]">
            Yangiyo&apos;ldagi zavodimiz: tayyor beton M100–M400, FBS bloklar, temir-beton ustunlar va yopma plitalar.
            O&apos;z laboratoriyamiz, o&apos;z mikserlar parkimiz.
          </p>
          <div className="flex flex-wrap gap-3 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:gap-2.5">
            <a href="#ariza" className="inline-flex items-center justify-center gap-2.5 whitespace-nowrap rounded-[14px] bg-amber-400 px-[22px] py-[15px] text-[16px] font-semibold text-[#1c1400] shadow-[0_12px_26px_-12px_#d8950b] transition-transform hover:-translate-y-px max-sm:px-3 max-sm:py-3.5 max-sm:text-[15px]">
              Buyurtma berish <ArrowRight size={17} strokeWidth={2.4} className="max-sm:hidden" />
            </a>
            <a href="#zavod" className="inline-flex items-center justify-center gap-2.5 whitespace-nowrap rounded-[14px] border border-white/50 bg-white/18 px-[22px] py-[15px] text-[16px] font-semibold backdrop-blur-sm transition-colors hover:bg-white/25 max-sm:px-3 max-sm:py-3.5 max-sm:text-[15px]">
              <Play size={16} fill="currentColor" /> Zavodni ko&apos;rish
            </a>
          </div>
        </div>
      </div>

      {/* Mahsulot lentasi: ro'yxat ikki marta — -50% da takrorlanish sezilmaydi */}
      <div aria-hidden className="absolute inset-x-0 bottom-0 overflow-hidden border-t border-white/15 bg-[rgba(12,23,56,.55)] text-[#dbe5ff] backdrop-blur-md">
        <div className="marka-run flex w-max gap-11 py-4 text-[15px] font-semibold max-sm:gap-7 max-sm:py-3 max-sm:text-[13px]">
          {[...TAPE, ...TAPE].map((t, i) => (
            <span key={i} className="inline-flex items-center gap-3 whitespace-nowrap">
              <span className="size-[9px] rotate-45 rounded-[2px] bg-amber-400" />
              {t}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
