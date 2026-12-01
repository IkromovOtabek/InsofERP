import type { Metadata } from "next";
import { Unbounded, Onest, JetBrains_Mono, Inter_Tight } from "next/font/google";
import { getCompany } from "@/lib/company";
import { SITE_URL } from "@/lib/site";
import { archivo } from "./tour/font";

/** Har korxona o'z bazasidan o'qiydi — build paytida statik tayyorlanmasin (aks holda bitta
 *  korxonaning ma'lumoti hammasiga chiqadi va build bazaga ulanishni talab qiladi). */
export const dynamic = "force-dynamic";

/**
 * Ommaviy sayt (landing) qobig'i.
 *
 * Sayt ERP'dan mustaqil ko'rinadi: `.site` sinfi slate tokenlarini asl (ochiq)
 * qiymatiga qaytaradi, shuning uchun xodimning dark rejimi bu sahifaga ta'sir
 * qilmaydi. Fon — beton kulrangi; qorong'i faqat hero, zavod lentasi va
 * poydevorda ishlatiladi, ya'ni sahifa ritmida.
 *
 * Shriftlar shu yerda ulanadi (butun ERP'ga emas):
 *  · Unbounded — sarlavhalar. Keng, geometrik grotesk — logotipdagi
 *    kvadratsimon "INSOF" harflariga eng yaqin shakl. O'zgaruvchan shrift,
 *    og'irlik alohida yuklanmaydi;
 *  · Onest — matn. Zamonaviy neytral sans, ekranda tekis o'qiladi;
 *  · JetBrains Mono — marka, raqam, teg: nakladnoy va pult yozuvi;
 *  · Archivo — bosh sahifa tepasidagi 3D zavod turi (dizayn paketidan, `tour/font.ts`).
 * Uchalasi ham kirillni qo'llab-quvvatlaydi — ruscha taqdimot uchun alohida
 * shrift kerak emas.
 */

const unbounded = Unbounded({ subsets: ["latin", "latin-ext", "cyrillic", "cyrillic-ext"], variable: "--font-unbounded", display: "swap" });
const onest = Onest({ subsets: ["latin", "latin-ext", "cyrillic"], variable: "--font-onest", display: "swap" });
const jetMono = JetBrains_Mono({ subsets: ["latin", "latin-ext", "cyrillic"], weight: ["400", "500", "600"], variable: "--font-jet-mono", display: "swap" });
// Bosh sahifa (2026-12 yorqin dizayn) — sarlavha va matn shu siqiq groteskda
const interTight = Inter_Tight({ subsets: ["latin", "latin-ext", "cyrillic"], variable: "--font-tight", display: "swap" });

// Qidiruvda "Insof JBI", "Insof beton", "Yangiyo'l beton zavodi" kabi so'rovlar bo'yicha
// topilishi uchun — kompaniya nomi DB'dan dinamik, qolgani mijoz qanday qidirishini hisobga oladi.
const KEYWORDS = [
  "Insof JBI",
  "Insof beton zavodi",
  "Insof Beton",
  "Yangiyo'l beton zavodi",
  "beton zavodi Yangiyo'l",
  "Toshkent viloyati beton zavodi",
  "tayyor beton",
  "tayyor beton narxi",
  "temir beton mahsulotlari",
  "temir beton buyumlari",
  "beton yetkazib berish",
  "mikser beton",
  "beton plita",
];

export async function generateMetadata(): Promise<Metadata> {
  const c = await getCompany();
  const title = `${c.name} — temir beton mahsulotlari`;
  const description = c.about ?? "Tayyor beton va temir-beton mahsulotlari ishlab chiqarish. Obyektga o'z transportimizda yetkazib beramiz.";
  return {
    metadataBase: new URL(SITE_URL),
    title: { absolute: title },
    description,
    keywords: KEYWORDS,
    alternates: { canonical: "/" },
    robots: { index: true, follow: true },
    openGraph: {
      title,
      description,
      type: "website",
      images: ["/media/zavod.jpg"],
      locale: "uz_UZ",
      url: "/",
      siteName: c.name,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/media/zavod.jpg"],
    },
  };
}

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`site ${unbounded.variable} ${onest.variable} ${jetMono.variable} ${interTight.variable} ${archivo.variable} min-h-screen bg-beton-100 text-beton-900`}>
      {children}
    </div>
  );
}
