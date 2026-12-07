import Image from "next/image";
import Link from "next/link";
import { PRODUCTS as SEO_PRODUCTS } from "@/lib/seo-content/products";
import { articlePath, productPath } from "@/lib/seo-content/lang";
import { ArrowRight, ArrowUpRight, CalendarClock, Download, FileCheck2, LogIn, Mail, MapPin, Phone, Ruler, ShieldCheck, Smartphone, Timer, Truck } from "lucide-react";
import { apkInfo, apkSize, iosAppUrl } from "@/lib/apk";
import { db } from "@/lib/db";
import { getCompany } from "@/lib/company";
import { SITE_URL } from "@/lib/site";
import { LandingHero } from "./hero";
import { LeadForm } from "./lead-form";
import { AutoClip } from "./showreel";
import { Catalog, type CatalogGroup, type CatalogProduct } from "./catalog";
import { PlantLocation } from "./plant-map";
import { Reveal, StatValue } from "./motion";
import { VolumeCalculator } from "./calculator";
import { MobileBar } from "./mobile-bar";

/** Narxlar saytda ko'rsatilmaydi — mijoz hajm va manzilga qarab narx so'raydi.
 *  Ko'rsatish kerak bo'lsa shu yerni `true` qilish kifoya. */
const SHOW_PRICES = false;

/** «Mahsulotlar» kartalari — SEO mahsulot sahifalariga olib boradi (har biri o'z surati bilan). */
const FEATURED_SLUGS = ["beton", "fbs-bloki", "plity-perekrytiya", "inertnye"] as const;

const STEPS = [
  { time: "5 daqiqa", title: "Ariza", text: "Telefon yoki saytdagi forma orqali hajm, marka va manzilni aytasiz." },
  { time: "10 daqiqa", title: "Kelishuv", text: "Narx, muddat va yetkazib berish sharti kelishiladi, shartnoma rasmiylashtiriladi." },
  { time: "1–2 soat", title: "Ishlab chiqarish", text: "Partiya rejaga qo'yiladi, xomashyo ajratiladi va laboratoriyadan o'tadi." },
  { time: "belgilangan vaqtda", title: "Yetkazish", text: "O'z mikserimizda obyektga yetkazamiz, sifat pasporti bilan." },
];

const REELS = [
  { src: "/media/zavod.mp4", poster: "/media/zavod.jpg", tag: "Beton uzeli", kicker: "01 · Ishlab chiqarish", title: "Siloslar va mikserlar parki", text: "Avtomatik dozalash, har partiya retsept bo'yicha." },
  { src: "/media/maydon.mp4", poster: "/media/maydon.jpg", tag: "Temir-beton hovli", kicker: "02 · Ombor", title: "Plitalar va bloklar ombordan tayyor", text: "Kran ostida yuklab, o'sha kuni jo'natamiz." },
  { src: "/media/xomashyo.mp4", poster: "/media/xomashyo.jpg", tag: "Xomashyo", kicker: "03 · Sifat", title: "Yuvilgan shag'al va qum", text: "Har yuk zavodga kirishda tekshiriladi." },
];

/** Beton mustahkamligining yoshga qarab o'sishi (28 kunlik markaga nisbatan, umumiy me'yor) — laboratoriya kartasi uchun. */
const STRENGTH = [
  { day: "3 kun", pct: 40 },
  { day: "7 kun", pct: 65 },
  { day: "14 kun", pct: 90 },
  { day: "28 kun", pct: 100 },
];

/**
 * `<script>` ichiga qo'yiladigan JSON: `<` va U+2028/U+2029 belgilari JSON unicode-escape ko'rinishiga
 * o'tkaziladi (ma'nosi o'zgarmaydi, JSON-LD o'quvchilari bir xil qiymatni oladi).
 */
