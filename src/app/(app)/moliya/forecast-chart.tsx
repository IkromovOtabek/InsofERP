import type { CalDay } from "@/lib/fin-report/calendar";
import { fmtNum, moneyShort } from "@/lib/format";

/**
 * 30 kunlik kassa prognozi grafigi — «qoldiq maydoni + xavf zonalari»: qoldiq chizig'i (maydon bilan), eng kam qoldiq
 * chegarasi (`minBalance`, 0 — yo'q) ostidagi zona sariq, noldan pasti qizil; chiziqning xavf zonasiga tushgan qismi qizil.
 * Pastda katta to'lovlar kuni (ta'minotchi + majburiy) ustunlari, eng past qoldiq nuqtasi. Server komponenti (SVG, JS'siz).
 */
export function ForecastChart({ days, minBalance = 0, height = 240 }: { days: CalDay[]; minBalance?: number; height?: number }) {
  const W = 640, H = 240, L = 56, R = 12, T = 14, B = 26;
  const vals = days.map((d) => d.balance);
  const pays = days.map((d) => d.outSupplier + d.outMandatory);
  const limit = minBalance > 0 ? minBalance : 0;
  const hi = Math.max(1, ...vals, ...pays, limit * 1.15), lo = Math.min(0, ...vals);
  const span = hi - lo || 1;
  const x = (i: number) => L + ((W - L - R) * i) / Math.max(1, days.length - 1);
  const y = (v: number) => T + ((H - T - B) * (hi - v)) / span;
  const ticks = [lo, lo + span / 2, hi].map((v) => Math.round(v));
  const minI = vals.indexOf(Math.min(...vals));
  const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const bw = Math.max(3, (W - L - R) / days.length - 6);
  const label = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
  // Xavf chegarasi: eng kam qoldiq bo'lsa — o'sha, bo'lmasa — nol
  const danger = y(limit);
  const minV = vals[minI]!;
  const minTone = minV < 0 ? "fill-red-700" : limit > 0 && minV < limit ? "fill-amber-700" : "fill-slate-700";
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={height} role="img" aria-label="30 kunlik kassa qoldig'i prognozi, xavf zonalari bilan" className="overflow-visible">
        <defs>
          <clipPath id="fc-danger"><rect x={0} y={danger} width={W} height={Math.max(0, H - danger)} /></clipPath>
        </defs>
        {/* Zonalar: chegara ↔ nol — sariq, noldan past — qizil */}
        {limit > 0 && <rect x={L} y={y(limit)} width={W - L - R} height={Math.max(0, y(Math.max(lo, 0)) - y(limit))} className="fill-amber-400/12" />}
        {lo < 0 && <rect x={L} y={y(0)} width={W - L - R} height={y(lo) - y(0)} className="fill-red-500/10" />}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="stroke-slate-200" strokeWidth={1} />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" className="fill-slate-400 text-[11px]">{moneyShort(t)}</text>
          </g>
        ))}
        {pays.map((p, i) => p > 0 && (
          <rect key={i} x={x(i) - bw / 2} y={y(lo + p)} width={bw} height={Math.max(1, y(lo) - y(lo + p))} rx={2} className="fill-red-500/25">
            <title>{`${label(days[i]!.date)}: to'lovlar ${fmtNum(p)} so'm`}</title>
          </rect>
        ))}
        <path d={`${line} L${x(vals.length - 1)},${y(lo)} L${x(0)},${y(lo)} Z`} className="fill-amber-400/15" />
        {limit > 0 && (
          <g>
            <line x1={L} x2={W - R} y1={y(limit)} y2={y(limit)} className="stroke-amber-500" strokeWidth={1.5} strokeDasharray="5 4" />
            <text x={W - R - 4} y={y(limit) - 5} textAnchor="end" className="fill-amber-700 text-[11px] font-medium">chegara {moneyShort(limit)}</text>
          </g>
        )}
        {(lo < 0 || limit > 0) && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="stroke-red-400" strokeWidth={1} strokeDasharray="3 3" />}
        <path d={line} fill="none" className="stroke-amber-500" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {/* Chiziqning xavf zonasiga tushgan qismi — qizil */}
        <path d={line} fill="none" clipPath="url(#fc-danger)" className="stroke-red-600" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {vals.map((v, i) => (
          <circle key={i} cx={x(i)} cy={y(v)} r={7} fill="transparent"><title>{`${label(days[i]!.date)}: qoldiq ${fmtNum(v)} so'm`}</title></circle>
        ))}
        <circle cx={x(minI)} cy={y(minV)} r={5} className="fill-red-600 stroke-white" strokeWidth={2} />
        <text x={Math.min(Math.max(x(minI), L + 60), W - R - 60)} y={y(minV) + (y(minV) > H - 50 ? -12 : 18)} textAnchor="middle" paintOrder="stroke" stroke="white" strokeWidth={3} strokeLinejoin="round" className={`${minTone} text-[11px] font-semibold`}>eng past: {moneyShort(minV)} · {label(days[minI]!.date)}</text>
        {[0, 7, 14, 21, days.length - 1].filter((i) => i < days.length).map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} className="fill-slate-400 text-[11px]">{label(days[i]!.date)}</text>
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-amber-500" />Kun oxiri qoldig&apos;i</span>
        {limit > 0 && <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-amber-400/40" />Chegara ostida</span>}
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-red-500/30" />Pul yetmaydi / katta to&apos;lovlar kuni</span>
        {limit <= 0 && <span>Eng kam qoldiq chegarasi — «To&apos;lov rejasi»da</span>}
      </div>
    </div>
  );
}
