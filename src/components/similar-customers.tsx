"use client";

import { useRef, useState } from "react";
import { Callout } from "@/components/ui";
import { similarCustomersAction } from "@/app/(app)/customers/similar";
import type { SimilarCustomer } from "@/lib/customer-phone";

/**
 * Yangi mijoz yozilayotganda o'xshash kartalar (nomi yoki telefoni yaqin) — takror karta ochilmasin. `check` maydondan chiqqanda
 * chaqiriladi; javob kech kelsa (yana yozilgan bo'lsa) eskisi tashlanadi.
 */
export function useSimilarCustomers(exceptId: string | null = null) {
  const [list, setList] = useState<SimilarCustomer[]>([]);
  const last = useRef(0);
  const check = (name: string, phone: string) => {
    const n = ++last.current;
    if (name.trim().length < 3 && phone.replace(/\D/g, "").length < 9) { setList([]); return; }
    void similarCustomersAction(name, phone, exceptId).then((r) => { if (n === last.current) setList(r); }).catch(() => {});
  };
  return { list, check };
}

/** Topilganlar ro'yxati. `onPick` berilsa — bosib o'sha mijoz tanlanadi, bo'lmasa kartasi ochiladi. */
export function SimilarCustomers({ list, onPick, cardHref }: { list: SimilarCustomer[]; onPick?: (id: string) => void; cardHref?: (id: string) => string }) {
  if (!list.length) return null;
  const cls = "font-medium underline underline-offset-2";
  return (
    <Callout tone="warning" title="O'xshash mijoz bor — takror ochmang">
      <ul className="mt-1 space-y-1">
        {list.map((c) => (
          <li key={c.id} className="[overflow-wrap:anywhere]">
            {onPick
              ? <button type="button" className={cls} onClick={() => onPick(c.id)}>{c.name}</button>
              : <a className={cls} href={(cardHref ?? ((id) => `/customers/${id}`))(c.id)}>{c.name}</a>}
            <span className="ml-1.5 text-xs">{c.why}</span>
          </li>
        ))}
      </ul>
    </Callout>
  );
}