const JSON_LD_UNSAFE = new RegExp("[<\\u2028\\u2029]", "g");
function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(JSON_LD_UNSAFE, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/**
 * Bosh sahifa — «yorqin B» maketi (2026-12-01): faqat zavod haqida (dastur ko'rinishlarisiz).
 * Hero → raqamlar lentasi → zavod videolari → zavod haqida (bento) → mahsulotlar → katalog →
 * ish tartibi → kalkulyator → aloqa va ariza → mobil ilova → joylashuv → poydevor. Fonda katak naqsh yo'q.
 */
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
  // Insof ECO: Android — serverdagi APK (bo'lmasa tugma chiqmaydi), iPhone — App Store (`lib/apk.ts`)
  const iosUrl = iosAppUrl();

  const phone = company.phone?.trim() || null;
  const email = company.email?.trim() || null;
  const hours = company.workingHours?.trim() || null;
  const years = company.foundedYear ? new Date().getFullYear() - company.foundedYear : null;
  const capacity = company.dailyCapacityM3 ? Number(company.dailyCapacityM3) : null;
  const telHref = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : "#ariza";
  const featured = FEATURED_SLUGS.map((s) => SEO_PRODUCTS.find((p) => p.slug === s)).filter((p) => p !== undefined);

  // Raqamlar lentasi — faqat sozlamada borlari (o'ylab topilgan raqam chiqmaydi)
  const stats = [
    capacity ? { value: capacity, suffix: "m³", label: "kunlik beton quvvati" } : null,
    years && years > 0 ? { value: years, suffix: "yil", label: "ishlab chiqarish tajribasi" } : null,
    products.length > 0 ? { value: products.length, suffix: "tur", label: "marka va mahsulot" } : null,
    { value: 28, suffix: "kun", label: "kubik sinovi har partiyaga" },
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
    image: `${SITE_URL}/media/hero.jpg`,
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
    <div className="bg-[#f5f8fe] font-[family-name:var(--font-tight)] text-[#0f1630]">
      {/* JSON-LD xavfsiz satrga aylantiriladi (safeJsonLd): sozlamalardagi matnda "</script>" bo'lsa ham
          skript tegi yopilib, sahifaga HTML/JS kiritib bo'lmasin */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <LandingHero name={company.name} phone={phone} />

      <main>
        {/* ───────── Raqamlar lentasi ───────── */}
        <section aria-label="Zavod raqamlari" className="mt-10 bg-[radial-gradient(60%_120%_at_90%_0,rgba(112,145,226,.45),transparent_60%),linear-gradient(120deg,#0c1738,#1f3577)] text-white">
          <dl className="mx-auto grid max-w-[1760px] grid-cols-2 gap-y-8 px-5 lg:px-10 py-10 sm:py-14 lg:grid-cols-4">
            {stats.map((s, i) => (
              <div key={s.label} className={`lg:px-[26px] ${i > 0 ? "lg:border-l lg:border-white/14" : "lg:pl-0"}`}>
                <dt className="sr-only">{s.label}</dt>
                <dd>
                  <span className="block text-[40px] leading-none font-black tracking-[-0.05em] tabular-nums sm:text-[clamp(38px,4.6vw,60px)]">
                    <StatValue value={s.value} />
                    <sup className="relative top-[.4em] ml-1 align-top text-[.4em] text-amber-400">{s.suffix}</sup>
                  </span>
                  <span className="mt-2 block text-[14px] text-[#b9c7ec]">{s.label}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        {/* ───────── Zavod jonli: 3 ta video ───────── */}
        <Section id="zavod" eyebrow="Zavod jonli" title={<>Siloslardan <Blue>obyektingizgacha</Blue></>}
          text="Yangiyo'ldagi zavod: beton qorish uzeli, temir-beton hovlisi va xomashyo maydoni bir hududda.">
          <Rail>
            {REELS.map((r) => (
              <article key={r.src} className="relative isolate aspect-[9/13] snap-start overflow-hidden rounded-3xl bg-[#c6d3ef] shadow-[0_30px_60px_-36px_rgba(15,22,48,.6)] max-sm:aspect-[9/14]">
                <Image src={r.poster} alt="" fill sizes="(min-width: 1024px) 33vw, 80vw" className="-z-20 object-cover" />
                <AutoClip src={r.src} poster={r.poster} className="absolute inset-0 -z-10 h-full w-full object-cover" />
                <div aria-hidden className="absolute inset-0 bg-[linear-gradient(180deg,rgba(12,23,56,.05)_40%,rgba(12,23,56,.85))]" />
                <span className="absolute top-4 left-4 inline-flex items-center gap-2 rounded-full bg-[rgba(12,23,56,.45)] px-2.5 py-1.5 text-[12px] font-semibold text-white backdrop-blur-sm">
                  <span className="size-[7px] rounded-full bg-[#ff4d4d]" />{r.tag}
                </span>
                <div className="absolute inset-x-0 bottom-0 grid gap-1.5 p-[22px] text-white">
                  <span className="font-mono text-[11px] tracking-[0.1em] text-amber-400 uppercase">{r.kicker}</span>
                  <h3 className="text-[24px] leading-[1.1] font-bold tracking-[-0.03em]">{r.title}</h3>
                  <p className="text-[14px] text-[#cdd8f5]">{r.text}</p>
                </div>
              </article>
            ))}
          </Rail>
        </Section>

        {/* ───────── Zavod haqida (bento) ───────── */}
        <Section id="zavod-haqida" eyebrow="Zavod haqida" title={<>Hammasi <Blue>bir hududda</Blue>: uzel, sex, laboratoriya</>}
          text={company.about ?? undefined}>
          <div className="grid gap-4 sm:grid-cols-2 lg:auto-rows-[minmax(150px,auto)] lg:grid-cols-6">
            <PhotoTile src="/media/zavod.jpg" pos="50% 45%" className="sm:col-span-2 lg:col-span-4 lg:row-span-2" tag="Beton uzeli"
              title="Zamonaviy beton qorish uzeli" text="Siloslar, avtomatik tarozi va dozalash. Har marka o'z retsepti bo'yicha, bir xil sifatda qoriladi." />
            {capacity ? (
              <Tile className="border-[#f9dc96] bg-linear-to-br from-[#fff7e3] to-[#ffe9b6] lg:col-span-2" title="Kunlik quvvat" text="Katta obyektni ham bir kunda yopamiz.">
                <div className="mt-auto text-[56px] leading-[.9] font-black tracking-[-0.05em] tabular-nums">
                  <StatValue value={capacity} /><span className="text-[24px]"> m³</span>
                </div>
              </Tile>
            ) : null}
            <Tile className={`border-transparent bg-linear-to-br from-insof-600 to-[#1f3577] text-white ${capacity ? "lg:col-span-2" : "lg:col-span-2 lg:row-span-2"}`}
              title="O'z mikserlar parki" text="Ijaraga emas, o'z texnikamizda yetkazamiz." dark>
              <Truck size={56} strokeWidth={1.4} className="mt-auto text-amber-400" />
            </Tile>
            <Tile className="lg:col-span-3" title="O'z laboratoriyamiz" text="Har partiyadan kubik olinadi, mustahkamlik 28 kun davomida kuzatiladi.">
              <div className="mt-auto flex h-[120px] items-end gap-2 pt-5" aria-label="Beton mustahkamligining o'sishi, %">
                {STRENGTH.map((s) => (
                  <div key={s.day} className="flex h-full flex-1 flex-col justify-end gap-1.5 text-center">
                    <span className="font-mono text-[11px] text-[#56627e] tabular-nums">{s.pct}%</span>
                    <span className={`block rounded-[8px_8px_3px_3px] ${s.pct >= 90 ? "bg-linear-to-b from-[#7091e2] to-insof-600" : "bg-linear-to-b from-[#d7e1f8] to-[#c3d2f3]"}`} style={{ height: `${s.pct}%` }} />
                    <span className="font-mono text-[11px] text-[#56627e]">{s.day}</span>
                  </div>
                ))}
              </div>
            </Tile>
            <PhotoTile src="/media/xomashyo.jpg" pos="50% 55%" className="lg:col-span-3" tag="Xomashyo"
              title="Tanlangan shag'al, qum va sement" text="Har yuk zavodga kirishda tekshiriladi." />
          </div>
        </Section>

        {/* ───────── Mahsulotlar ───────── */}
        <Section id="mahsulotlar" eyebrow="Mahsulotlar" title={<>Poydevordan tomgacha — <Blue>bitta zavoddan</Blue></>}
          action={<a href="#katalog" className="inline-flex items-center gap-2 rounded-xl bg-linear-to-b from-[#7091e2] to-insof-600 px-[18px] py-[11px] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_#4667bf]">Barcha mahsulotlar <ArrowRight size={16} /></a>}>
          <Rail cols="lg:grid-cols-4 sm:grid-cols-2">
            {featured.map((p) => (
              <Link key={p.slug} href={productPath("uz", p.slug)}
                className="group relative isolate flex min-h-[380px] snap-start flex-col justify-end overflow-hidden rounded-3xl bg-[#b8c7e8] text-white max-sm:min-h-[340px]">
                <Image src={p.image} alt={p.name.uz} fill sizes="(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 80vw"
                  className="-z-20 object-cover transition-transform duration-700 group-hover:scale-[1.07]" />
                <div aria-hidden className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,transparent_30%,rgba(12,23,56,.9))]" />
                <div className="grid gap-1.5 p-[22px]">
                  <h3 className="text-[24px] leading-tight font-bold tracking-[-0.03em]">{p.name.uz}</h3>
                  <p className="line-clamp-2 text-[14px] text-[#cfd9f4]">{p.short.uz}</p>
                  <span className="mt-2.5 flex items-center justify-between text-[14px] font-semibold">
                    Batafsil
                    <span className="grid size-[34px] place-items-center rounded-full bg-amber-400 text-[#1c1400] transition-transform group-hover:-rotate-45"><ArrowRight size={16} /></span>
                  </span>
                </div>
              </Link>
            ))}
          </Rail>
        </Section>

        {/* ───────── To'liq katalog ───────── */}
        <Section id="katalog" eyebrow="Katalog" title={<>Mahsulotlar <Blue>ro&apos;yxati</Blue></>}>
          {/* Mahsulot sahifalari (SEO): GOST jadvallari, kalkulyator, savol-javob — uz va ru */}
          <nav aria-label="Mahsulot sahifalari" className="flex flex-wrap gap-2">
            {SEO_PRODUCTS.map((p) => (
              <Link key={p.slug} href={productPath("uz", p.slug)} className="inline-flex items-center gap-2 rounded-full border border-[#dfe6f3] bg-white px-4 py-2 text-sm font-medium transition-colors hover:border-insof-600 hover:text-insof-700">
                {p.name.uz} <ArrowUpRight size={14} />
              </Link>
            ))}
            <Link href={articlePath("uz")} className="inline-flex items-center gap-2 rounded-full bg-[#1f3577] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-insof-700">
              Maqolalar <ArrowUpRight size={14} />
            </Link>
          </nav>
          {catalogProducts.length > 0 && (
            <div className="mt-8">
              <Catalog products={catalogProducts} groups={catalogGroups} showPrices={SHOW_PRICES} />
            </div>
          )}
        </Section>

        {/* ───────── Ish tartibi ───────── */}
        <Section id="jarayon" eyebrow="Qanday ishlaymiz" title={<>To&apos;rt qadam, <Blue>bir kunda</Blue></>}>
          <ol className="relative grid gap-[22px] sm:grid-cols-2 lg:grid-cols-4 lg:gap-[18px]">
            <span aria-hidden className="absolute top-7 bottom-7 left-[26.5px] w-[3px] rounded-full bg-linear-to-b from-insof-600 to-[#e9f0ff] sm:hidden lg:top-[27px] lg:right-7 lg:bottom-auto lg:left-7 lg:block lg:h-[3px] lg:w-auto lg:bg-linear-to-r lg:from-insof-600 lg:via-[#7091e2] lg:via-70% lg:to-[#e9f0ff]" />
            {STEPS.map((s, i) => (
              <li key={s.title} className="relative grid grid-cols-[56px_1fr] gap-x-4 gap-y-0.5 lg:grid-cols-1 lg:gap-2.5">
                <span className={`row-span-3 grid size-14 place-items-center rounded-[18px] border text-[20px] font-black shadow-[0_12px_24px_-16px_rgba(31,53,119,.6)] ${i === STEPS.length - 1 ? "border-amber-400 bg-amber-400 text-[#1c1400]" : "border-[#dfe6f3] bg-white text-insof-600"}`}>{i + 1}</span>
                <span className="font-mono text-[12px] text-insof-600">{s.time}</span>
                <h3 className="text-[19px] font-bold tracking-[-0.02em] lg:mt-1.5">{s.title}</h3>
                <p className="text-[14.5px] text-[#56627e]">{s.text}</p>
              </li>
            ))}
          </ol>
        </Section>

        {/* ───────── Kalkulyator ───────── */}
        <Section id="kalkulyator" eyebrow="Kalkulyator" title={<>Qancha <Blue>beton kerak?</Blue></>}
          text="O'lchamlarni metrda kiriting — hajm kub metrda chiqadi, ustiga 5 % zaxira qo'shiladi. Natijani bir bosishda arizaga uzatasiz.">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-center lg:gap-16">
            <ul className="space-y-5">
              <Tip icon={Ruler} title="Aniq o'lchamlar" text="Poydevor, pol yoki plita — tayyor shablonlardan boshlang, kerak bo'lsa o'zgartiring." />
              <Tip icon={Timer} title="Mikser soatini rejalashtirish" text="Hajm ma'lum bo'lsa, sotuv bo'limi nechta reys va qaysi soatda kelishini darrov aytadi." />
              <Tip icon={ShieldCheck} title="Zaxira hisobga olingan" text="Notekis asos va to'kilish uchun 5 % — quyish o'rtasida beton yetmay qolmaydi." />
            </ul>
            <Reveal delay={0.1}>
              <VolumeCalculator />
            </Reveal>
          </div>
        </Section>

        {/* ───────── Aloqa va ariza ───────── */}
        <section id="aloqa" className="scroll-mt-6 pt-16 sm:pt-[100px]">
          <div className="mx-auto max-w-[1760px] px-5 lg:px-10">
            <div className="relative isolate grid items-center gap-10 overflow-hidden rounded-[24px] px-[18px] py-8 text-white sm:rounded-[32px] sm:px-10 sm:py-14 lg:grid-cols-[1.1fr_1fr] lg:px-14 lg:py-16">
              <Image src="/media/zavod.jpg" alt="" fill sizes="100vw" className="-z-20 object-cover object-[50%_35%]" />
              <div aria-hidden className="absolute inset-0 -z-10 bg-[linear-gradient(100deg,rgba(15,30,80,.94),rgba(31,53,119,.8)_55%,rgba(79,110,190,.55))]" />
              <div>
                <Eyebrow light>Buyurtma</Eyebrow>
                <h2 className="mt-3.5 text-[clamp(32px,4.6vw,58px)] leading-none font-black tracking-[-0.045em] text-balance">
                  Zavod narxida, <span className="text-amber-400">to&apos;g&apos;ridan-to&apos;g&apos;ri</span>
                </h2>
                <p className="mt-3.5 max-w-[46ch] text-[17px] text-[#d3ddfa]">Formani to&apos;ldiring yoki qo&apos;ng&apos;iroq qiling — sotuv bo&apos;limi narx va yetkazish vaqtini aytadi.</p>
                {phone && <a href={telHref} className="mt-6 block font-mono text-[22px] font-semibold tabular-nums hover:text-amber-400">{phone}</a>}
                {company.phone2 && <a href={`tel:${company.phone2.replace(/[^\d+]/g, "")}`} className="mt-1 block font-mono text-[15px] text-[#d3ddfa] tabular-nums hover:text-white">{company.phone2}</a>}
                <dl className="mt-7 grid gap-4 text-[15px] sm:grid-cols-2">
                  {email && <Contact icon={Mail} label="Elektron pochta"><a href={`mailto:${email}`} className="hover:text-amber-400">{email}</a></Contact>}
                  {company.address && <Contact icon={MapPin} label="Manzil">{company.address}</Contact>}
                  {hours && <Contact icon={CalendarClock} label="Ish vaqti">{hours}</Contact>}
                  {company.legalName && (
                    <Contact icon={FileCheck2} label="Rekvizitlar">
                      {company.legalName}{company.inn && <span className="text-[#b9c7ec]"> · INN {company.inn}</span>}
                    </Contact>
                  )}
                </dl>
              </div>
              <div id="ariza" className="scroll-mt-6 rounded-[22px] bg-white/96 p-[22px] text-[#0f1630] shadow-[0_30px_60px_-30px_rgba(0,0,0,.6)] sm:p-7">
                <h3 className="text-[20px] font-bold tracking-[-0.02em]">Ariza qoldirish</h3>
                <p className="mt-1 mb-6 text-[14px] text-[#56627e]">Yulduzcha bilan belgilangan maydonlar to&apos;ldirilishi shart.</p>
                <LeadForm products={products.map((p) => ({ id: p.id, name: p.name, unit: p.unit }))} />
              </div>
            </div>
          </div>
        </section>

        {/* ───────── Mobil ilova (Insof ECO) ───────── */}
        <section id="ilova" className="scroll-mt-6 pt-16 sm:pt-[100px]">
          <div className="mx-auto max-w-[1760px] px-5 lg:px-10">
            <div className="grid items-center gap-8 rounded-[24px] bg-[radial-gradient(60%_120%_at_90%_0,rgba(112,145,226,.45),transparent_60%),linear-gradient(120deg,#0c1738,#1f3577)] px-[18px] py-8 text-white sm:rounded-[32px] sm:px-10 sm:py-14 lg:grid-cols-[1.1fr_1fr] lg:px-14">
              <div>
                <Eyebrow light>Mobil ilova</Eyebrow>
                <h2 className="mt-3.5 text-[clamp(32px,4.6vw,58px)] leading-none font-black tracking-[-0.045em] text-balance">
                  Insof ECO — <span className="text-amber-400">telefoningizda</span>
                </h2>
                <p className="mt-3.5 max-w-[46ch] text-[17px] text-[#d3ddfa]">Buyurtma bering, mashina qayerdaligini xaritada kuzating, QR-nakladnoyni ilovada tekshiring.</p>
              </div>
              <div className="grid gap-3">
                {apk.exists && (
                  <a href="/api/public/app/android" download
                    className="flex items-center gap-4 rounded-2xl bg-amber-400 px-5 py-4 text-[#1c1400] transition-transform active:scale-[0.98]">
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-white/40"><Download size={22} /></span>
                    <span className="min-w-0">
                      <span className="block text-[17px] font-bold">Android uchun yuklab olish</span>
                      <span className="block text-[13px] opacity-75">APK fayl · {apkSize(apk.size)}</span>
                    </span>
                  </a>
                )}
                <a href={iosUrl} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-4 rounded-2xl bg-white px-5 py-4 text-[#0f1630] transition-transform active:scale-[0.98]">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#e9f0ff] text-[#1f3577]"><Smartphone size={22} /></span>
                  <span className="min-w-0">
                    <span className="block text-[17px] font-bold">iPhone uchun yuklab olish</span>
                    <span className="block text-[13px] text-[#56627e]">App Store</span>
                  </span>
                </a>
                <Link href="/yuklab-olish" className="inline-flex items-center gap-1.5 pt-1 text-[14px] text-[#d3ddfa] hover:text-white">
                  O&apos;rnatish bo&apos;yicha qo&apos;llanma <ArrowUpRight size={14} />
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* ───────── Joylashuv ───────── */}
        <Section id="joylashuv" eyebrow="Joylashuv" title={<>Zavodimiz <Blue>shu yerda</Blue></>}
          text="Mahsulotni o'zingiz olib ketmoqchi bo'lsangiz manzil shu — yetkazib berish masofasi ham shu nuqtadan hisoblanadi.">
          <PlantLocation lat={company.lat} lng={company.lng} title={company.name} address={company.address} hours={hours} phone={phone} />
        </Section>
      </main>

      {/* ───────── Poydevor ───────── */}
      <footer className="mt-16 overflow-hidden bg-[#0c1738] text-[#9fb0d8] sm:mt-[100px]">
        <div className="mx-auto grid max-w-[1760px] gap-9 px-5 lg:px-10 pt-12 pb-[calc(84px+env(safe-area-inset-bottom))] lg:pb-7">
          <div className="grid gap-8 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
            <FootCol title="Zavod">
              <p className="max-w-xs">{company.about ?? "Tayyor beton va temir-beton mahsulotlari ishlab chiqaramiz."}</p>
            </FootCol>
            <FootCol title="Bo'limlar">
              <a href="#zavod" className="block hover:text-white">Zavod</a>
              <a href="#mahsulotlar" className="block hover:text-white">Mahsulotlar</a>
              <a href="#katalog" className="block hover:text-white">Katalog</a>
              <a href="#kalkulyator" className="block hover:text-white">Kalkulyator</a>
              <Link href={articlePath("uz")} className="block hover:text-white">Maqolalar</Link>
              <Link href="/yuklab-olish" className="block hover:text-white">Mobil ilova</Link>
            </FootCol>
            <FootCol title="Bog'lanish">
              {phone && <a href={telHref} className="block text-white tabular-nums hover:text-amber-400">{phone}</a>}
              {email && <a href={`mailto:${email}`} className="block hover:text-white">{email}</a>}
              {company.address && <p>{company.address}</p>}
            </FootCol>
            <FootCol title="Ish vaqti">
              {hours && <p>{hours}</p>}
              <Link href="/login" className="inline-flex items-center gap-1.5 pt-1 hover:text-white"><LogIn size={14} /> Xodimlar kirishi</Link>
            </FootCol>
          </div>
          {/* Katta INSOF yozuvi (logo shakli, public/brand/logo-*.svg bilan bir xil yo'llar) */}
          <svg viewBox="179 0 490 92" aria-hidden className="h-auto w-full">
            <g fill="#1b2c63">
              <path d="M179 1H206V86H179Z" /><path d="M217 1H247L290 48V1H316V86H290L243 38V86H217Z" />
              <path d="M337 1H428V22H354V34H428V77A9 9 0 0 1 419 86H328V66H402V54H328V10A9 9 0 0 1 337 1Z" />
              <path fillRule="evenodd" d="M453 1H526A13 13 0 0 1 539 14V73A13 13 0 0 1 526 86H453A13 13 0 0 1 440 73V14A13 13 0 0 1 453 1ZM469 23H510A3 3 0 0 1 513 26V62A3 3 0 0 1 510 65H469A3 3 0 0 1 466 62V26A3 3 0 0 1 469 23Z" />
              <path d="M551 1H639L620 22H577V38H610L589 61H577V86H551Z" />
            </g>
            <rect x="616" y="60" width="26" height="26" fill="#4667bf" />
          </svg>
          <div className="flex flex-wrap justify-between gap-3 border-t border-white/10 pt-5 text-[12px]">
            <span>© {new Date().getFullYear()} {company.legalName ?? company.name}. Barcha huquqlar himoyalangan.</span>
            <span>Yangiyo&apos;l, Toshkent viloyati</span>
          </div>
        </div>
      </footer>

      <MobileBar phone={phone} />
    </div>
  );
}

/* ───────── Kichik bo'laklar ───────── */

function Blue({ children }: { children: React.ReactNode }) {
  return <span className="text-insof-600">{children}</span>;
}

function Eyebrow({ children, light = false }: { children: React.ReactNode; light?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-mono text-[12px] font-medium tracking-[0.1em] uppercase ${light ? "text-[#ffd46b]" : "text-insof-600"}`}>
      <span className="h-0.5 w-[18px] bg-amber-400" />{children}
    </span>
  );
}

function Section({ id, eyebrow, title, text, action, children }: {
  id: string; eyebrow: string; title: React.ReactNode; text?: string; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-6 pt-16 sm:pt-[100px]">
      <div className="mx-auto max-w-[1760px] px-5 lg:px-10">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-6 sm:mb-10">
          <div className="grid max-w-[640px] gap-3">
            <Eyebrow>{eyebrow}</Eyebrow>
            <h2 className="text-[clamp(32px,4.6vw,58px)] leading-none font-black tracking-[-0.045em] text-balance">{title}</h2>
            {text && <p className="max-w-[52ch] text-[15.5px] text-[#56627e] sm:text-[17px]">{text}</p>}
          </div>
          {action}
        </div>
        {children}
      </div>
    </section>
  );
}

/** Kompyuterda to'r, telefonda barmoq bilan suriladigan karusel (yonidagi karta chetidan ko'rinadi). */
function Rail({ children, cols = "sm:grid-cols-3" }: { children: React.ReactNode; cols?: string }) {
  return (
    <div className={`-mx-5 grid snap-x snap-mandatory auto-cols-[78%] grid-flow-col gap-3 overflow-x-auto px-5 pb-1.5 [scrollbar-width:none] sm:mx-0 sm:grid-flow-row sm:auto-cols-auto sm:gap-4 sm:overflow-visible sm:px-0 ${cols} [&::-webkit-scrollbar]:hidden`}>
      {children}
    </div>
  );
}

function Tile({ title, text, className = "", dark = false, children }: { title: string; text: string; className?: string; dark?: boolean; children?: React.ReactNode }) {
  return (
    <div className={`relative flex min-w-0 flex-col gap-2.5 overflow-hidden rounded-3xl border border-[#dfe6f3] bg-white p-6 ${className}`}>
      <h3 className="text-[21px] leading-tight font-bold tracking-[-0.03em]">{title}</h3>
      <p className={`max-w-[40ch] text-[14.5px] ${dark ? "text-[#d6e0ff]" : "text-[#56627e]"}`}>{text}</p>
      {children}
    </div>
  );
}

function PhotoTile({ src, pos, tag, title, text, className = "" }: { src: string; pos: string; tag: string; title: string; text: string; className?: string }) {
  return (
    <div className={`relative isolate flex min-h-[280px] flex-col justify-end overflow-hidden rounded-3xl text-white ${className}`}>
      <Image src={src} alt="" fill sizes="(min-width: 1024px) 66vw, 100vw" className="-z-20 object-cover" style={{ objectPosition: pos }} />
      <div className="grid gap-2 bg-[linear-gradient(180deg,transparent,rgba(12,23,56,.88))] p-6 pt-16">
        <span className="justify-self-start rounded-md border border-white/35 bg-white/18 px-2 py-0.5 font-mono text-[11px]">{tag}</span>
        <h3 className="text-[21px] leading-tight font-bold tracking-[-0.03em]">{title}</h3>
        <p className="max-w-[46ch] text-[14.5px] text-[#d3ddfa]">{text}</p>
      </div>
    </div>
  );
}

function Tip({ icon: Icon, title, text }: { icon: typeof Ruler; title: string; text: string }) {
  return (
    <li className="flex gap-4">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#e9f0ff] text-[#1f3577]"><Icon size={20} strokeWidth={1.8} /></span>
      <div>
        <div className="text-[17px] font-bold tracking-[-0.01em]">{title}</div>
        <p className="mt-1 text-[15px] leading-relaxed text-[#56627e]">{text}</p>
      </div>
    </li>
  );
}

function Contact({ icon: Icon, label, children }: { icon: typeof Phone; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <Icon size={18} strokeWidth={1.8} className="mt-0.5 shrink-0 text-amber-400" />
      <div className="min-w-0">
        <dt className="font-mono text-[10px] tracking-[0.16em] text-[#b9c7ec] uppercase">{label}</dt>
        <dd className="mt-0.5">{children}</dd>
      </div>
    </div>
  );
}

function FootCol({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5">
      <b className="block text-white">{title}</b>
      {children}
    </div>
  );
}
