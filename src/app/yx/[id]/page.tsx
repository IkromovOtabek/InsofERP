import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Info, Package, Phone, ShieldCheck, UserRound } from "lucide-react";
import { db } from "@/lib/db";
import { getCompany } from "@/lib/company";
import { dateRu, dateTime, fmtNum } from "@/lib/format";
import { waybillPublicPath, waybillQrValid } from "@/lib/waybill-qr";
import { QrScreen, QrField as Field, QrFooter, qrCard as card, qrCaption, qrMuted as muted, telHref } from "@/components/qr-screen";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const unitShort = (u: string) => (u === "m3" ? "m³" : u === "m2" ? "m²" : u);

/** "01A123BC" → 01 | A 123 BC, "01123ABC" → 01 | 123 ABC. Boshqa ko'rinishda — oddiy matn. */
function Plate({ plate }: { plate: string }) {
  const m = plate.replace(/\s+/g, "").toUpperCase().match(/^(\d{2})([A-Z]\d{3}[A-Z]{2}|\d{3}[A-Z]{3})$/);
  if (!m) return <span className="rounded-lg border-[2.5px] border-[#0f172b] px-2.5 py-1 text-[18px] font-extrabold tracking-[.06em]">{plate}</span>;
  const rest = m[2]!.replace(/^([A-Z])(\d{3})([A-Z]{2})$/, "$1 $2 $3").replace(/^(\d{3})([A-Z]{3})$/, "$1 $2");
  return (
    <span className="flex items-stretch overflow-hidden rounded-lg border-[2.5px] border-[#0f172b] bg-[#ffffff] text-[20px] font-extrabold tracking-[.06em]">
      <span className="border-r-[2.5px] border-[#0f172b] px-[9px] py-1">{m[1]}</span>
      <span className="whitespace-nowrap px-2.5 py-1">{rest}</span>
      <span className="flex flex-col items-center justify-center gap-0.5 px-[7px] text-[9px] tracking-[.04em]">
        <span aria-hidden className="flex h-2.5 w-4 flex-col"><span className="flex-1 bg-[#1eb5e8]" /><span className="flex-1 bg-[#ffffff]" /><span className="flex-1 bg-[#1eb53a]" /></span>UZ
      </span>
    </span>
  );
}

/**
 * Ommaviy sahifa — TTN (transport yuk xati) qog'ozidagi QR skanerlanganda ochiladi (login yo'q). Kim skanerlasa ham
 * (mijoz, obyektdagi prorab, qo'riqchi, haydovchi) bir savolga javob oladi: «yuk xati haqiqiymi va unda nima bor?».
 * Ko'rinish — nakladnoy tekshiruvi (`/verify`) uslubida. Narx, summa, sotuvchi va izohlar chiqmaydi — faqat qog'ozdagi
 * ma'lumot. Kalit mos kelmasa — 404 (id mavjudligi ham oshkor bo'lmaydi).
 */
