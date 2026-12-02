import { User } from "lucide-react";
import { cn } from "@/lib/utils";

/** CRM'da mijoz qatori chapidagi doira (amoCRM kabi): standart — bir xil kulrang siluet; keyin rasm qo'shilsa shu joyga tushadi */
export function ClientAvatar({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-400 ring-1 ring-slate-200", className)}>
      <User size={18} strokeWidth={1.75} />
    </span>
  );
}
