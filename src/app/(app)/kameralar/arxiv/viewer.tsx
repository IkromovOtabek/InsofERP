"use client";

import { useSyncExternalStore } from "react";
import { ArchivePlayer } from "../archive";

const never = () => () => {};

/** Arxiv «hozir»ga nisbatan chiziladi — faqat brauzerda (serverdagi soat bilan farq hydration xatosi bermasin) */
export function ArchiveViewer(p: React.ComponentProps<typeof ArchivePlayer>) {
  const ready = useSyncExternalStore(never, () => true, () => false);
  return <div className="overflow-hidden rounded-(--radius-card) bg-neutral-950">{ready ? <ArchivePlayer {...p} /> : <div className="aspect-video max-h-[70vh] w-full" />}</div>;
}
