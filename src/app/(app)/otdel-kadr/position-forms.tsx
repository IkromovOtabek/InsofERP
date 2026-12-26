"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, House, KeyRound, Plus, Wand2 } from "lucide-react";
import { deleteWorkPosition, savePositionHome, savePositionTemplate, saveWorkPosition, syncEmployeePositions, toggleWorkPosition } from "./actions";
import { PermsTree } from "../settings/perms-tree";
import { permModules } from "@/lib/perm-modules";
import { describeWriteScripts, EXPORT_PERM, SCRIPT_PERM } from "@/lib/permissions";
import type { Role } from "@/generated/prisma";
import { Button, Checkbox, Field, FormError, FormSuccess, InfoButton, Input, Select } from "@/components/ui";
import { DeleteButton } from "@/components/delete-button";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@/lib/action";
import { ASSIGNABLE_DEPTS, deptByRole, guessDepartment } from "@/lib/orgchart";

type Pos = {
  id: string; name: string; note: string | null; department: string | null; isDriver: boolean; sortOrder: number; isActive: boolean;
  /** Login shabloni: asosiy bo'lim (null — tizimga kirmaydi) va modul ruxsatlari. */
  loginRole: string | null; perms: Record<string, string | string[]>;
  /** Biriktirilgan ruxsatli bo'lim — bo'lsa rol va ruxsatlar shundan. */
  departmentId: string | null;
  /** Bosh sahifa bloklari (tartib bilan) */
  homeBlocks: string[];
};
/** Lavozimga ochiq blok (server ruxsat bo'yicha saralab beradi) */
export type BlockOpt = { key: string; label: string; group: string; hint: string };
export type RoleOpt = { value: string; label: string };
export type DeptOpt = { id: string; name: string; role: string };

/**
 * Bo'lim tanlovi — tuzilma diagrammasida lavozim shu bo'lim tagiga osiladi.
 * Tanlanmagan bo'lsa kod nomga qarab taxmin qiladi; taxmin nomi bo'sh tanlovda ko'rinadi.
 */
function DeptSelect({ value, posName, className }: { value?: string | null; posName?: string; className?: string }) {
  const guessed = posName ? guessDepartment(posName) : null;
  const guess = guessed ? deptByRole(guessed) : null;
  return (
    <Select name="department" aria-label="Bo'lim" defaultValue={value ?? ""} className={className}>
      <option value="">{guess ? `Avtomatik · ${guess.label}` : "Bo'lim tanlanmagan"}</option>
      {ASSIGNABLE_DEPTS.map((d) => <option key={d.role} value={d.role}>{d.label}</option>)}
    </Select>
  );
}


/**
 * «Lavozimlarni tartibga solish» — Excel importdan keyin xodimlarda qolgan yozuvlarni
 * ro'yxat bilan moslaydi: bir xil ishning turli yozilishi bitta nomga keltiriladi,
 * ro'yxatda yo'q lavozim ro'yxatga olinadi. Shundan keyin lavozim hamma joyda bir xil ko'rinadi.
 */
export function SyncPositionsButton({ strays }: { strays: string[] }) {
  const router = useRouter();
  const [state, setState] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  const run = () => start(async () => {
    const res = await syncEmployeePositions();
    setState(res);
    if (res?.ok) router.refresh();
  });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={run} disabled={pending}>
          <Wand2 size={15} /> {pending ? "Tartibga solinmoqda…" : "Lavozimlarni tartibga solish"}
        </Button>
        {strays.length > 0 && (
          <span className="text-xs text-amber-700">
            Ro&apos;yxatda yo&apos;q {strays.length} ta lavozim xodimlarda yozilgan: {strays.slice(0, 5).join(", ")}{strays.length > 5 ? "…" : ""}
          </span>
        )}
      </div>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </div>
  );
}

