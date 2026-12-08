import Link from "next/link";
import { ArrowRight, CalendarClock } from "lucide-react";
import type { Session } from "@/lib/auth";
import { pathAllowed } from "@/lib/nav";
import { duePromises, type DuePromise } from "@/lib/debt-promises";
import { dateRu, fmtJami } from "@/lib/format";

/**
 * Sanasi kelgan qarz va'dalari banneri — bosh sahifa va debitorka / kreditorka sahifalarida. Har qator akt sverkaga olib boradi
 * (o'sha yerda «Bajarildi» / «Bekor»). Kim ko'radi: shu varaqni ochish huquqi borlar (`/bi-tahlil/mijozlar/...`).
 */
const BASE = { customer: "/bi-tahlil/mijozlar/xaridorlar", supplier: "/bi-tahlil/mijozlar/taminotchilar" } as const;

export async function DuePromisesBanner({ s, who, limit = 6 }: { s: Session; who?: "customer" | "supplier"; limit?: number }) {
  const sides = (who ? [who] : (["customer", "supplier"] as const)).filter((w) => pathAllowed(BASE[w], s.role, s.perms));
  if (!sides.length) return null;
  const all = await duePromises(sides.length === 1 ? sides[0] : undefined);
  const groups = sides.map((w) => ({ w, rows: all.filter((p) => p.who === w) })).filter((g) => g.rows.length);
  if (!groups.length) return null;
  return (
    <div className="space-y-2">
      {groups.map(({ w, rows }) => <Group key={w} who={w} rows={rows} limit={limit} />)}
    </div>
  );
}

function Group({ who, rows, limit }: { who: "customer" | "supplier"; rows: DuePromise[]; limit: number }) {
  const sum = rows.reduce((t, r) => t + r.amount, 0);
  const late = rows.filter((r) => r.late > 0).length;
  const sup = who === "supplier";
  return (
    <div className={`rounded-lg border px-4 py-3 text-sm ${late ? "border-red-300 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
      <Link href={BASE[who]} className="flex items-center justify-between gap-3 font-medium hover:underline">
        <span className="flex items-center gap-2"><CalendarClock size={16} /> {sup ? "Ta'minotchiga to'lash kuni keldi" : "Mijozlar qarzni to'lash kuni keldi"}: {rows.length} ta · {fmtJami(sum)} so&apos;m{late ? ` · ${late} tasi kechikkan` : ""}</span>
        <span className="inline-flex shrink-0 items-center gap-1">{sup ? "Kreditorka" : "Debitorka"} <ArrowRight size={14} /></span>
      </Link>
      <ul className="mt-2 divide-y divide-current/10">
        {rows.slice(0, limit).map((r) => (
          <li key={r.id}>
            <Link href={`${BASE[who]}/${r.partyId}?tab=akt`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 hover:underline">
              <span className="min-w-0 truncate font-medium">{r.name}{r.note ? <span className="font-normal opacity-75"> · {r.note}</span> : null}</span>
              <span className="tabular shrink-0">{fmtJami(r.amount)} · {dateRu(r.date)} · <b>{r.late > 0 ? `${r.late} kun kechikdi` : "bugun"}</b></span>
            </Link>
          </li>
        ))}
        {rows.length > limit && <li className="py-1.5 opacity-75">yana {rows.length - limit} ta…</li>}
      </ul>
    </div>
  );
}
