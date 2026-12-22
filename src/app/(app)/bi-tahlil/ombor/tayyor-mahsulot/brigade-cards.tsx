import { Boxes } from "lucide-react";
import { StatCard } from "@/components/ui";
import { fmtNum } from "@/lib/format";
import type { YardMonthBlock } from "@/lib/yard-month";

/** «Izdelyalar» tepasidagi kartalar: jami va har brigada — oyda ishlab chiqarilgan (dona), chiqim va oy oxiri qoldig'i. */
export function BrigadeCards({ blocks, monthLabel }: { blocks: YardMonthBlock[]; monthLabel: string }) {
  const sum = (b: YardMonthBlock) => b.rows.reduce((a, r) => ({ in: a.in + r.month.in, out: a.out + r.month.out, close: a.close + r.month.close }), { in: 0, out: 0, close: 0 });
  const list = blocks.map((b) => ({ b, t: sum(b) })).filter(({ t }) => t.in || t.out || t.close);
  const all = list.reduce((a, { t }) => ({ in: a.in + t.in, out: a.out + t.out, close: a.close + t.close }), { in: 0, out: 0, close: 0 });
  const n = (v: number) => fmtNum(v, 3);
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard small label="Jami ishlab ch." value={`${n(all.in)} dona`} hint={`${monthLabel} · Chiqim ${n(all.out)} · Qoldiq ${n(all.close)}`} icon={Boxes} tone="brand" />
      {list.map(({ b, t }) => (
        <StatCard key={b.brigadeId ?? "umumiy"} small label={b.name} value={`${n(t.in)} dona`}
          tag={all.in > 0 && t.in > 0 ? `${Math.round((t.in / all.in) * 100)}%` : undefined}
          hint={`Chiqim ${n(t.out)} · Qoldiq ${n(t.close)}`} />
      ))}
    </div>
  );
}