/** Yangi ishchi lavozim qo'shish. */
export function NewPositionForm({ nextOrder }: { nextOrder: number }) {
  const [state, action, pending] = useActionState(saveWorkPosition.bind(null, null), undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="space-y-3">
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1.2fr_170px_100px_150px_auto]">
        <Field label="Lavozim nomi *"><Input name="name" required autoComplete="off" placeholder="Masalan: Payvandchi" /></Field>
        <Field label="Izoh"><Input name="note" autoComplete="off" placeholder="Vazifasi yoki talab" /></Field>
        <Field label="Bo'lim" hint="Tuzilmadagi o'rni"><DeptSelect /></Field>
        <Field label="Tartib"><Input name="sortOrder" type="number" defaultValue={nextOrder} /></Field>
        <div className="pb-2"><Checkbox name="isDriver" label="Haydovchi ilovasiga chiqsin" /></div>
        <Button disabled={pending}><Plus size={16} /> Qo&apos;shish</Button>
      </div>
      <FormError error={state?.error} />
    </form>
  );
}

/** Mavjud lavozim qatori — joyida tahrirlanadi. Direktor ostida «Login shabloni» paneli ochiladi. */
export function PositionRow({ p, used, logins, roles, depts, canTemplate, blocks = [] }: { p: Pos; used: number; logins: number; roles: RoleOpt[]; depts: DeptOpt[]; canTemplate: boolean; blocks?: BlockOpt[] }) {
  const [state, action, pending] = useActionState(saveWorkPosition.bind(null, p.id), undefined);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(false);
  const [home, setHome] = useState(false);
  useEffect(() => { if (state?.ok) setDirty(false); }, [state]);
  const deptName = depts.find((d) => d.id === p.departmentId)?.name;
  const roleLabel = p.loginRole ? roles.find((r) => r.value === p.loginRole)?.label ?? p.loginRole : null;
  // «Yozish tili» (`perms.til`) bo'lim emas — sanalmaydi, alohida yoziladi
  const modCount = Object.keys(p.perms).filter((k) => k !== SCRIPT_PERM && k !== EXPORT_PERM).length;
  return (
    <div className="border-b border-slate-100 last:border-0">
      <form action={action} onChange={() => setDirty(true)} className="grid grid-cols-1 items-center gap-2 px-3 py-2 sm:grid-cols-2 xl:grid-cols-[1fr_1.1fr_160px_72px_150px_66px_auto]">
        <Input name="name" aria-label="Lavozim nomi" defaultValue={p.name} required className="py-2 text-sm" autoComplete="off" />
        <Input name="note" aria-label="Izoh" defaultValue={p.note ?? ""} className="py-2 text-sm" placeholder="izoh" autoComplete="off" />
        <DeptSelect value={p.department} posName={p.name} className="py-2 text-sm" />
        <Input name="sortOrder" aria-label="Tartib raqami" type="number" defaultValue={p.sortOrder} className="py-2 text-sm" />
        <Checkbox name="isDriver" defaultChecked={p.isDriver} label="Haydovchi ilovasi" />
        <span className="text-xs text-slate-500 tabular">{used} xodim</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {dirty && <Button size="sm" variant="secondary" disabled={pending}><Check size={14} /> Saqlash</Button>}
          {canTemplate && (
            <Button size="sm" variant={open ? "secondary" : "ghost"} type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} title="Login shabloni: asosiy bo'lim va ruxsatlar">
              <KeyRound size={14} /> Login shabloni
            </Button>
          )}
          {canTemplate && p.loginRole && (
            <Button size="sm" variant={home ? "secondary" : "ghost"} type="button" onClick={() => setHome((v) => !v)} aria-expanded={home} title="Bosh sahifa: qaysi bloklar chiqadi">
              <House size={14} /> Bosh sahifa{p.homeBlocks.length ? ` · ${p.homeBlocks.length}` : ""}
            </Button>
          )}
          <Button size="sm" variant="ghost" type="button" disabled={pending} onClick={() => toggleWorkPosition(p.id)}>{p.isActive ? "Yashirish" : "Qaytarish"}</Button>
          {/* Faqat hech kimga berilmagan lavozim o'chadi (server ham tekshiradi); bandi bor — «Yashirish» */}
          {used === 0 && <DeleteButton action={deleteWorkPosition} id={p.id} name={p.name} title="Lavozimni o'chirish" />}
        </div>
        {roleLabel && (
          <div className="text-xs text-sky-800 sm:col-span-full">
            <KeyRound size={12} className="mr-1 inline" />
            Tizimga kiradi (ERP va ECO): {deptName && <>«{deptName}» bo&apos;limi ruxsatlari bilan, </>}asosiy bo&apos;lim «{roleLabel}»{modCount ? `, ${modCount} ta bo'lim bo'yicha qo'shimcha ruxsat` : ", ruxsatlar rol bo'yicha"}{p.perms[SCRIPT_PERM] ? ` · yozish: ${describeWriteScripts(p.perms[SCRIPT_PERM])}` : ""} · {logins} ta login
          </div>
        )}
        {state?.error && <div className="sm:col-span-full"><FormError error={state.error} /></div>}
      </form>
      {canTemplate && open && <PositionTemplateForm p={p} roles={roles} depts={depts} logins={logins} />}
      {canTemplate && home && p.loginRole && <PositionHomeForm p={p} blocks={blocks} />}
    </div>
  );
}

