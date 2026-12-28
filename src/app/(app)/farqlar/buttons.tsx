"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { Button, FormError, FormSuccess } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import type { IssueAnswer } from "@/lib/data-issues/kinds";
import { answerAction, checkNowAction, undoAction } from "./actions";

function useRun() {
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const run = (fn: () => Promise<ActionState>) => start(async () => { setState(await fn()); });
  return { pending, state, run };
}

/** Savolga javob — bir bosish, forma va izohsiz. */
export function AnswerButtons({ id, hash, answers, question }: { id: string; hash: string; answers: IssueAnswer[]; question: string }) {
  const { pending, state, run } = useRun();
  return (
    <div>
      <div role="group" aria-label={question} className="flex flex-wrap gap-2">
        {answers.map((a) => (
          <Button key={a.key} size="sm" variant="secondary" className="border border-slate-300 pointer-coarse:h-11" disabled={pending} onClick={() => run(() => answerAction(id, hash, a.key))}>{a.label}</Button>
        ))}
      </div>
      <FormError error={state?.error} />
    </div>
  );
}

export function UndoButton({ id }: { id: string }) {
  const { pending, state, run } = useRun();
  return <><Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => undoAction(id))}>Qaytarish</Button><FormError error={state?.error} /></>;
}

export function CheckButton() {
  const { pending, state, run } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(checkNowAction)}><RefreshCw size={15} className={pending ? "animate-spin" : undefined} /> Tekshirish</Button>
    </div>
  );
}
