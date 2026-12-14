"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Baholar fonda yangilanadi (`kickStaffRating`) — sahifa o'zi qayta o'qiydi; yashirin tabda emas */
export function AutoRefresh({ everySec = 60 }: { everySec?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, everySec * 1000);
    return () => clearInterval(t);
  }, [router, everySec]);
  return null;
}