/**
 * Lavozim login shabloni (faqat direktor): «Tizimga kiradi» + asosiy bo'lim + ruxsatlar matritsasi.
 * Saqlanganda shu lavozimdagi login egalariga qo'llanadi (server natijani aytadi).
 */
function PositionTemplateForm({ p, roles, depts, logins }: { p: Pos; roles: RoleOpt[]; depts: DeptOpt[]; logins: number }) {
  const [state, action, pending] = useActionState(savePositionTemplate.bind(null, p.id), undefined);
  const [enabled, setEnabled] = useState(!!p.loginRole);
  const [role, setRole] = useState(p.loginRole ?? "");
  const [deptId, setDeptId] = useState(p.departmentId ?? "");
  const modules = useMemo(() => permModules((role || null) as Role | null), [role]);
  return (
    <form action={action} className="space-y-3 border-t border-dashed border-slate-200 bg-slate-50/60 px-3 py-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1 pb-2">
          <Checkbox name="login" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} label="Tizimga kiradi (ERP va ECO login)" />
          <InfoButton title="Tizimga kiradi">Belgilanmasa — lavozim o&apos;zi tizimga kirmaydi (login kerak bo&apos;lsa kadr bo&apos;limni qo&apos;lda tanlaydi).</InfoButton>
        </div>
        {enabled && depts.length > 0 && (
          <Field label="Ruxsatlar qayerdan" hint={deptId ? "Bo'lim o'zgarsa, lavozim ham yangilanadi" : undefined}>
            <Select name="departmentId" value={deptId} onChange={(e) => setDeptId(e.target.value)} className="w-56">
              <option value="">Lavozimning o&apos;zida</option>
              {depts.map((d) => <option key={d.id} value={d.id}>Bo&apos;lim: {d.name}</option>)}
            </Select>
          </Field>
        )}
        {enabled && !deptId && (
          <Field label="Asosiy bo'lim" hint="Login shu bo'lim huquqi bilan ochiladi">
            <Select name="loginRole" value={role} onChange={(e) => setRole(e.target.value)} required className="w-56">
              <option value="" disabled>Tanlang…</option>
              {roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </Select>
          </Field>
        )}
      </div>
      {enabled && !deptId && <PermsTree modules={modules} current={p.perms} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={pending}><Check size={14} /> {pending ? "Saqlanmoqda…" : "Shablonni saqlash"}</Button>
        <InfoButton title="Shablonni saqlash">
          Saqlanganda shu lavozimdagi {logins} ta login egasiga qo&apos;llanadi; asosiy bo&apos;limi o&apos;zgarganlar tizimga qayta kiradi. Direktor hisobi o&apos;zgarmaydi.
        </InfoButton>
      </div>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </form>
  );
}

/**
 * Lavozim bosh sahifasi (faqat direktor): blokni belgilash va tartibini o'zgartirish. Ro'yxatda faqat shu lavozim
 * ruxsatlari ochiq bo'limlarning bloklari; hech narsa belgilanmasa — bosh sahifa rol bo'yicha.
 */
function PositionHomeForm({ p, blocks }: { p: Pos; blocks: BlockOpt[] }) {
  const router = useRouter();
  const known = new Set(blocks.map((b) => b.key));
  const [order, setOrder] = useState<string[]>(() => p.homeBlocks.filter((k) => known.has(k)));
  const [state, setState] = useState<ActionState>(undefined);
  const [pending, start] = useTransition();
  const byKey = new Map(blocks.map((b) => [b.key, b]));
  const toggle = (k: string) => setOrder((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]));
  const move = (i: number, d: -1 | 1) => setOrder((o) => { const n = [...o]; const j = i + d; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j]!, n[i]!]; return n; });
  const save = () => start(async () => { const r = await savePositionHome(p.id, order); setState(r); if (r?.ok) router.refresh(); });
  const groups = [...new Set(blocks.map((b) => b.group))];
  return (
    <div className="space-y-3 border-t border-dashed border-slate-200 bg-slate-50/60 px-3 py-3">
      {blocks.length === 0 ? <p className="text-sm text-slate-500">Bu lavozim ruxsatlarida bosh sahifa bloki bor bo&apos;lim yo&apos;q.</p> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bloklar (ruxsat berilgan bo&apos;limlar)</div>
            {groups.map((g) => (
              <div key={g}>
                <div className="mb-1 text-[12px] font-medium text-slate-500">{g}</div>
                <div className="grid gap-1">
                  {blocks.filter((b) => b.group === g).map((b) => (
                    <label key={b.key} className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-white">
                      <input type="checkbox" checked={order.includes(b.key)} onChange={() => toggle(b.key)} className="mt-0.5 h-4 w-4 accent-slate-900" />
                      <span className="min-w-0"><span className="block text-sm font-medium text-slate-800">{b.label}</span><span className="block text-xs text-slate-500">{b.hint}</span></span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Bosh sahifadagi tartib</div>
            {order.length === 0 ? <p className="rounded-lg border border-dashed border-slate-200 bg-white p-3 text-sm text-slate-500">Blok tanlanmagan — bosh sahifa rol bo&apos;yicha ko&apos;rsatiladi.</p> : (
              <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                {order.map((k, i) => (
                  <li key={k} className="flex items-center gap-2 px-2.5 py-1.5 text-sm">
                    <span className="w-5 text-right text-xs tabular text-slate-400">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{byKey.get(k)?.label ?? k}</span>
                    <button type="button" aria-label="Yuqoriga" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp size={14} /></button>
                    <button type="button" aria-label="Pastga" disabled={i === order.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown size={14} /></button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="button" onClick={save} disabled={pending}><Check size={14} /> {pending ? "Saqlanmoqda…" : "Bosh sahifani saqlash"}</Button>
        <InfoButton title="Lavozim bosh sahifasi">
          Shu lavozimdagi xodimlar tizimga kirganda bosh sahifada belgilangan bloklar shu tartibda chiqadi. Keyin ruxsat olib tashlansa, o&apos;sha bo&apos;lim bloki o&apos;zi yashirinadi.
        </InfoButton>
      </div>
      <FormError error={state?.error} />
      <FormSuccess text={state?.ok ? state.note : undefined} />
    </div>
  );
}
