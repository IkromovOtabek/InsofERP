import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireRoles, requireExcelImportPage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { canEditMaterials } from "@/lib/catalog";
import { Card, PageHeader } from "@/components/ui";
import { JournalImport } from "./journal-import";

/**
 * Sklad → Kirim → «Excel'dan yuklash»: kirim daftari (har qatorda o'z sanasi, yetkazuvchisi, TTN, to'lov turi)
 * bitta yuklashda kirim hujjatlariga bo'linib saqlanadi. Ustunlar — `JOURNAL_HEADERS`. Nakladnoy skaneri — `../new?scan=1`.
 * Saqlashdan oldin fayldagi tovarlarga kategoriya beriladi (qatorda yoki belgilab birdan).
 * Brigadalarga chiqim keyin Sklad → «Brigadalar» oynasida taqsimlanadi.
 */
export default async function PrixodJournalPage() {
  const s = await requireRoles(["PROCUREMENT", "WAREHOUSE"], { module: "stock", actions: ["receipt"] });
  await requireExcelImportPage("stock", "kirim"); // Excel orqali qo'shish — oyna ruxsati
  if (!canDo(s, "stock", "receipt")) redirect("/stock/prixod");
  const [warehouses, materials, suppliers] = await Promise.all([
    db.warehouse.findMany({ where: { isActive: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true } }),
    db.material.findMany({ select: { name: true, unit: true, category: true } }),
    db.supplier.findMany({ select: { name: true } }),
  ]);
  return (
    <div>
      <PageHeader back={{ href: "/stock/prixod", label: "Kirim" }} title="Excel orqali kirim"
        info="Kirim daftarini yuklang (bir kunlik yoki bir necha oylik): qatorlar sana, ta'minotchi va TTN bo'yicha alohida kirim hujjatlariga bo'linadi. Saqlashdan oldin hammasini tekshirasiz." />
      <Card className="max-w-6xl">
        <JournalImport
          warehouses={warehouses}
          materials={materials.map((m) => [m.name.trim().toLowerCase(), m.unit])}
          categories={Object.fromEntries(materials.map((m) => [m.name.trim().toLowerCase(), m.category]))}
          canEditCategory={canEditMaterials(s.role)}
          suppliers={suppliers.map((x) => x.name.trim().toLowerCase())}
          canAddSuppliers={canDo(s, "stock", "suppliers")}
          canDistribute={canDo(s, "stock", "brigade")}
        />
      </Card>
    </div>
  );
}
