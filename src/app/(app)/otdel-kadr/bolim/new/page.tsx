import { requirePage, requireRoles } from "@/lib/page-guard";
import { TEMPLATE_ROLE_OPTIONS } from "@/lib/perm-template";
import { PageHeader } from "@/components/ui";
import { DepartmentForm } from "../../bolim-form";
import { deptPositions } from "../data";

/** Yangi ruxsatli bo'lim — faqat direktor. `back=employees` — Xodimlar sahifasidan kelgan, saqlangach o'sha yerga qaytadi. */
export default async function NewDepartmentPage({ searchParams }: { searchParams: Promise<{ back?: string }> }) {
  await requirePage("/otdel-kadr");
  await requireRoles(["DIRECTOR"]);
  const { back } = await searchParams;
  const fromStaff = back === "employees";
  return (
    <div>
      <PageHeader
        back={fromStaff ? { href: "/employees", label: "Xodimlar" } : { href: "/otdel-kadr?tab=lavozimlar", label: "Lavozimlar" }}
        title="Yangi bo'lim"
        info="Bo'limga nom bering, qaysi tizim bo'limi asosida ishlashini va ruxsatlarini belgilang. Shu bo'limdagi lavozimga login berilsa, xodim shu ruxsatlar bilan kiradi."
      />
      <DepartmentForm roles={TEMPLATE_ROLE_OPTIONS} positions={await deptPositions()} back={fromStaff ? "employees" : undefined} />
    </div>
  );
}
