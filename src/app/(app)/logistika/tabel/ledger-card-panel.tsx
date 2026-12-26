"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import type { LedgerRow } from "@/lib/driver-ledger";
import { DrillPanel } from "@/components/drill-panel";
import { cardPartHref, isCardKey, LedgerRowDetail, ledgerCardDrill, PUBLIC_CARDS } from "./ledger-cards";

/** Panel holati — faqat shu parametrlar farq qilsa, varaq o'sha-o'sha: serverga borilmaydi. */
const CARD_PARAMS = ["karta", "tur", "qator"];

/**
 * Hisob varag'i kartalari (`children`) va ular ochadigan panel. Panel varaqning brauzerdagi qatorlaridan chiziladi: karta,
 * tarkib yoki yozuv bosilganda faqat manzil o'zgaradi (`history.pushState`) — ilgari har bosishda butun oy varag'i serverdan
 * qayta kelardi (~1 MB). Havolalar haqiqiy: yangi tabda ochish, tashqaridan `?karta=` bilan kelish va «Ortga» ishlaydi.
 * `base` — ekrandagi varaqning havolasi (karta parametrlarisiz).
 */
export function LedgerCardPanel({ base, rows, period, showMoney, canEdit, children }: {
  base: string; rows: LedgerRow[]; period: string; showMoney: boolean; canEdit: boolean; children: React.ReactNode;
}) {
  const sp = useSearchParams();
  const k = sp.get("karta") ?? undefined, tur = sp.get("tur"), qator = sp.get("qator");
  const karta = isCardKey(k) && (showMoney || PUBLIC_CARDS.includes(k)) ? k : null;
  const href = useMemo(() => (p: Record<string, string>) => {
    const [path, q] = base.split("?");
    const u = new URLSearchParams(q);
    for (const [key, v] of Object.entries(p)) u.set(key, v);
    return `${path}?${u}`;
  }, [base]);
  const drill = useMemo(() => (karta ? ledgerCardDrill(karta, tur, rows, null, period, href) : null), [karta, tur, rows, period, href]);
  const row = karta && qator ? rows.find((r) => r.id === qator) ?? null : null;

  const onClickCapture = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
    // «Ortga» (`BackLink`) — tarix bo'yicha o'zi qaytadi
    if (!a || a.hasAttribute("data-fallback")) return;
    const to = new URL(a.href);
    const own = new URL(to);
    for (const p of CARD_PARAMS) own.searchParams.delete(p);
    if (own.href !== new URL(href({}), location.origin).href) return;
    e.preventDefault(); // `Link` bekor qilingan bosishda o'tmaydi
    if (to.href !== location.href) window.history.pushState(null, "", to.pathname + to.search);
  };

  return (
    <div onClickCapture={onClickCapture}>
      {children}
      {drill && karta && <DrillPanel drill={drill} closeHref={href(tur ? { karta } : {})} partHref={cardPartHref(karta, href)} />}
      {row && karta && <LedgerRowDetail r={row} closeHref={href({ karta, ...(tur ? { tur } : {}) })} showMoney={showMoney}
        editHref={canEdit && row.kind === "trip" ? href({ tahrir: row.id }) : null} />}
    </div>
  );
}
