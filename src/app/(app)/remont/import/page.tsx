import { db } from "@/lib/db";
import { requireExcelImportPage, requireRoles } from "@/lib/page-guard";
import { matchKey } from "@/lib/excel";
import { ExcelImport } from "@/components/excel-import";
import { Card, PageHeader } from "@/components/ui";
import { importTasks } from "../actions";

export const metadata = { title: "Remont rejasini yuklash" };

export default async function ImportRepairTasks() {
  await requireRoles([], { module: "remont", actions: ["manage"] });
  await requireExcelImportPage("remont", "remont");
  const staff = await db.employee.findMany({ where: { isActive: true }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } });
  return (
    <div>
      <PageHeader title="Remont rejasini Excel'dan yuklash" back={{ href: "/remont", label: "Remont nazorati" }} info="Har qator bitta vazifa. Fayldagi mas'ul ismi ERP'dagi xodimga mos kelmasa, ustunlar ostidagi moslash jadvalida tanlang. Bazada bor vazifa takrorlanmaydi." />
      <Card>
        <ExcelImport action={importTasks} submitLabel="Vazifalarni qo'shish" templateName="remont-reja-namuna"
          example={{ date: "04.01.2027", line: "FBS sexi", equipment: "Vibropress", title: "Moyini almashtirish", assignee: staff[0]?.fullName ?? "Aliyev Vali" }}
          fields={[
            { key: "date", label: "Sana", required: true, hint: "04.01.2027", synonyms: ["sana", "kun", "дата", "сана", "date"] },
            { key: "equipment", label: "Uskuna", required: true, synonyms: ["uskuna", "ускуна", "оборудован", "stanok", "станок", "agregat", "mexanizm"] },
            { key: "title", label: "Bajariladigan ish", required: true, synonyms: ["bajariladigan", "vazifa", "ish nomi", "ish", "иш", "вазифа", "работ", "задач"] },
            { key: "assignee", label: "Mas'ul xodim", required: true, synonyms: ["mas'ul", "mas’ul", "masul", "масъул", "ответствен", "xodim", "ijrochi", "исполнитель"],
              valueMap: { newLabel: "Xodimni tanlang", options: staff.map((e) => ({ value: e.id, label: `${e.fullName} — ${e.position}`, aliases: [matchKey(e.fullName)] })) } },
            { key: "line", label: "Yo'nalish", hint: "sex yoki uchastka", synonyms: ["yo'nalish", "yo‘nalish", "yonalish", "йўналиш", "направлен", "sex", "цех", "uchastka", "участок"] },
          ]} />
      </Card>
    </div>
  );
}
