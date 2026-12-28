import { cn } from "@/lib/utils";

/** `wait` — birinchi kadr kutilmoqda, `retry` — kadr kelmay qoldi yoki qayta ulanmoqda, `off` — kamera aloqada emas */
export type LiveState = "wait" | "live" | "retry" | "off" | "error";
/** Shuncha vaqt yangi bo'lak kelmasa tasvir «Jonli» deb ko'rsatilmaydi */
export const FRESH_MS = 10_000;

const LOOK: Record<LiveState, { label: string; dot: string }> = {
  wait: { label: "Ulanmoqda", dot: "bg-neutral-400" },
  live: { label: "Jonli", dot: "bg-emerald-400" },
  retry: { label: "Qayta ulanmoqda", dot: "bg-amber-400" },
  off: { label: "Aloqa yo'q", dot: "bg-red-400" },
  error: { label: "Ochilmadi", dot: "bg-red-400" },
};

export function LiveBadge({ state, className }: { state: LiveState; className?: string }) {
  const l = LOOK[state];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-black/70 px-2 py-1 text-xs font-medium text-white", className)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", l.dot)} />{l.label}
    </span>
  );
}

/** Qora sahna ustidagi tugma (video paneli) */
export const darkBtn = "inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-sm font-medium text-neutral-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:bg-white/15 aria-pressed:text-white pointer-coarse:h-11 pointer-coarse:min-w-11";
