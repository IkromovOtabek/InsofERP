import { Archive, BellRing, Cctv, LayoutDashboard, PlugZap, Server, SlidersHorizontal } from "lucide-react";
import type { Session } from "@/lib/auth";
import { canManage } from "@/lib/kamera/access";
import { pathAllowed } from "@/lib/nav";
import { Tabs } from "@/components/ui";

const PAGES = [
  { href: "/kameralar", label: "Umumiy", icon: LayoutDashboard },
  { href: "/kameralar/jonli", label: "Jonli kuzatuv", icon: Cctv },
  { href: "/kameralar/arxiv", label: "Arxiv", icon: Archive },
  { href: "/kameralar/hodisalar", label: "Hodisalar", icon: BellRing },
  { href: "/kameralar/ulash", label: "Ulash", icon: PlugZap, manage: true },
  { href: "/kameralar/qurilmalar", label: "Qurilmalar", icon: Server, manage: true },
  { href: "/kameralar/sozlamalar", label: "Sozlamalar", icon: SlidersHorizontal, manage: true },
];

/** Kameralar bo'limi sahifalari — faqat xodimga ochiqlari. */
export function CameraTabs({ s, current }: { s: Session; current: string }) {
  const items = PAGES.filter((p) => pathAllowed(p.href, s.role, s.perms) && (!p.manage || canManage(s)));
  if (items.length < 2) return null;
  return <Tabs current={current} items={items.map((p) => ({ key: p.href, label: p.label, href: p.href, icon: p.icon }))} />;
}
