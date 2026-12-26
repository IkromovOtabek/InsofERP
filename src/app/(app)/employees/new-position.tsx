"use client";

import { startTransition, useActionState, useEffect, useMemo, useState } from "react";
import { Building2, Check, Plus, X } from "lucide-react";
import { Button, Field, FormError, FormSuccess, InfoButton, Input, LinkButton, Select } from "@/components/ui";
import { permModules } from "@/lib/perm-modules";
import type { Role } from "@/generated/prisma";
import { createPositionWithAccess } from "../otdel-kadr/bolim-actions";
import { PermsTree } from "../settings/perms-tree";

export type AccessOpts = { depts: { id: string; name: string }[]; roles: { value: string; label: string }[] };

/**
 * Login beriladigan joyda yangi lavozim (va direktorga — bo'lim) ochish. Xodim formasidan tashqarida turadi: o'zi alohida
 * forma. `access` faqat direktorga beriladi — u bo'lmasa oddiy ishchi lavozim ochiladi (server ham shuni tekshiradi).
 */
export function NewPositionPanel({ access, onCreated }: { access: AccessOpts | null; onCreated: (name: string, role: string) => void }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(createPositionWithAccess, undefined);
  const [src, setSrc] = useState("");
  const role = src.startsWith("role:") ? (src.slice(5) as Role) : null;
  const modules = useMemo(() => permModules(role), [role]);
  useEffect(() => {
    if (state?.ok && state.name) { onCreated(state.name, state.loginRole ?? ""); setOpen(false); setSrc(""); }
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen((v) => !v)} aria-expanded={open}><Plus size={14} /> Yangi lavozim</Button>
        {access && <LinkButton href="/otdel-kadr/bolim/new?back=employees" size="sm" variant="secondary"><Building2 size={14} /> Yangi bo&apos;lim</LinkButton>}
      </div>
      {open && (
        <form
          // onSubmit (form action emas): xatoda yozilgani va ruxsatlar tanlovi tozalanib ketmasin
          onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }}
          className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Lavozim nomi *"><Input name="name" required autoFocus autoComplete="off" placeholder="Masalan: Laborant" /></Field>
            {access && (
              <Field label="Bo'lim (tizimga kirishi)">
                <Select name="access" value={src} onChange={(e) => setSrc(e.target.value)}>
                  <option value="">Tizimga kirmaydi</option>
                  {access.depts.length > 0 && <optgroup label="Siz yaratgan bo'limlar">{access.depts.map((d) => <option key={d.id} value={`dept:${d.id}`}>{d.name}</option>)}</optgroup>}
                  <optgroup label="Tizim bo'limlari">{access.roles.map((r) => <option key={r.value} value={`role:${r.value}`}>{r.label}</option>)}</optgroup>
                </Select>
              </Field>
            )}
            <Field label="Izoh"><Input name="note" autoComplete="off" /></Field>
          </div>
          {role && <PermsTree key={role} modules={modules} current={{}} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={pending}><Check size={14} /> {pending ? "Saqlanmoqda…" : "Lavozimni ochish"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}><X size={14} /> Bekor</Button>
            <InfoButton title="Yangi lavozim">
              {access
                ? <><p>Siz yaratgan bo&apos;lim tanlansa, ruxsatlar o&apos;sha bo&apos;limdan olinadi.</p><p>Tizim bo&apos;limi tanlansa, shu lavozimning o&apos;z ruxsatlarini pastda belgilaysiz.</p></>
                : <p>Ishchi lavozim ochiladi. Uni tizimga kiradigan qilishni direktor belgilaydi.</p>}
            </InfoButton>
          </div>
          <FormError error={state?.error} />
        </form>
      )}
      {!open && <FormSuccess text={state?.ok ? state.note : undefined} />}
    </div>
  );
}
