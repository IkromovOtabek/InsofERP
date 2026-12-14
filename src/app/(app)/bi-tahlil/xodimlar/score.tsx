import { Angry, Frown, Laugh, Meh, Smile } from "lucide-react";
import { cn } from "@/lib/utils";
import { scoreLabel, scoreRgb } from "@/lib/bi/staff";

/** Baho belgisi: rang 1 (qizil) → 10 (yashil) silliq o'tadi (RGB), yuz belgisi bahoga qarab */
export function ScoreIcon({ score, size = 18 }: { score: number; size?: number }) {
  const [r, g, b] = scoreRgb(score);
  const Icon = score >= 9 ? Laugh : score >= 7 ? Smile : score >= 5 ? Meh : score >= 3 ? Frown : Angry;
  return <Icon size={size} strokeWidth={2.2} style={{ color: `rgb(${r} ${g} ${b})` }} aria-hidden />;
}

export function ScorePill({ score, big = false, className }: { score: number; big?: boolean; className?: string }) {
  const [r, g, b] = scoreRgb(score);
  return (
    <span
      title={scoreLabel(score)}
      className={cn("inline-flex items-center gap-1.5 rounded-full font-semibold tabular", big ? "px-3.5 py-1.5 text-lg" : "px-2.5 py-0.5 text-sm", className)}
      style={{ backgroundColor: `rgb(${r} ${g} ${b} / 0.13)`, color: `rgb(${Math.round(r * 0.7)} ${Math.round(g * 0.7)} ${Math.round(b * 0.7)})`, boxShadow: `inset 0 0 0 1px rgb(${r} ${g} ${b} / 0.35)` }}
    >
      <ScoreIcon score={score} size={big ? 26 : 17} />
      {score}<span className="font-normal opacity-70">/10</span>
      {big && <span className="ml-1 text-sm font-medium">{scoreLabel(score)}</span>}
    </span>
  );
}

/** Xodim satri chap chetidagi rangli chiziq uchun */
export const scoreBorder = (score: number) => { const [r, g, b] = scoreRgb(score); return `rgb(${r} ${g} ${b})`; };
