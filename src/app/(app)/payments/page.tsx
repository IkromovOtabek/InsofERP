import { ExcelImportOnly } from "@/components/excel-export";
import { CalendarCheck, FileSpreadsheet, Link2Off } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { LinkButton, PageHeader } from "@/components/ui";
import { AccountMatrix, KassaDateBar, KassaJurnalTab, kassaRange } from "./kassa-jurnal";
import { canDo } from "@/lib/permissions";
import { UNLINKED_WHERE } from "@/lib/unlinked-payments";

/**
 * Kassa / bank — tepada sana, ostida hisoblar matritsasi (shu davr boshidagi qoldiq, kirim/chiqim, davr oxiridagi
 * qoldiq) va Kassa jurnali — kassa va bank hisoblari bo'yicha barcha kirim/chiqim (Google jadvalidagi «Kassa» varag'i kabi).
 * «Excel orqali qo'shish» — Kassa jurnali ustunlaridagi fayl kirim/chiqim bo'lib yoziladi (`payments/import`).
 * Ilgari bu yerda «To'lovlar» va «Realizatsiya jurnali» tablari ham bor edi — olib tashlandi (2026-11-13).
 */
export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; account?: string; kind?: string; manba?: string; q?: string; import?: string }> }) {
  const sp = await searchParams;
  const s = await requirePage("/payments");
  const canImport = canDo(s, "payments", "import");
  const canBalance = !!s && canDo(s, "payments", "balance");
  // Qator tafsilotidagi «Tahrirlash» — tugmalarni server har qator uchun alohida hal qiladi (`row-detail.ts`),
  // bu yerda faqat tahrir oynasi ro'yxatlari yuklanadimi
  const canEdit = !!s && canDo(s, "cashflow", "edit");
  // Tahrirdagi sub manba yonida «+» — Kirim-Chiqim formasidagi qoida (`lib/quick-add-actions.ts` → canCashAdd)
  const canAddSub = !!s && (canDo(s, "cashflow", "create") || canDo(s, "moliya", "categories"));
  // Tahrirda kredit / qarz tanlovi yonida «+» — `quickAddLoan` qoidasi
  const canAddLoan = !!s && (canDo(s, "cashflow", "create") || canDo(s, "moliya", "loans"));

  const [accounts, unlinked] = await Promise.all([
    db.cashAccount.findMany({ where: { isActive: true }, orderBy: [{ type: "asc" }, { name: "asc" }], select: { id: true, name: true, type: true } }),
    // Mijozi bog'lanmagan savdo to'lovlari — bo'lsa tugma chiqadi
    db.cashTransaction.count({ where: UNLINKED_WHERE }),
  ]);

  return (
    <div>
      <PageHeader
        title="Kassa / bank"
        action={canImport || canBalance || unlinked > 0 ? (
          <div className="flex flex-wrap gap-2">
            {unlinked > 0 && <LinkButton href="/payments/boglanmagan" variant="secondary"><Link2Off size={15} /> Bog&apos;lanmagan to&apos;lovlar ({unlinked})</LinkButton>}
            {canBalance && <LinkButton href="/payments/qoldiq" variant="secondary"><CalendarCheck size={15} /> Oy oxiri qoldiqlari</LinkButton>}
            {canImport && <ExcelImportOnly module="payments" win="kassa"><LinkButton href="/payments/import" variant="secondary"><FileSpreadsheet size={15} /> Excel orqali qo&apos;shish</LinkButton></ExcelImportOnly>}
          </div>
        ) : undefined}
      />

      {/* Sana — eng tepada: matritsa ham, jurnal ham shu davr bo'yicha */}
      <KassaDateBar sp={sp} />

      {/* Hisob ustuni nomi bosilsa — kassa jurnali shu hisob bo'yicha; to'liq hisob ko'chirmasi — Kirim-Chiqimda */}
      <AccountMatrix accounts={accounts} range={kassaRange(sp)} />

      <KassaJurnalTab accounts={accounts} sp={sp} canEdit={canEdit} canAddSub={canAddSub} canAddLoan={canAddLoan} />
    </div>
  );
}
