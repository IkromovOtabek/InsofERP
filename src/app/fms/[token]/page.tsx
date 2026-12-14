import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCompany } from "@/lib/company";
import { fmsInviteValid } from "@/lib/fms";
import { QrScreen } from "@/components/qr-screen";
import { FmsConnectForm } from "./connect-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "GPS qurilmani ulash", robots: { index: false, follow: false } };

/**
 * Ommaviy sahifa (login yo'q) — logistika xodimlarga yuboradigan havola: FMS GPS qurilmasini korxona logistikasiga ulash.
 * Kalit noto'g'ri yoki havola yangilangan bo'lsa — 404. Mantiq: `lib/fms.ts`.
 */
export default async function FmsConnectPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await fmsInviteValid(token))) notFound();
  const company = await getCompany();
  return (
    <QrScreen head={{
      tone: "blue", brand: company.legalName ?? company.name, brandSub: "Logistika bo'limi",
      eyebrow: "GPS INTEGRATSIYA", title: "FMS GPS qurilmani ulash",
      sub: "Mashinangizdagi GPS-treker logistika xaritasida ko'rinadi.", badge: "check", badgeLabel: "GPS",
    }}>
      <FmsConnectForm token={token} />
    </QrScreen>
  );
}
