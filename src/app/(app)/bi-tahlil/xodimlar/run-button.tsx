"use client";

import { useActionState } from "react";
import { Sparkles } from "lucide-react";
import { Button, FormError, FormSuccess } from "@/components/ui";
import { rateStaffNow } from "./actions";

export function RateButton() {
  const [state, action, pending] = useActionState(rateStaffNow, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <Button size="sm" disabled={pending}><Sparkles size={15} className={pending ? "animate-pulse" : undefined} /> {pending ? "Baholanmoqda…" : "Hozir baholash"}</Button>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </form>
  );
}