export default async function PublicWaybillPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ k?: string }> }) {
  const { id } = await params;
  const { k } = await searchParams;
  if (!waybillQrValid(id, k)) notFound();
  const w = await db.waybill.findUnique({ where: { id }, include: { lines: { orderBy: { pos: "asc" } } } });
  if (!w) notFound();
  const company = await getCompany();
  const now = new Date();
  const cancelled = w.status === "CANCELLED";
  const posted = w.status === "POSTED";
  const units = [...new Set(w.lines.map((l) => l.unit))];
  const totals = units.map((u) => `${fmtNum(w.lines.filter((l) => l.unit === u).reduce((s, l) => s + Number(l.qty), 0), 3)} ${unitShort(u)}`);
  const phone = company.phone;
  const pill = (text: string, cls: string) => <span className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] font-bold ${cls}`}>{text}</span>;

  return (
    <QrScreen head={{
      tone: cancelled ? "red" : posted ? "blue" : "amber", brand: company.legalName ?? company.name, brandSub: company.address ?? "Beton zavodi",
      eyebrow: "TRANSPORT YUK XATI",
      title: cancelled ? "Bekor qilingan" : posted ? "Haqiqiy yuk xati" : "Rasmiylashtirilmoqda",
      sub: cancelled ? "Bu yuk xati zavod tomonidan bekor qilingan." : posted ? "Zavod tizimida ro'yxatga olingan. Ma'lumot real vaqtda." : "Yuk xati yozilgan, korxona hali yakunlamagan.",
      badge: cancelled ? "x" : posted ? "check" : "clock", badgeLabel: cancelled ? "Bekor qilingan" : posted ? "Tasdiqlandi" : "Kutilmoqda",
      effect: posted ? "sparks" : undefined,
    }}>
      {cancelled && (
        <section className="vf-up vf-d2 flex items-center gap-3.5 rounded-[18px] bg-[#e7000b] p-[18px] text-[#ffffff]">
          <div className="vf-stop grid h-14 w-14 shrink-0 place-items-center bg-[#ffffff] text-[12px] font-extrabold tracking-[.04em] text-[#e7000b] [clip-path:polygon(30%_0,70%_0,100%_30%,100%_70%,70%_100%,30%_100%,0_70%,0_30%)]">STOP</div>
          <div className="flex flex-col gap-[3px]">
            <span className="text-[16px] font-extrabold">Yukni qabul qilmang</span>
            <span className="text-[13px] leading-[19px] opacity-95">Shu qog&apos;oz bilan kelgan mashina haqida zavodga xabar bering.</span>
          </div>
        </section>
      )}

      <section className={`vf-up vf-d2 flex flex-col gap-4 ${card}`}>
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-col">
            <span className={muted}>TTN</span>
            <span className="truncate text-[22px] font-extrabold tracking-[-.01em]">№ {w.no}</span>
          </div>
          {cancelled ? pill("Bekor", "bg-[#fef2f2] text-[#c10007] shadow-[inset_0_0_0_1.5px_#ffc9c9]")
            : posted ? pill("Tasdiqlangan", "bg-[#009966] text-[#ffffff]") : pill("Qoralama", "bg-[#fffbeb] text-[#b45309]")}
        </div>
        <div className={`grid grid-cols-2 gap-x-3 gap-y-3.5 ${cancelled ? "opacity-80" : ""}`}>
          <Field label="Kimga" value={w.customerName} /><Field label="Sana" value={dateRu(w.date)} />
          <Field label="Ortish joyi" value={w.loadPlace ?? "—"} /><Field label="Tushirish joyi" value={w.destination ?? "—"} />
        </div>
      </section>

      <section className={`vf-up vf-d3 flex flex-col gap-3 ${card}`}>
        <div className="flex items-center justify-between gap-2">
          <span className={qrCaption}>YUK · {w.lines.length} QATOR</span>
          <span className="text-[13px] font-bold text-[#1447e6]">{totals.join(" · ")}</span>
        </div>
        {w.lines.map((l) => (
          <div key={l.id} className="flex items-center gap-3 rounded-[14px] bg-[#f5f6f8] p-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#eff6ff] text-[#155dfc]"><Package size={20} aria-hidden /></span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] font-bold">{l.productName}</span>
              {l.note && <span className="truncate text-[12px] text-[#5f7088]">{l.note}</span>}
            </div>
            <span className="shrink-0 text-right"><span className="text-[20px] font-extrabold tracking-[-.02em]">{fmtNum(Number(l.qty), 3)}</span> <span className="text-[13px] font-bold text-[#5f7088]">{unitShort(l.unit)}</span></span>
          </div>
        ))}
      </section>

      {(w.vehicle || w.driverName) && (
        <section className={`vf-up vf-d4 flex flex-col gap-3.5 ${card}`}>
          <span className={qrCaption}>MASHINA</span>
          {w.vehicle && <div className="flex flex-wrap items-center gap-3.5"><Plate plate={w.vehicle} /></div>}
          {w.driverName && (
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#eff6ff] text-[#155dfc]"><UserRound size={20} aria-hidden /></span>
              <div className="flex flex-col"><span className={muted}>Haydovchi</span><span className="text-[15px] font-bold">{w.driverName}</span></div>
            </div>
          )}
        </section>
      )}

      {cancelled ? (
        <section className={`vf-up vf-d5 flex items-start gap-3 ${card}`}>
          <Info size={22} className="mt-px shrink-0 text-[#5f7088]" aria-hidden />
          <p className="m-0 text-[13.5px] leading-5 text-[#314158]">Buyurtma o&apos;z kuchida bo&apos;lsa, yuk yangi yuk xati va yangi QR bilan keladi.</p>
        </section>
      ) : (
        <section className="vf-up vf-d5 flex items-start gap-3 rounded-[18px] bg-[#ecfdf5] px-[18px] py-4">
          <ShieldCheck size={22} className="mt-px shrink-0 text-[#007a55]" aria-hidden />
          <p className="m-0 text-[13.5px] leading-5 font-medium text-[#065f46]">Qog&apos;ozdagi yuk, miqdor va mashina raqami shu ekrandagi bilan bir xil bo&apos;lsa, yukni qabul qilishingiz mumkin.</p>
        </section>
      )}

      {phone && (
        <section className="vf-up vf-d6 grid">
          <a href={telHref(phone)} className="flex min-h-[52px] items-center justify-center gap-2 rounded-[14px] bg-[#0f172b] text-[14px] font-extrabold text-[#ffffff] no-underline"><Phone size={18} aria-hidden />Zavodga qo&apos;ng&apos;iroq</a>
        </section>
      )}

      <QrFooter checked={`Tekshirildi ${dateTime(now)}`} refresh="Qayta tekshirish" href={waybillPublicPath(w.id)} color={cancelled ? "#c10007" : "#1447e6"} staff={{ href: `/logistika/ttn/${w.id}`, label: "Korxona xodimimisiz? ERP'da ochish" }} />
    </QrScreen>
  );
}
