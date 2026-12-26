"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { Check } from "lucide-react";
import { Button, Card, CardHeader, Checkbox, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import { permModules } from "@/lib/perm-modules";
import type { Role } from "@/generated/prisma";
import { PermsTree } from "../settings/perms-tree";
import { saveDepartment } from "./bolim-actions";
import type { RoleOpt } from "./position-forms";

/** Biriktirish ro'yxatidagi lavozim: hozir qaysi bo'limda va nechta login egasi bor. */
export type DeptPosition = { id: string; name: string; hint: string };
type Dept = { id: string; name: string; note: string | null; role: string; perms: Record<string, string | string[]>; positionIds: string[] };

/** Ruxsatli bo'lim formasi (faqat direktor): nom, tizim bo'limi asosi, ruxsatlar daraxti va lavozimlari. */
export function DepartmentForm({ dept, roles, positions, back }: { dept?: Dept; roles: RoleOpt[]; positions: DeptPosition[]; back?: string }) {
  const [state, action, pending] = useActionState(saveDepartment.bind(null, dept?.id ?? null), undefined);
  const [name, setName] = useState(dept?.name ?? "");
  const [note, setNote] = useState(dept?.note ?? "");
  const [role, setRole] = useState(dept?.role ?? "");
  const [fresh, setFresh] = useState("");
  const [picked, setPicked] = useState<string[]>(dept?.positionIds ?? []);
  const modules = useMemo(() => permModules((role || null) as Role | null), [role]);
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  // Saqlangach yangi ochilgan lavozimlar ham belgilangan holda ko'rinsin — aks holda keyingi saqlash ularni bo'limdan chiqarardi
  const saved = dept?.positionIds.join() ?? "";
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) { setSeen(saved); setPicked(dept?.positionIds ?? []); setFresh(""); }
  return (
    <form
      // onSubmit (form action emas): xatoda yozilgani va ruxsatlar tanlovi tozalanib ketmasin
      onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }}
      className="space-y-4"
    >
      {back && <input type="hidden" name="back" value={back} />}
      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Bo'lim nomi *"><Input name="name" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" placeholder="Masalan: Laboratoriya" /></Field>
          <Field label="Asosiy bo'lim *" hint="Login shu tizim bo'limi huquqi bilan ochiladi">
            <Select name="role" value={role} onChange={(e) => setRole(e.target.value)} required>
              <option value="" disabled>Tanlang…</option>
              {roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </Select>
          </Field>
          <Field label="Izoh"><Input name="note" value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" /></Field>
        </div>
      </Card>
      <Card>
        <CardHeader title="Lavozimlar" info={<>
          <p>Bo&apos;limdagi lavozimga ochilgan login shu bo&apos;lim ruxsatlari bilan kiradi.</p>
          <p>Mavjud lavozim belgilansa, uning avvalgi login shabloni o&apos;rniga bo&apos;lim ruxsatlari qo&apos;yiladi va hozirgi login egalariga ham qo&apos;llanadi; asosiy bo&apos;limi o&apos;zgarganlar tizimga qayta kiradi.</p>
          <p>Bo&apos;limdan chiqarilgan lavozim oxirgi ruxsatlarini saqlab qoladi.</p>
        </>} />
        <div className="space-y-3">
          <Field label="Yangi lavozimlar" hint="Bir nechta bo'lsa vergul bilan yozing">
            <Input name="newPositions" value={fresh} onChange={(e) => setFresh(e.target.value)} autoComplete="off" placeholder="Masalan: Laborant, Bosh laborant" />
          </Field>
          {positions.length > 0 && (
            <div className="grid max-h-72 grid-cols-1 gap-x-4 gap-y-1 overflow-auto rounded-lg border border-slate-200 p-3 sm:grid-cols-2 lg:grid-cols-3">
              {positions.map((p) => (
                <div key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <Checkbox name="positionId" value={p.id} checked={picked.includes(p.id)} onChange={() => toggle(p.id)} label={p.name} />
                  {p.hint && <span className="text-xs text-slate-500">{p.hint}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Ruxsatlar" info="Belgilanmagan bo'limlar asosiy bo'lim (rol) bo'yicha qoladi." />
        {role ? <PermsTree key={role} modules={modules} current={dept?.perms ?? {}} /> : <p className="text-sm text-slate-500">Avval asosiy bo&apos;limni tanlang.</p>}
      </Card>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
      <Button disabled={pending}><Check size={16} /> {pending ? "Saqlanmoqda…" : dept ? "Saqlash" : "Bo'limni yaratish"}</Button>
    </form>
  );
}
