import { ClipboardList, Star } from "lucide-react";
import { Tabs } from "@/components/ui";

/** Tahlil → Xodimlar oynalari. «Qilgan ishlari» — faqat direktorga. */
export function StaffTabs({ current, director }: { current: "baho" | "ishlar"; director: boolean }) {
  if (!director) return null;
  return <Tabs current={current} items={[
    { key: "baho", label: "Xodimlar bahosi", href: "/bi-tahlil/xodimlar", icon: Star },
    { key: "ishlar", label: "Qilgan ishlari", href: "/bi-tahlil/xodimlar/ishlar", icon: ClipboardList },
  ]} />;
}
