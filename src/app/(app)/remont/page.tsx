import Link from "next/link";
import { CalendarCheck, CheckCircle2, CircleX, Clock, FileSpreadsheet, Hourglass, ListChecks, Plus, Settings2, TriangleAlert, Wrench } from "lucide-react";
import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { canImportExcel } from "@/lib/perm-buttons";
import { dateRu, pct } from "@/lib/format";
import { isOverdue, isoToDate, monthRange, OPEN, repairStats, tashkentIso, type Stat } from "@/lib/remont/core";
import { REPAIR_STATUS } from "@/lib/remont/labels";
import { Badge, Button, Callout, Card, CardHeader, Empty, Input, LinkButton, PageHeader, Progress, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { Pager, pageOf, PAGE_SIZE } from "@/components/pager";

export const dynamic = "force-dynamic";
export const metadata = { title: "Remont nazorati" };

const FILTERS = [
  { key: "", label: "Hammasi" }, { key: "bugun", label: "Bugun" }, { key: "tasdiq", label: "Tasdiq kutilmoqda" }, { key: "otgan", label: "Muddati o'tgan" },
  { key: "jarayonda", label: "Jarayonda" }, { key: "bajarildi", label: "Bajarildi" }, { key: "bajarilmadi", label: "Bajarilmadi" }, { key: "qoshimcha", label: "Qo'shimcha ishlar" },
] as const;

export default async function RepairPage({ searchParams }: { searchParams: Promise<{ oy?: string; holat?: string; sahifa?: string }> }) {
  const s = await requirePage("/remont");
  const sp = await searchParams;
  const now = new Date(), today = tashkentIso(now), day = isoToDate(today);
  const ym = /^20\d\d-(0[1-9]|1[0-2])$/.test(sp.oy ?? "") ? sp.oy! : today.slice(0, 7);
  const holat = FILTERS.some((f) => f.key === sp.holat) ? sp.holat! : "";
  const { from, to } = monthRange(ym);
  const month = { gte: from, lte: to };
  const where: Prisma.RepairTaskWhereInput = {
    "": { date: month }, bugun: { date: day }, tasdiq: { date: month, status: "REVIEW" as const }, otgan: { date: { ...month, lt: day }, status: { in: OPEN } },
    jarayonda: { date: month, status: "IN_PROGRESS" as const }, bajarildi: { date: month, status: "DONE" as const }, bajarilmadi: { date: month, status: "FAILED" as const }, qoshimcha: { date: month, extra: true },
  }[holat] as Prisma.RepairTaskWhereInput;
  const total = await db.repairTask.count({ where });
  const pg = pageOf(sp.sahifa, total);
  const [m, d, tasks, st] = await Promise.all([
    repairStats(from, to, now), repairStats(day, day, now),
    db.repairTask.findMany({ where, orderBy: [{ date: "asc" }, { no: "asc" }], skip: pg.from, take: PAGE_SIZE, include: { assignee: { select: { fullName: true } } } }),
    db.repairSettings.findUnique({ where: { id: "main" }, select: { groupChatId: true } }),
  ]);
  const manage = canDo(s, "remont", "manage");
  const href = (h: string, page?: number) => `/remont?oy=${ym}${h ? `&holat=${h}` : ""}${page && page > 1 ? `&sahifa=${page}` : ""}`;
  return (
    <div>
      <PageHeader title="Remont nazorati" info="Vazifalar har kuni 08:00 da «Kunlik remont» Telegram guruhiga chiqadi. Xodim hisobotni botda yuboradi, bosh mexanik tasdiqlagach vazifa bajarilgan hisoblanadi. 16:00 da eslatma, 18:00 da kunlik hisobot, oyning 1-sanasida o'tgan oy statistikasi boradi. Bajarilish foizi: tasdiqlangan vazifalar kuni kelgan vazifalarga nisbatan. Rejada yo'q ishni xodim guruhda «Qo'shimcha ish» tugmasi yoki /qoshimcha orqali yuboradi, u foizga kirmaydi."
        action={manage && <>
          <LinkButton href="/remont/sozlama" variant="secondary"><Settings2 className="size-4" />Sozlama</LinkButton>
          {canImportExcel(s, "remont", "remont") && <LinkButton href="/remont/import" variant="secondary"><FileSpreadsheet className="size-4" />Excel orqali qo&apos;shish</LinkButton>}
          <LinkButton href="/remont/new"><Plus className="size-4" />Yangi vazifa</LinkButton>
        </>} />
      {manage && !st?.groupChatId && <Callout tone="warning">Telegram guruh hali ulanmagan, vazifalar yuborilmaydi. <Link href="/remont/sozlama" className="font-semibold underline">Sozlamani ochish</Link></Callout>}

      <form className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="month" name="oy" aria-label="Oy" defaultValue={ym} className="w-44" />
        <Button variant="secondary">Ko&apos;rsatish</Button>
      </form>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard small label="Bugungi vazifalar" value={d.all.total} hint={`bajarildi ${d.all.done}`} icon={CalendarCheck} href={href("bugun")} />
        <StatCard small label="Oydagi vazifalar" value={m.all.total} hint={m.all.pct === null ? "hali kuni kelmagan" : `bajarilish ${pct(m.all.pct, 0)}${m.all.extra ? `, qo'shimcha ${m.all.extra}` : ""}`} icon={ListChecks} href={href("")} />
        <StatCard small label="Bajarildi" value={m.all.done} icon={CheckCircle2} tone="success" href={href("bajarildi")} />
        <StatCard small label="Tasdiq kutilmoqda" value={m.all.review} icon={Hourglass} tone={m.all.review ? "warning" : "default"} href={href("tasdiq")} />
        <StatCard small label="Jarayonda" value={m.all.progress} icon={Clock} href={href("jarayonda")} />
        <StatCard small label="Bajarilmadi" value={m.all.failed} icon={CircleX} tone={m.all.failed ? "danger" : "default"} href={href("bajarilmadi")} />
        <StatCard small label="Muddati o'tgan" value={m.all.overdue} icon={TriangleAlert} tone={m.all.overdue ? "danger" : "default"} href={href("otgan")} />
        <StatCard small label="Hisobot yo'q" value={m.all.planned} icon={Wrench} />
      </div>

      <Tabs current={holat} items={FILTERS.map((f) => ({ key: f.key, label: f.label, href: href(f.key) }))} scroll={false} />
      <Table>
        <thead><tr><Th right>№</Th><Th>Sana</Th><Th>Uskuna</Th><Th>Ish</Th><Th>Mas&apos;ul</Th><Th>Holat</Th></tr></thead>
        <tbody>
          {tasks.length === 0 && <Empty text="Vazifa yo'q" icon={Wrench} />}
          {tasks.map((t) => (
            <Tr key={t.id}>
              <Td right><Link href={`/remont/${t.id}`} className="font-medium underline-offset-2 hover:underline">{t.no}</Link></Td>
              <Td className="whitespace-nowrap">{dateRu(t.date)}</Td>
              <Td><Link href={`/remont/${t.id}`} className="font-medium text-slate-900 hover:underline">{t.equipment}</Link>{t.line && <div className="text-xs text-slate-500">{t.line}</div>}</Td>
              <Td className="min-w-56">{t.title}</Td>
              <Td>{t.assignee.fullName}</Td>
              <Td><Badge color={REPAIR_STATUS[t.status].color}>{REPAIR_STATUS[t.status].label}</Badge>{isOverdue(t, today) && <div className="mt-0.5 text-xs font-medium text-red-600">muddati o&apos;tgan</div>}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <Pager p={pg} total={total} href={(n) => href(holat, n)} />

      <div className="mt-6 grid gap-5 xl:grid-cols-2">
        <StatTable title="Xodimlar bo'yicha" first="Xodim" rows={m.byEmployee} />
        <StatTable title="Ishlab chiqarish yo'nalishlari bo'yicha" first="Yo'nalish" rows={m.byLine} />
      </div>
    </div>
  );
}

function StatTable({ title, first, rows }: { title: string; first: string; rows: (Stat & { name: string })[] }) {
  return (
    <Card padded={false}>
      <div className="px-5 pt-5"><CardHeader title={title} description="Tanlangan oy" /></div>
      <Table>
        <thead><tr><Th>{first}</Th><Th right>Jami</Th><Th right>Bajarildi</Th><Th right>Tasdiqda</Th><Th right>Bajarilmadi</Th><Th right>O&apos;tgan</Th><Th right>Qo&apos;shimcha</Th><Th right>Foiz</Th></tr></thead>
        <tbody>
          {rows.length === 0 && <Empty text="Bu oyda vazifa yo'q" />}
          {rows.map((r, i) => (
            <Tr key={i}>
              <Td className="font-medium">{r.name}</Td><Td right>{r.total}</Td><Td right>{r.done}</Td><Td right>{r.review}</Td><Td right>{r.failed}</Td>
              <Td right className={r.overdue ? "font-medium text-red-600" : undefined}>{r.overdue}</Td>
              <Td right>{r.extra}</Td>
              <Td right><div className="ml-auto w-20">{r.pct === null ? "—" : pct(r.pct, 0)}{r.pct !== null && <Progress value={r.pct} max={100} tone={r.pct >= 80 ? "success" : r.pct >= 50 ? "warning" : "danger"} />}</div></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
