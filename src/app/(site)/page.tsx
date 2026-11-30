import Image from "next/image";
import Link from "next/link";
import { PRODUCTS as SEO_PRODUCTS } from "@/lib/seo-content/products";
import { articlePath, productPath } from "@/lib/seo-content/lang";
import {
  ArrowRight, Boxes, CalendarClock, ChevronRight, ClipboardList, Factory, FileCheck2, Gem, Handshake, Headset, HardHat, LogIn,
  Download, Mail, MapPin, Phone, Ruler, Send, ShieldCheck, Smartphone, Timer, Truck, Wallet, ArrowUpRight,
} from "lucide-react";
import { db } from "@/lib/db";
import { getCompany } from "@/lib/company";
import { fmtNum } from "@/lib/format";
import { SITE_URL } from "@/lib/site";
import { apkInfo, apkSize, iosAppUrl } from "@/lib/apk";
import { CinematicHero } from "./hero";
import { LeadForm } from "./lead-form";
import { FeatureVideo } from "./showreel";
import { Catalog, type CatalogGroup, type CatalogProduct } from "./catalog";
import { PlantLocation } from "./plant-map";
import { GrowLine, Lift, Reveal } from "./motion";
import { IconTile } from "./icons";
import { VolumeCalculator } from "./calculator";
import { MobileBar } from "./mobile-bar";

/** Narxlar saytda ko'rsatilmaydi — mijoz hajm va manzilga qarab narx so'raydi.
 *  Ko'rsatish kerak bo'lsa shu yerni `true` qilish kifoya. */
const SHOW_PRICES = false;

/** «Bizning mahsulotlar» kartalari — SEO mahsulot sahifalariga olib boradi (har biri o'z surati bilan). */
const FEATURED_SLUGS = ["beton", "plity-perekrytiya", "fbs-bloki", "inertnye"] as const;

const WHY_US = [
  { icon: Gem, title: "Yuqori sifat standartlari" },
  { icon: Handshake, title: "O'z vaqtida yetkazib berish" },
  { icon: Wallet, title: "Qulay narxlar" },
  { icon: Headset, title: "Doimiy qo'llab-quvvatlash" },
];

const STEPS = [
  { icon: ClipboardList, title: "Ariza", text: "Telefon yoki saytdagi forma orqali hajm, marka va manzilni aytasiz." },
  { icon: Ruler, title: "Hisob-kitob", text: "Narx, muddat va yetkazib berish sharti kelishiladi, shartnoma rasmiylashtiriladi." },
  { icon: Factory, title: "Ishlab chiqarish", text: "Partiya rejaga qo'yiladi, xomashyo ajratiladi va sifat nazoratidan o'tadi." },
  { icon: Truck, title: "Yetkazib berish", text: "Belgilangan vaqtda obyektga chiqamiz, QR-nakladnoy bilan topshiramiz." },
];

/**
 * `<script>` ichiga qo'yiladigan JSON: `<` va U+2028/U+2029 belgilari JSON unicode-escape ko'rinishiga
 * o'tkaziladi (ma'nosi o'zgarmaydi, JSON-LD o'quvchilari bir xil qiymatni oladi).
 */
