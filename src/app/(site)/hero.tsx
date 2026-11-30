import Image from "next/image";
import Link from "next/link";
import { ArrowRight, BadgePercent, Headset, Phone, PlayCircle, ShieldCheck, ShoppingCart, Truck } from "lucide-react";
// Statik import: o'lcham va xira oldindan-ko'rinish (blur) build paytida — surat yuklanguncha to'q fon emas, xira zavod ko'rinadi
import heroImg from "../../../public/media/hero.jpg";

/**
 * Bosh sahifa hero — «to'q ko'k + sariq» maket (2026-11-30): chapda sarlavha va tugmalar, o'ngda zavod surati,
 * pastda 4 ta afzallik. Server komponent, animatsiyasiz: tez yuklanadi, sarlavha (h1) SEO uchun HTML'da.
 */
const NAV: [string, string][] = [
  ["#top", "Bosh sahifa"],
  ["#mahsulotlar", "Mahsulotlar"],
  ["#jarayon", "Xizmatlar"],
  ["#biz-haqimizda", "Biz haqimizda"],
  ["#aloqa", "Aloqa"],
];

const FEATURES = [
  { icon: ShieldCheck, text: "Yuqori sifat kafolati" },
  { icon: Truck, text: "Tez yetkazib berish" },
  { icon: BadgePercent, text: "Raqobatbardosh narxlar" },
  { icon: Headset, text: "Professional qo'llab-quvvatlash" },
];

export function CinematicHero({ phone, hours }: { phone: string | null; hours: string | null }) {
  return (
    <section id="top" className="relative isolate overflow-hidden bg-insof-900 text-white">
      <Image src={heroImg} placeholder="blur" alt="Insof zavodi: tayyor mahsulot maydoni, ko'prik kran va sexlar" fill priority sizes="100vw"
        className="-z-20 object-cover object-[70%_50%]" />
      {/* Chap tomon matn uchun to'q, o'ng tomonda surat ochiq qoladi */}
      <div aria-hidden className="absolute inset-0 -z-10 bg-linear-to-r from-insof-900 via-insof-900/80 to-insof-900/10" />
      <div aria-hidden className="absolute inset-0 -z-10 bg-linear-to-t from-insof-900/90 via-transparent to-insof-900/50" />

      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        {/* Tepa menyu */}
        <header className="flex items-center justify-between gap-4 py-5">
          <Link href="/" aria-label="Insof — bosh sahifa" className="shrink-0">
            <Image src="/media/logo-light.png" alt="INSOF JBI" width={940} height={172} className="h-7 w-auto sm:h-10" priority />
          </Link>
          <nav aria-label="Bo'limlar" className="hidden items-center gap-1 text-[15px] font-medium text-white/85 lg:flex">
            {NAV.map(([href, label], i) => (
              <a key={href} href={href}
                className={`rounded-full px-4 py-1.5 transition hover:text-white ${i === 0 ? "bg-white/10 text-white ring-1 ring-white/25" : ""}`}>
                {label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-5">
            {phone && (
              <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="hidden items-center gap-2.5 xl:flex">
                <Phone size={22} className="text-amber-400" />
                <span className="leading-tight">
                  <span className="block text-[15px] font-semibold tabular-nums">{phone}</span>
                  <span className="block text-[11px] text-white/55">{hours ?? "Sotuv bo'limi"}</span>
                </span>
              </a>
            )}
            <Link href="/login" className="hidden text-[14px] font-medium text-white/70 transition hover:text-white sm:block">Kirish</Link>
            <a href="#ariza" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-400 px-4 py-2 text-[13px] sm:text-[14px] font-semibold text-insof-900 transition hover:bg-amber-300 sm:px-5 sm:py-2.5">
              So&apos;rov yuborish <ArrowRight size={16} />
            </a>
          </div>
        </header>

        {/* Sarlavha */}
        <div className="max-w-2xl pt-12 pb-10 sm:pt-20 lg:pt-24">
          <p className="text-[12px] font-medium tracking-[0.3em] text-white/70 uppercase sm:text-[13px]">Beton va temir-beton mahsulotlari</p>
          <h1 className="mt-4 text-[clamp(34px,6vw,68px)] leading-[1.05] font-extrabold tracking-[-0.02em]">
            Sifatli qurilish —<br />
            <span className="text-amber-400">mustahkam kelajak!</span>
          </h1>
          <p className="mt-6 max-w-xl text-[16px] leading-relaxed text-white/85 sm:text-lg">
            Bizdan tayyor beton, temir-beton konstruksiyalar va xomashyoni zavod narxida va o&apos;z vaqtida oling.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <a href="#mahsulotlar" className="inline-flex items-center justify-center gap-2.5 rounded-full bg-amber-400 px-7 py-4 text-[15px] font-semibold text-insof-900 shadow-lg shadow-black/20 transition hover:bg-amber-300">
              <ShoppingCart size={20} /> Mahsulotlar katalogi
            </a>
            <a href="#biz-haqimizda" className="inline-flex items-center justify-center gap-2.5 rounded-full border-2 border-white/80 px-7 py-4 text-[15px] font-semibold transition hover:bg-white hover:text-insof-900">
              <PlayCircle size={20} /> Biz haqimizda
            </a>
          </div>
        </div>

        {/* Afzalliklar qatori */}
        <ul className="grid grid-cols-2 gap-y-5 pt-4 pb-10 sm:pb-12 lg:max-w-4xl lg:grid-cols-4">
          {FEATURES.map((f, i) => (
            <li key={f.text} className={`flex items-center gap-3 pr-4 lg:px-6 ${i === 0 ? "lg:pl-0" : "lg:border-l lg:border-white/20"}`}>
              <f.icon size={32} strokeWidth={1.6} className="shrink-0 text-amber-400" />
              <span className="text-[14px] leading-snug font-semibold text-white/90">{f.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
