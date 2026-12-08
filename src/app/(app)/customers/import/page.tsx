import { requireRoles, requireExcelImportPage } from "@/lib/page-guard";
import { Card, Checkbox, PageHeader } from "@/components/ui";
import { ExcelImport } from "@/components/excel-import";
import { importCustomersFromExcel } from "../actions";
import { PARTY_FIELDS } from "@/lib/party-fields";
import { defaultCreditLimit } from "@/lib/finance";
import { money } from "@/lib/format";

/**
 * Mijozlar → "Excel import": real korxonaning mijozlar ro'yxati (1C / Excel'dan) bir martada kartalarga tushadi.
 * Takroriylik INN → telefon → nom bo'yicha tekshiriladi; boshlang'ich qarz alohida — "Boshlang'ich qoldiqlar" bo'limida.
 */
export default async function CustomersImportPage() {
  const s = await requireRoles(["SALES", "ACCOUNTING", "FINANCE"], { module: "customers", actions: ["edit"] });
  await requireExcelImportPage("customers", "mijozlar"); // Excel orqali qo'shish — oyna ruxsati
  const canLimit = ["FINANCE", "ACCOUNTING", "DIRECTOR"].includes(s.role);
  // Standart limit — direktor Sozlamalar → Limitlar'da belgilaydi (0 — yangi mijoz naqd/avans bilan ishlaydi)
  const limit = await defaultCreditLimit();
  const def = limit > 0 ? money(limit) : "0 (qarzga berilmaydi)";
  return (
    <div>
      <PageHeader
        back={{ href: "/customers", label: "Mijozlar" }}
        title="Excel orqali mijoz qo'shish"
        info="Har qator — mijoz kartasi. INN (bo'lmasa telefon, keyin nomi) bo'yicha bazada bor mijoz topilsa yangi karta ochilmaydi. Boshlang'ich qarzlar — «Boshlang'ich qoldiqlar» bo'limida."
      />
      <Card className="max-w-6xl">
        <ExcelImport
          action={importCustomersFromExcel}
          submitLabel="Mijozlarni qo'shish"
          templateName="mijozlar-namuna"
          example={{ name: "\"QURILISH INVEST\" MCHJ", inn: "305123456", phone: "+998 90 123 45 67", address: "Toshkent sh., Chilonzor t., 5-uy", contactPerson: "Karimov Anvar (ta'minotchi)", creditLimit: 100000000 }}
          fields={[
            ...PARTY_FIELDS,
            { key: "creditLimit", label: "Kredit limit", hint: canLimit ? `bo'sh — standart ${def}` : `faqat buxgalteriya/direktor belgilaydi — sizda standart ${def} qo'yiladi`, synonyms: ["limit", "лимит", "kredit", "кредит"] },
          ]}
        >
          <Checkbox name="updateExisting" defaultChecked label="Bazada bor mijozlarning kartasini fayldagi ma'lumot bilan to'ldirish — bo'sh kataklar eski qiymatni o'chirmaydi" />
        </ExcelImport>
      </Card>
    </div>
  );
}
