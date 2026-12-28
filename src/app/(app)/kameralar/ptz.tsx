"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ZoomIn, ZoomOut } from "lucide-react";
import { darkBtn } from "./badge";

type Move = { pan: number; tilt: number; zoom: number };
const STOP: Move = { pan: 0, tilt: 0, zoom: 0 };
const SPEED = 50;
/** Zavod dasturi oxirgi buyruqdan 1,5 s keyin o'zi to'xtatadi — bosib turilganda shuncha oraliqda takrorlanadi */
const REPEAT_MS = 700;

const BUTTONS = [
  { label: "Chapga burish", icon: ChevronLeft, move: { ...STOP, pan: -SPEED } },
  { label: "Yuqoriga burish", icon: ChevronUp, move: { ...STOP, tilt: SPEED } },
  { label: "Pastga burish", icon: ChevronDown, move: { ...STOP, tilt: -SPEED } },
  { label: "O'ngga burish", icon: ChevronRight, move: { ...STOP, pan: SPEED } },
  { label: "Yaqinlashtirish", icon: ZoomIn, move: { ...STOP, zoom: SPEED } },
  { label: "Uzoqlashtirish", icon: ZoomOut, move: { ...STOP, zoom: -SPEED } },
];

/** Kamerani burish: tugma bosib turilganda harakat, qo'yib yuborilganda (yoki oyna fokusni yo'qotganda) to'xtash. */
export function PtzPad({ id }: { id: string }) {
  const [error, setError] = useState("");
  /** Hozir bosilgan yo'nalish; null — to'xtash */
  const held = useRef<Move | null>(null);
  const wake = useRef<() => void>(() => {});
  const busy = useRef(false);

  const send = async (m: Move) => {
    try {
      const r = await fetch(`/api/kamera/${id}/ptz`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(m), keepalive: true });
      if (r.ok) return true;
      const d = await r.json().catch(() => null) as { error?: string } | null;
      setError(d?.error ?? "Kamera burilmadi");
    } catch { setError("Server bilan aloqa yo'q"); }
    return false;
  };
  // Buyruqlar bitta navbatda: «to'xta» hech qachon oldingi «bur» dan oldin yetib bormaydi
  const press = async (m: Move) => {
    held.current = m; setError("");
    wake.current();
    if (busy.current) return;
    busy.current = true;
    do {
      while (held.current) {
        if (!(await send(held.current))) held.current = null;
        else if (held.current) await new Promise<void>((ok) => { const t = setTimeout(ok, REPEAT_MS); wake.current = () => { clearTimeout(t); ok(); }; });
      }
      await send(STOP);
    } while (held.current);
    busy.current = false;
  };
  const release = () => { if (held.current) { held.current = null; wake.current(); } };

  useEffect(() => {
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => { release(); window.removeEventListener("blur", release); document.removeEventListener("visibilitychange", release); };
  }, []);

  return (
    <div role="group" aria-label="Kamerani burish" className="flex flex-wrap items-center gap-1" data-nav="off">
      {BUTTONS.map((b) => (
        <button key={b.label} type="button" aria-label={b.label} title={`${b.label} — bosib turing`} className={`${darkBtn} touch-none select-none`}
          onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); void press(b.move); }}
          onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release} onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => { if (e.key !== " " && e.key !== "Enter") return; e.preventDefault(); if (!e.repeat) void press(b.move); }}
          onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); release(); } }}>
          <b.icon className="size-5" />
        </button>
      ))}
      {error && <span role="alert" className="px-2 text-xs text-red-300">{error}</span>}
    </div>
  );
}
