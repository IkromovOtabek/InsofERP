import Link from "next/link";
import { notFound } from "next/navigation";
import { LogIn, CalendarCheck, MousePointerClick, ListChecks, PhoneCall, Truck, Clock } from "lucide-react";
import { biContext, BiPage } from "../../shell";
import { Kpi, Panel, Insight, Note } from "../../ui";
import { requirePage } from "@/lib/page-guard";
import { db } from "@/lib/db";
import { dateTime, dateRu, fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Table, Th, Td, Tr, Empty } from "@/components/ui";
import type { StaffFacts } from "@/lib/bi/staff";
import { ScorePill, ScoreIcon, scoreBorder } from "../score";

export const dynamic = "force-dynamic";

const WEEKDAY = ["Yak", "Du", "Se", "Chor", "Pay", "Ju", "Shan"];

/** Xodim bahosining faktlari: nima qilgani uchun shunday baho qo'yildi + baho tarixi */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePage("/bi-tahlil/xodimlar");
  const { s, range, sp } = await biContext(searchParams, "/bi-tahlil/xodimlar");
  const { id } = await params;
  const user = await db.user.findUnique({ where: { id }, select: { id: true, fullName: true, login: true } });
  if (!user) notFound();
  const history = await db.staffRating.findMany({ where: { userId: id }, orderBy: { day: "desc" }, take: 30 });
  const cur = history.find((h) => h.day.toISOString().slice(0, 10) === sp.kun) ?? history[0];
  if (!cur) {
    return <BiPage title={user.fullName} tab="staff" range={range} period={false}><Note>Bu xodim hali baholanmagan.</Note></BiPage>;
  }
  const f = cur.facts as unknown as StaffFacts;
  const logins = f.logins.web + f.logins.eco + f.logins.mobile;
  const daySet = new Set(f.days);
  const week: { iso: string; on: boolean; sunday: boolean }[] = [];
  for (let t = new Date(`${f.from}T00:00:00Z`).getTime(); t <= new Date(`${f.to}T00:00:00Z`).getTime(); t += 86_400_000) {
    const d = new Date(t);
    week.push({ iso: d.toISOString().slice(0, 10), on: daySet.has(d.toISOString().slice(0, 10)), sunday: d.getUTCDay() === 0 });
  }
  const parts: { label: string; v: number | null; w: string }[] = [
    { label: "Faol kunlar", v: f.parts.presence, w: "40%" },
    { label: "Ish hajmi (rolga nisbatan)", v: f.parts.volume, w: f.parts.operator == null ? "45%" : "35%" },
    { label: "Vazifa intizomi", v: f.parts.discipline, w: "15%" },
    { label: "Operator muomalasi", v: f.parts.operator, w: "10%" },
  ];

  return (
    <BiPage title={user.fullName} subtitle={`${f.roleLabel} · ${dateRu(new Date(f.from))} — ${dateRu(new Date(f.to))}`} tab="staff" range={range} period={false}
      info="Baho oxirgi 7 kun faktlariga qarab qo'yiladi. Quyida — har bir fakt: qachon kirgan, nima qilgan, CRM vazifalari, qo'ng'iroqlardagi muomala.">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/bi-tahlil/xodimlar" className="text-sm text-blue-600 hover:underline">← Barcha xodimlar</Link>
          {s.role === "DIRECTOR" && <Link href={`/bi-tahlil/xodimlar/ishlar?xodim=${id}&from=${f.from}&to=${f.to}`} prefetch={false} className="text-sm text-blue-600 hover:underline">Qilgan ishlari →</Link>}
        </div>

        <section className="rounded-(--radius-card) border border-slate-200/80 bg-white p-4 shadow-(--shadow-card) sm:p-5" style={{ boxShadow: `inset 5px 0 0 ${scoreBorder(cur.score)}` }}>
          <div className="flex flex-wrap items-center gap-4">
            <ScorePill score={cur.score} big />
            <div className="text-xs text-slate-500">{cur.byAi ? "AI agent bahosi" : "Formula bahosi (AI ulanmagan)"} · formula {cur.formula}/100 · {dateTime(cur.createdAt)}</div>
          </div>
          <div className="mt-3"><Insight title="NIMA UCHUN">{cur.note}</Insight></div>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {parts.map((p) => (
              <div key={p.label} className="rounded-lg bg-slate-50 p-2.5">
                <div className="flex justify-between text-[11px] text-slate-500"><span>{p.label}</span><span>{p.w}</span></div>
                <div className="mt-1 text-base font-semibold tabular">{p.v == null ? <span className="text-slate-400">qo&apos;ng&apos;iroq yo&apos;q</span> : `${Math.round(p.v * 100)}%`}</div>
                {p.v != null && <div className="mt-1 h-1.5 rounded-full bg-slate-200"><div className="h-1.5 rounded-full" style={{ width: `${Math.round(p.v * 100)}%`, backgroundColor: scoreBorder(Math.max(1, Math.round(p.v * 10))) }} /></div>}
              </div>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Faol kunlar" value={`${f.days.length} / ${f.workDays}`} icon={CalendarCheck} tone={f.days.length >= f.workDays - 1 ? "success" : f.days.length <= 1 ? "danger" : "warning"} hint="ish kunlari (yakshanbasiz)" />
          <Kpi label="Kirishlar" value={String(logins)} icon={LogIn} hint={`Veb ${f.logins.web} · ECO ${f.logins.eco} · mobil ${f.logins.mobile}`} />
          <Kpi label="Ochilgan sahifalar" value={String(f.pages)} icon={MousePointerClick} hint="ERP veb" />
          <Kpi label="Amallar" value={String(f.actions)} icon={ListChecks} tone="brand" hint={`rol medianasi ${fmtNum(f.roleMedian, 0)} birlik, o'zi ${f.units}`} />
          {f.trips != null && <Kpi label="Yetkazilgan reys" value={String(f.trips)} icon={Truck} tone="info" />}
          <Kpi label="Oxirgi faollik" value={f.lastSeen ? dateTime(new Date(f.lastSeen)).slice(0, 10) : "—"} icon={Clock} hint={f.lastSeen ? dateTime(new Date(f.lastSeen)).slice(11) : "hech qachon"} />
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Panel title="Qaysi kunlari ishladi" info="Kun faol — shu kuni ERP/ECO ga kirgan, sahifa ochgan yoki biror amal qilgan.">
            <div className="flex flex-wrap gap-2">
              {week.map((d) => (
                <div key={d.iso} className={cn("w-16 rounded-lg border p-2 text-center text-xs", d.on ? "border-emerald-200 bg-emerald-50 text-emerald-800" : d.sunday ? "border-slate-100 bg-slate-50 text-slate-400" : "border-red-200 bg-red-50 text-red-700")}>
                  <div className="font-semibold">{WEEKDAY[new Date(`${d.iso}T00:00:00Z`).getUTCDay()]}</div>
                  <div>{d.iso.slice(8)}.{d.iso.slice(5, 7)}</div>
                  <div className="mt-0.5 text-[10px]">{d.on ? "ishladi" : d.sunday ? "dam" : "kirmadi"}</div>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Nima qildi" eyebrow={`${f.actions} amal`} info="Tizimda yaratgan, o'zgartirgan yoki holatini o'zgartirgan yozuvlari (Amallar tarixi) — bo'lim bo'yicha." padded={false}>
            <Table className="rounded-none border-0 shadow-none">
              <thead><tr><Th>Bo&apos;lim</Th><Th right>Amal</Th></tr></thead>
              <tbody>
                {f.actionsBy.length === 0 && <Empty text="7 kunda birorta amal yo'q" />}
                {f.actionsBy.map((a) => <Tr key={a.label}><Td>{a.label}</Td><Td right className="font-medium">{a.n}</Td></Tr>)}
              </tbody>
            </Table>
          </Panel>
        </div>

        {f.crm && (
          <Panel title="Sotuv CRM" info="Aloqalar — kiritilgan aloqa natijalari; bajarilgan vazifalar — 7 kunda yopgani; muddati o'tgan — hozir ochiq va muddati o'tgan vazifalari.">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Kpi label="Aloqalar" value={String(f.crm.contacts)} />
              <Kpi label="Vazifa bajarildi" value={String(f.crm.tasksDone)} tone="success" />
              <Kpi label="Muddati o'tgan" value={String(f.crm.tasksOverdue)} tone={f.crm.tasksOverdue ? "danger" : "default"} />
              <Kpi label="Qo'ng'iroqlar" value={String(f.crm.calls)} icon={PhoneCall} />
              <Kpi label="Gaplashuv" value={`${f.crm.talkMin} daq`} />
            </div>
          </Panel>
        )}

        {f.operator && (
          <Panel title="Operator muomalasi" eyebrow={`${f.operator.analyzed} qo'ng'iroq AI tahlilida · o'rtacha ${fmtNum(f.operator.avg, 1)}/10`}
            info="Har tugagan suhbatni AI tinglab, operatorga 1–10 baho qo'yadi: salomlashish, ehtiyojni aniqlash, narx, keyingi qadam. Qo'ng'iroqni bosing — to'liq tahlil." padded={false}>
            {f.operator.tips.length > 0 && <div className="border-b border-slate-100 px-4 py-3 text-[13px]"><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">AI maslahatlari</div><ul className="list-disc pl-5 text-slate-700">{f.operator.tips.map((t) => <li key={t}>{t}</li>)}</ul></div>}
            <Table className="rounded-none border-0 shadow-none">
              <thead><tr><Th>Vaqt</Th><Th>Baho</Th><Th>Suhbat xulosasi</Th></tr></thead>
              <tbody>
                {f.operator.calls.map((c) => (
                  <Tr key={c.id}>
                    <Td className="whitespace-nowrap text-slate-500"><Link href={`/crm/callcenter/${c.id}`} prefetch={false} className="hover:underline">{dateTime(new Date(c.at))}</Link></Td>
                    <Td><span className="inline-flex items-center gap-1 font-semibold tabular"><ScoreIcon score={c.score} size={16} />{c.score}</span></Td>
                    <Td className="text-[12px] leading-snug text-slate-600">{c.summary}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        )}

        <Panel title="Baho tarixi" info="Har kungi baho (oxirgi 30). Kunni bosing — o'sha kungi faktlar." padded={false}>
          <div className="flex flex-wrap gap-1.5 p-4">
            {[...history].reverse().map((h) => {
              const k = h.day.toISOString().slice(0, 10);
              return (
                <Link key={h.id} href={`/bi-tahlil/xodimlar/${id}?kun=${k}`} title={h.note}
                  className={cn("flex w-12 flex-col items-center rounded-lg border p-1.5 text-[11px]", h.id === cur.id ? "border-slate-900" : "border-slate-200 hover:border-slate-400")}>
                  <ScoreIcon score={h.score} size={18} />
                  <span className="font-semibold tabular">{h.score}</span>
                  <span className="text-slate-400">{k.slice(8)}.{k.slice(5, 7)}</span>
                </Link>
              );
            })}
          </div>
        </Panel>
      </div>
    </BiPage>
  );
}