const JSON_LD_UNSAFE = new RegExp("[<\\u2028\\u2029]", "g");
function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(JSON_LD_UNSAFE, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

export default async function LandingPage() {
  const [company, groups, products, apk] = await Promise.all([
    getCompany(),
    db.productGroup.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
    db.product.findMany({
      where: { isActive: true },
      orderBy: [{ groupId: "asc" }, { name: "asc" }],
      select: { id: true, code: true, name: true, unit: true, strengthClass: true, price: true, groupId: true },
    }),
    apkInfo(),
  ]);

  // Insof ECO mobil ilovasi: Android — serverdagi APK, iPhone — App Store sahifasi (`lib/apk.ts`).
  // APK bo'lmasa Android tugmasi ko'rinmaydi.
  const androidSize = apk.exists ? apkSize(apk.size) : null;
  const iosUrl = iosAppUrl();

  const phone = company.phone?.trim() || null;
  const email = company.email?.trim() || null;
  const hours = company.workingHours?.trim() || null;
  const years = company.foundedYear ? new Date().getFullYear() - company.foundedYear : null;
  const capacity = company.dailyCapacityM3 ? fmtNum(company.dailyCapacityM3) : null;
  const telHref = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : "#ariza";
  const featured = FEATURED_SLUGS.map((s) => SEO_PRODUCTS.find((p) => p.slug === s)).filter((p) => p !== undefined);

  // «Biz haqimizda» raqamlari — faqat sozlamada borlari
  const aboutStats = [
    years && years > 0 ? { icon: CalendarClock, value: `${years}+`, label: "Yillik tajriba" } : null,
    capacity ? { icon: Factory, value: `${capacity} m³`, label: "Kunlik quvvat" } : null,
    products.length > 0 ? { icon: Boxes, value: String(products.length), label: "Marka va mahsulot turi" } : null,
  ].filter((s) => s !== null);

  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const catalogProducts: CatalogProduct[] = products.map((p) => ({
    id: p.id,
    code: p.code,
    name: p.name,
    unit: p.unit,
    strengthClass: p.strengthClass,
    // Narx yashirin bo'lsa brauzerga umuman yuborilmaydi (klient komponent props'i sahifa kodida ochiq ko'rinadi)
    price: SHOW_PRICES ? String(p.price) : "0",
    groupId: p.groupId ?? "root",
    groupName: (p.groupId && groupName.get(p.groupId)) || "Boshqa mahsulotlar",
  }));
  const catalogGroups: CatalogGroup[] = [
    ...groups.map((g) => ({ id: g.id, name: g.name, count: catalogProducts.filter((p) => p.groupId === g.id).length })),
    { id: "root", name: "Boshqa mahsulotlar", count: catalogProducts.filter((p) => p.groupId === "root").length },
  ].filter((g) => g.count > 0);

  // Google'da "Insof JBI", "beton zavodi Yangiyo'l" kabi so'rovlarga mahalliy korxona
  // sifatida chiqishi uchun — LocalBusiness sxemasi.
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: company.name,
    legalName: company.legalName || undefined,
    description: company.about || "Tayyor beton va temir-beton mahsulotlari ishlab chiqarish.",
    image: `${SITE_URL}/media/zavod.jpg`,
    url: SITE_URL,
    telephone: phone || undefined,
    email: email || undefined,
    address: {
      "@type": "PostalAddress",
      streetAddress: company.address || "Yangiyo'l",
      addressLocality: "Yangiyo'l",
      addressRegion: "Toshkent viloyati",
      addressCountry: "UZ",
    },
    ...(company.lat && company.lng
      ? { geo: { "@type": "GeoCoordinates", latitude: company.lat, longitude: company.lng } }
      : {}),
    openingHours: hours || undefined,
  };

  return (
    <>
      {/* JSON-LD xavfsiz satrga aylantiriladi (safeJsonLd): sozlamalardagi matnda "</script>" bo'lsa ham
          skript tegi yopilib, sahifaga HTML/JS kiritib bo'lmasin */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      {/* ───────── Hero: to'q ko'k + sariq maket ───────── */}
      <CinematicHero phone={phone} hours={hours} />
      <main>
      {/* ───────── Bizning mahsulotlar ───────── */}
      <section id="mahsulotlar" className="scroll-mt-24 bg-beton-50 py-14 lg:py-16">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <div className="flex items-end justify-between gap-4">
            <BarTitle>Bizning mahsulotlar</BarTitle>
            <a href="#katalog" className="inline-flex shrink-0 items-center gap-1.5 text-[14px] font-semibold text-beton-900 transition hover:text-amber-600">
              Barchasini ko&apos;rish <ArrowRight size={16} />
            </a>
          </div>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {featured.map((p, i) => (
              <Reveal key={p.slug} delay={i * 0.08} y={14}>
                <Lift>
                  <Link href={productPath("uz", p.slug)} className="group block h-full overflow-hidden rounded-2xl bg-white p-1.5 shadow-[0_10px_30px_-18px_rgba(27,42,76,0.45)] ring-1 ring-beton-200">
                    <div className="relative aspect-[16/10] overflow-hidden rounded-xl">
                      <Image src={p.image} alt={p.name.uz} fill sizes="(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 100vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />
                    </div>
                    <div className="flex items-end justify-between gap-3 px-3.5 pt-4 pb-3.5">
                      <div className="min-w-0">
                        <h3 className="text-[16px] font-bold text-beton-900">{p.name.uz}</h3>
                        <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-beton-600">{p.short.uz}</p>
                      </div>
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-insof-900 text-white transition group-hover:bg-amber-400 group-hover:text-insof-900">
                        <ChevronRight size={16} />
                      </span>
                    </div>
                  </Link>
                </Lift>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ───────── Nega bizni tanlashadi ───────── */}
      <section id="nega-biz" className="border-y border-beton-200 bg-beton-100">
        <div className="mx-auto grid max-w-[1280px] items-center gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[1.2fr_repeat(4,1fr)] lg:gap-0 lg:px-8">
          <div>
            <span className="block h-1 w-10 rounded-full bg-amber-400" />
            <h2 className="mt-3 text-[26px] leading-[1.1] font-extrabold text-beton-900 lg:text-[30px]">Nega bizni<br className="hidden lg:block" /> tanlashadi?</h2>
          </div>
          <ul className="contents">
            {WHY_US.map((w) => (
              <li key={w.title} className="flex items-center gap-3 lg:h-16 lg:flex-col lg:justify-center lg:gap-2 lg:border-l lg:border-beton-300 lg:text-center">
                <w.icon size={28} strokeWidth={1.6} className="shrink-0 text-insof-900" />
                <span className="text-[14px] leading-snug font-semibold text-beton-900">{w.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ───────── Biz haqimizda ───────── */}
      <section id="biz-haqimizda" className="scroll-mt-24 bg-white py-14 lg:py-16">
        <div className="mx-auto grid max-w-[1280px] items-center gap-10 px-4 sm:px-6 lg:grid-cols-[1.15fr_1fr_auto] lg:gap-12 lg:px-8">
          <Reveal>
            <FeatureVideo src="/media/zavod.mp4" poster="/media/zavod.jpg" />
          </Reveal>
          <Reveal delay={0.08}>
            <p className="flex items-center gap-3 text-[13px] font-semibold text-beton-700">
              <span className="h-1 w-10 rounded-full bg-amber-400" />Biz haqimizda
            </p>
            <h2 className="mt-3 text-[26px] leading-[1.15] font-extrabold text-beton-900 sm:text-[32px]">
              {company.name} — qurilish sohasida ishonchli hamkoringiz
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed text-beton-600">
              {company.about ?? "Biz o'z zavodimizda tayyor beton va temir-beton mahsulotlarini ishlab chiqaramiz. O'z mikser parki, laboratoriya nazorati va QR-nakladnoy bilan mijozlarimiz ishonchini qozonganmiz."}
            </p>
            <a href="#jarayon" className="mt-6 inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-3 text-[14px] font-semibold text-insof-900 transition hover:bg-amber-300">
              Biz haqimizda batafsil <ArrowRight size={16} />
            </a>
          </Reveal>
          {aboutStats.length > 0 && (
            <Reveal delay={0.16}>
              <dl className="grid gap-6 sm:grid-cols-3 lg:grid-cols-1 lg:border-l lg:border-beton-200 lg:pl-10">
                {aboutStats.map((s) => (
                  <div key={s.label} className="flex items-center gap-4">
                    <s.icon size={34} strokeWidth={1.6} className="shrink-0 text-amber-500" />
                    <div>
                      <dt className="text-[24px] leading-none font-extrabold text-beton-900 tabular-nums">{s.value}</dt>
                      <dd className="mt-1 text-[13px] text-beton-600">{s.label}</dd>
                    </div>
                  </div>
                ))}
              </dl>
            </Reveal>
          )}
        </div>
      </section>

      {/* ───────── Qo'ng'iroq banneri ───────── */}
      <section className="bg-white pb-14 lg:pb-16">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <div className="relative isolate flex flex-col gap-6 overflow-hidden rounded-2xl bg-insof-900 px-6 py-7 text-white sm:px-10 lg:flex-row lg:items-center lg:justify-between">
            <Image src="/media/maydon.jpg" alt="" fill sizes="50vw" className="-z-20 object-cover object-right opacity-30" />
            <div aria-hidden className="absolute inset-0 -z-10 bg-linear-to-r from-insof-900 via-insof-900/90 to-insof-900/40" />
            <div className="flex items-center gap-5">
              <HardHat size={52} strokeWidth={1.4} className="hidden shrink-0 text-amber-400 sm:block" />
              <div>
                <h2 className="text-[22px] font-extrabold sm:text-[26px]">Loyihangiz uchun eng yaxshi yechim!</h2>
                <p className="mt-1 text-[14px] text-white/70">Hozir biz bilan bog&apos;laning va professional maslahat oling.</p>
              </div>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row">
              {phone && (
                <a href={telHref} className="inline-flex items-center justify-center gap-2.5 rounded-full bg-amber-400 px-7 py-3.5 text-[15px] font-semibold text-insof-900 tabular-nums transition hover:bg-amber-300">
                  <Phone size={18} /> {phone}
                </a>
              )}
              <a href="#ariza" className="inline-flex items-center justify-center gap-2.5 rounded-full border-2 border-white/80 px-7 py-3.5 text-[15px] font-semibold transition hover:bg-white hover:text-insof-900">
                <Send size={17} /> Xabar yuborish
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* ───────── To'liq katalog ───────── */}
      <section id="katalog" className="relative scroll-mt-24 bg-beton-100 py-16 lg:py-20">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <BarTitle>Mahsulotlar ro&apos;yxati</BarTitle>
          {/* Mahsulot sahifalari (SEO): GOST jadvallari, kalkulyator, savol-javob — uz va ru */}
          <nav aria-label="Mahsulot sahifalari" className="mt-6 flex flex-wrap gap-2">
            {SEO_PRODUCTS.map((p) => (
              <Link key={p.slug} href={productPath("uz", p.slug)} className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-beton-800 ring-1 ring-beton-200 transition hover:ring-amber-400">
                {p.name.uz} <ArrowUpRight size={14} />
              </Link>
            ))}
            <Link href={articlePath("uz")} className="inline-flex items-center gap-2 rounded-full bg-insof-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-insof-700">
              Maqolalar <ArrowUpRight size={14} />
            </Link>
          </nav>
          {catalogProducts.length > 0 && (
            <div className="mt-8">
              <Catalog products={catalogProducts} groups={catalogGroups} showPrices={SHOW_PRICES} />
            </div>
          )}
        </div>
      </section>

      {/* ───────── Ish tartibi ───────── */}
      <Section id="jarayon" eyebrow="Ish tartibi" title="Arizadan yetkazib berishgacha — to'rt qadam" tone="white">
        <ol className="relative grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Qadamlarni bog'lovchi chiziq — faqat keng ekranda, ko'rinishga kirganda chapdan o'ngga chiziladi */}
          <GrowLine className="absolute top-12 right-8 left-8 hidden h-px bg-beton-300 lg:block" />
          {STEPS.map((s, i) => (
            <Reveal key={s.title} as="li" delay={i * 0.12} y={16} className="relative">
              <div className="h-full rounded-2xl bg-beton-50 p-6 ring-1 ring-beton-200">
                <div className="flex items-start justify-between">
                  <IconTile tone="solid"><s.icon size={22} strokeWidth={1.5} /></IconTile>
                  <span className="text-outline font-display text-5xl font-bold text-insof-700/50 tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                </div>
                <h3 className="mt-6 font-display text-[15px] font-semibold text-beton-900">{s.title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-beton-600">{s.text}</p>
              </div>
            </Reveal>
          ))}
        </ol>
      </Section>

      {/* ───────── Kalkulyator ───────── */}
      <section id="kalkulyator" className="relative scroll-mt-24 overflow-hidden bg-beton-100 py-20 lg:py-24">
        <div className="blueprint absolute inset-0" aria-hidden />
        <div className="relative mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-center lg:gap-16">
            <div>
              <Heading eyebrow="Kalkulyator" title="Qancha beton kerak?" text="Bir daqiqada hisoblang: o'lchamlarni metrda kiriting — hajm kub metrda chiqadi, ustiga 5 % zaxira qo'shiladi. Natijani bir bosishda arizaga uzatasiz." />
              <ul className="mt-8 space-y-4">
                <Tip icon={Ruler} title="Aniq o'lchamlar" text="Poydevor, pol yoki plita — tayyor shablonlardan boshlang, kerak bo'lsa o'zgartiring." />
                <Tip icon={Timer} title="Mikser soatini rejalashtirish" text="Hajm ma'lum bo'lsa, sotuv bo'limi nechta reys va qaysi soatda kelishini darrov aytadi." />
                <Tip icon={ShieldCheck} title="Zaxira hisobga olingan" text="Notekis asos va to'kilish uchun 5 % — quyish o'rtasida beton yetmay qolmaydi." />
              </ul>
            </div>
            <Reveal delay={0.1}>
              <VolumeCalculator />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ───────── Aloqa va ariza ───────── */}
      <section id="aloqa" className="scroll-mt-24 bg-white py-20 lg:py-24">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <Heading eyebrow="Aloqa" title="Hajmni ayting — narx va muddatni aytamiz" text="Ish vaqtida qo'ng'iroq qiling yoki formani to'ldiring. Sotuv bo'limi bog'lanib, hisob-kitobni tayyorlaydi." />

          <div className="mt-12 grid gap-8 lg:grid-cols-[1fr_1.15fr] lg:gap-14">
            <Reveal>
              <dl className="space-y-2 rounded-3xl bg-beton-50 p-2 ring-1 ring-beton-200">
                {phone && (
                  <Contact icon={Phone} label="Telefon">
                    <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="font-display text-xl font-semibold text-beton-900 tabular-nums hover:text-insof-600 sm:text-2xl">{phone}</a>
                    {company.phone2 && (
                      <a href={`tel:${company.phone2.replace(/[^\d+]/g, "")}`} className="mt-1 block text-beton-500 tabular-nums hover:text-insof-600">{company.phone2}</a>
                    )}
                  </Contact>
                )}
                {email && (
                  <Contact icon={Mail} label="Elektron pochta">
                    <a href={`mailto:${email}`} className="text-lg text-beton-900 hover:text-insof-600">{email}</a>
                  </Contact>
                )}
                {company.address && (
                  <Contact icon={MapPin} label="Manzil">
                    <span className="text-lg text-beton-900">{company.address}</span>
                  </Contact>
                )}
                {hours && <Contact icon={CalendarClock} label="Ish vaqti"><span className="text-lg text-beton-900">{hours}</span></Contact>}
                {company.legalName && (
                  <Contact icon={FileCheck2} label="Rekvizitlar">
                    <span className="text-beton-900">{company.legalName}</span>
                    {company.inn && <span className="text-beton-500"> · INN {company.inn}</span>}
                  </Contact>
                )}
              </dl>
            </Reveal>

            <Reveal delay={0.1}>
              <div id="ariza" className="scroll-mt-28 rounded-3xl bg-white p-6 ring-1 ring-beton-200 shadow-[0_24px_60px_-30px_rgba(27,42,76,0.35)] sm:p-8">
                <h3 className="font-display text-xl font-semibold text-beton-900 sm:text-2xl">Ariza qoldirish</h3>
                <p className="mt-1 mb-8 text-[15px] text-beton-500">Yulduzcha bilan belgilangan maydonlar to&apos;ldirilishi shart.</p>
                <LeadForm products={products.map((p) => ({ id: p.id, name: p.name, unit: p.unit }))} />
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ───────── Mobil ilova ───────── */}
      <section id="ilova" className="grain relative isolate scroll-mt-24 overflow-hidden bg-insof-900 py-20 lg:py-24">
        <div className="blueprint-dark absolute inset-0 -z-10" aria-hidden />
        <div className="absolute -top-40 left-1/2 -z-10 h-[32rem] w-[48rem] -translate-x-1/2 rounded-full bg-insof-500/25 blur-3xl" aria-hidden />
        <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <Heading
            eyebrow="Mobil ilova"
            title="Insof ECO — buyurtma va yetkazib berish telefoningizda"
            text="Buyurtma bering, mashina qayerdaligini xaritada kuzating, QR-nakladnoyni ilovada tekshiring."
            dark
          />
          <Reveal delay={0.1} className="mt-10 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            {androidSize !== null && (
              <a
                href="/api/public/app/android"
                download
                className="group inline-flex h-16 items-center gap-4 rounded-2xl bg-amber-400 pr-6 pl-5 text-insof-900 transition-[background-color,transform] duration-200 hover:bg-amber-300 active:scale-[0.98]"
              >
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/20"><Download size={20} /></span>
                <span className="min-w-0 text-left">
                  <span className="block text-base font-semibold">Android uchun yuklab olish</span>
                  <span className="block text-[13px] text-insof-900/70">APK fayl · {androidSize}</span>
                </span>
              </a>
            )}
            <a
              href={iosUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-16 items-center gap-4 rounded-2xl glass-dark pr-6 pl-5 text-white transition-colors duration-200 hover:bg-white/15"
            >
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15"><Smartphone size={20} /></span>
              <span className="min-w-0 text-left">
                <span className="block text-base font-semibold">iPhone (iOS) uchun yuklab olish</span>
                <span className="block text-[13px] text-white/65">App Store</span>
              </span>
            </a>
          </Reveal>
          {androidSize !== null && (
            <Reveal delay={0.15}>
              <ul className="mt-6 max-w-3xl space-y-1.5 text-[14px] leading-relaxed text-white/55">
                <li>Android: faylni ochganda telefon «noma&apos;lum manbadan o&apos;rnatish»ga ruxsat so&apos;raydi — ruxsat bering.</li>
              </ul>
            </Reveal>
          )}
        </div>
      </section>

      {/* ───────── Joylashuv ───────── */}
      <section className="relative overflow-hidden border-t border-beton-200 bg-beton-100 py-20 lg:py-24">
        <div className="blueprint absolute inset-0" aria-hidden />
        <div className="relative mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <Heading eyebrow="Joylashuv" title="Zavodimiz shu yerda" text="Mahsulotni o'zingiz olib ketmoqchi bo'lsangiz manzil shu — yetkazib berish masofasi ham shu nuqtadan hisoblanadi." />
          <Reveal delay={0.1} className="mt-12">
            <PlantLocation
              lat={company.lat}
              lng={company.lng}
              title={company.name}
              address={company.address}
              hours={hours}
              phone={phone}
            />
          </Reveal>
        </div>
      </section>

      {/* ───────── Poydevor ───────── */}
      <footer className="relative overflow-hidden bg-insof-900 pt-14 pb-10 text-white/60">
        <div className="blueprint-dark absolute inset-0" aria-hidden />
        <div className="relative mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-10 border-b border-white/10 pb-10 lg:flex-row lg:justify-between">
            <div>
              <Image src="/media/logo-light.png" alt="INSOF JBI — temir beton mahsulotlari" width={940} height={172} className="h-14 w-auto" />
              <p className="mt-5 max-w-sm text-[15px] leading-relaxed">
                {company.about ?? "Tayyor beton va temir-beton mahsulotlari ishlab chiqaramiz."}
              </p>
            </div>

            <div className="grid gap-8 sm:grid-cols-2 lg:gap-16">
              <div>
                <h4 className="font-mono text-[11px] tracking-[0.16em] text-white/35 uppercase">Bo&apos;limlar</h4>
                <div className="mt-4 space-y-2.5 text-[15px]">
                  <a href="#mahsulotlar" className="block transition-colors hover:text-white">Mahsulotlar</a>
                  <a href="#zavod" className="block transition-colors hover:text-white">Zavod</a>
                  <a href="#jarayon" className="block transition-colors hover:text-white">Ish tartibi</a>
                  <a href="#kalkulyator" className="block transition-colors hover:text-white">Kalkulyator</a>
                  <a href="#aloqa" className="block transition-colors hover:text-white">Aloqa</a>
                  <a href="#ilova" className="block transition-colors hover:text-white">Mobil ilova</a>
                </div>
              </div>
              <div>
                <h4 className="font-mono text-[11px] tracking-[0.16em] text-white/35 uppercase">Bog&apos;lanish</h4>
                <div className="mt-4 space-y-2.5 text-[15px]">
                  {phone && <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="block text-white tabular-nums transition-colors hover:text-amber-400">{phone}</a>}
                  {email && <a href={`mailto:${email}`} className="block transition-colors hover:text-white">{email}</a>}
                  {company.address && <p>{company.address}</p>}
                  <Link href="/login" className="inline-flex items-center gap-1.5 pt-2 transition-colors hover:text-white">
                    <LogIn size={14} /> Xodimlar kirishi
                  </Link>
                </div>
              </div>
            </div>
          </div>

          <p className="pt-8 text-center text-[13px] text-white/35">
            © {new Date().getFullYear()} {company.legalName ?? company.name}. Barcha huquqlar himoyalangan.
          </p>
        </div>
      </footer>

      </main>

      <MobileBar phone={phone} />
    </>
  );
}

/* ───────── Kichik bo'laklar ───────── */

function Tip({ icon: Icon, title, text }: { icon: typeof Ruler; title: string; text: string }) {
  return (
    <li className="flex gap-4">
      <IconTile tone="soft"><Icon size={20} strokeWidth={1.5} /></IconTile>
      <div>
        <div className="font-display text-[15px] font-semibold text-beton-900">{title}</div>
        <p className="mt-1 text-[15px] leading-relaxed text-beton-600">{text}</p>
      </div>
    </li>
  );
}

function Heading({ eyebrow, title, text, dark = false }: { eyebrow: string; title: string; text?: string; dark?: boolean }) {
  return (
    <Reveal className="max-w-3xl">
      <p className={`flex items-center gap-3 text-[13px] font-semibold ${dark ? "text-white/75" : "text-beton-700"}`}>
        <span className="h-1 w-10 rounded-full bg-amber-400" />
        {eyebrow}
      </p>
      <h2 className={`mt-3 text-[1.6rem] leading-[1.15] font-extrabold text-balance sm:text-3xl lg:text-[2.4rem] ${dark ? "text-white" : "text-beton-900"}`}>{title}</h2>
      {text && <p className={`mt-4 text-lg ${dark ? "text-white/60" : "text-beton-600"}`}>{text}</p>}
    </Reveal>
  );
}

function Section({ id, eyebrow, title, text, children, tone = "light", grid = false }: {
  id: string; eyebrow: string; title: string; text?: string; children: React.ReactNode; tone?: "light" | "white"; grid?: boolean;
}) {
  return (
    <section id={id} className={`relative scroll-mt-24 overflow-hidden py-20 lg:py-24 ${tone === "white" ? "bg-white" : "bg-beton-100"}`}>
      {grid && <div className="blueprint absolute inset-0" aria-hidden />}
      <div className="relative mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <Heading eyebrow={eyebrow} title={title} text={text} />
        <div className="mt-12">{children}</div>
      </div>
    </section>
  );
}

function Contact({ icon: Icon, label, children }: { icon: typeof Phone; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 rounded-2xl px-4 py-4 transition-colors hover:bg-white">
      <IconTile tone="soft" size="sm" className="mt-0.5"><Icon size={17} strokeWidth={1.5} /></IconTile>
      <div className="min-w-0">
        <dt className="font-mono text-[10px] tracking-[0.16em] text-beton-500 uppercase">{label}</dt>
        <dd className="mt-1">{children}</dd>
      </div>
    </div>
  );
}

/** Maketdagi bo'lim sarlavhasi: ustida qisqa sariq chiziq. */
function BarTitle({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <span className="block h-1 w-10 rounded-full bg-amber-400" />
      <h2 className="mt-3 text-[26px] leading-tight font-extrabold text-beton-900 sm:text-[30px]">{children}</h2>
    </div>
  );
}
