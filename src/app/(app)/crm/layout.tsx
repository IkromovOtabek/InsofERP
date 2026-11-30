import { getSession } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { CrmNav } from "./crm-nav";

/** Sotuv CRM qobig'i: bo'lim menyusi; telefonda pastki menyu uchun joy qoldiriladi. Kiruvchi qo'ng'iroq oynasi — butun ERP'da (`components/live-call.tsx`). */
export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  const calls = !!s && canDo(s, "crm", "calls");
  return (
    <div className="pb-20 lg:pb-0">
      <CrmNav callCenter={calls} />
      {children}
    </div>
  );
}
