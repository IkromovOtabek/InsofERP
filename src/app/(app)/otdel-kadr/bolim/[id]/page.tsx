import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { parsePerms } from "@/lib/auth";
import { requirePage, requireRoles } from "@/lib/page-guard";
import { TEMPLATE_ROLE_OPTIONS } from "@/lib/perm-template";
import { PageHeader } from "@/components/ui";
import { DepartmentForm } from "../../bolim-form";
import { deptPositions } from "../data";

/** Ruxsatli bo'limni tahrirlash — faqat direktor. */
export default async function DepartmentPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePage("/otdel-kadr");
  await requireRoles(["DIRECTOR"]);
  const { id } = await params;
  const d = await db.department.findUnique({ where: { id }, include: { positions: { select: { id: true } } } });
  if (!d) notFound();
  return (
    <div>
      <PageHeader
        back={{ href: "/otdel-kadr?tab=lavozimlar", label: "Lavozimlar" }}
        title={d.name}
        info="Ruxsat yoki asosiy bo'lim o'zgarsa, shu bo'limdagi barcha login egalariga darhol qo'llanadi. Asosiy bo'limi o'zgarganlar tizimga qayta kiradi."
      />
      <DepartmentForm
        dept={{ id: d.id, name: d.name, note: d.note, role: d.role, perms: parsePerms(d.perms) ?? {}, positionIds: d.positions.map((p) => p.id) }}
        roles={TEMPLATE_ROLE_OPTIONS}
        positions={await deptPositions(d.id)}
      />
    </div>
  );
}
