import Link from "next/link";
import { Users, Star, ThumbsDown, PhoneCall, Sparkles } from "lucide-react";
import { biContext, BiPage } from "../shell";
import { Kpi, Panel, Insight, Note } from "../ui";
import { requirePage } from "@/lib/page-guard";
import { db } from "@/lib/db";
import { dateTime, dateRu, fmtNum } from "@/lib/format";
import { Table, Th, Td, Tr, Empty } from "@/components/ui";
import { kickStaffRating, STAFF_RATING_EVERY_MIN, type StaffFacts } from "@/lib/bi/staff";
import { ScorePill, scoreBorder } from "./score";
import { AutoRefresh } from "./auto-refresh";
import { StaffTabs } from "./tabs";

export const dynamic = "force-dynamic";

/**
 * Tahlil → Xodimlar: AI agent har soatda avtomatik qo'ygan baho (oxirgi 7 kun faktlari bo'yicha, `lib/bi/staff.ts`).
 * Rang qizildan yashilga, yuz belgisi bahoga qarab. Xodim bosilsa — bahoning faktlari (`./[id]`).
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePage("/bi-tahlil/xodimlar");
  kickStaffRating(); // bugungi baho yo'q yoki eskirgan bo'lsa — fonda baholaydi (sahifani kutdirmaydi)
  const { s, range, sp } = await biContext(searchParams, "/bi-tahlil/xodimlar");
  const days = await db.staffRating.findMany({ distinct: ["day"], orderBy: { day: "desc" }, select: { day: true }, take: 14 });
  const day = days.find((d) => d.day.toISOString().slice(0, 10) === sp.kun)?.day ?? days[0]?.day ?? null;
  const prevDay = day ? new Date(day.getTime() - 7 * 86_400_000) : null;
  const [rows, prev] = await Promise.all([
    day ? db.staffRating.findMany({ where: { day }, include: { user: { select: { fullName: true } } }, orderBy: [{ score: "desc" }, { formula: "desc" }] }) : [],
    prevDay ? db.staffRating.findMany({ where: { day: prevDay }, select: { userId: true, score: true } }) : [],
  ]);
  const prevOf = new Map(prev.map((p) => [p.userId, p.score]));
  const role = sp.rol ?? "";
  const list = rows.map((r) => ({ ...r, f: r.facts as unknown as StaffFacts })).filter((r) => !role || r.f.role === role);
  const roles = [...new Map(rows.map((r) => { const f = r.facts as unknown as StaffFacts; return [f.role, f.roleLabel] as const; })).entries()];
  const avg = list.length ? list.reduce((s, r) => s + r.score, 0) / list.length : 0;
  const good = list.filter((r) => r.score >= 8), bad = list.filter((r) => r.score <= 4);
  const ops = list.filter((r) => r.f.operator);
  const opAvg = ops.length ? ops.reduce((s, r) => s + r.f.operator!.avg, 0) / ops.length : null;
  const href = (q: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const all = { kun: sp.kun, rol: sp.rol, ...q };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `/bi-tahlil/xodimlar${p.size ? `?${p}` : ""}`;
  };

  return (
    <BiPage title="Xodimlar" tab="staff" range={range} period={false}
      info={<>
        <p>AI agent har soatda (07:00–22:00, Toshkent) avtomatik ravishda har xodimni oxirgi 7 kun bo&apos;yicha 1–10 ballga baholaydi: Insof ERP (veb, mobil) yoki Insof ECO ga kirib o&apos;z ishini qilyaptimi.</p>
        <p>Faktlar: faol kunlar, kirishlar, bajargan amallari (shu rolning boshqa xodimlariga nisbatan), CRM vazifalari, qo&apos;ng&apos;iroqlarda operator muomalasi (AI qo&apos;ng&apos;iroq tahlili bahosi), haydovchida — yetkazilgan reyslar.</p>
        <p>Formula: faol kunlar 40% + ish hajmi 35% + vazifa intizomi 15% + operator muomalasi 10%. AI shu formulaga tayanib, rolni hisobga olgan holda baho va izoh qo&apos;yadi. AI ulanmagan bo&apos;lsa — formula bo&apos;yicha.</p>
        <p>Xodim ustiga bosing — baho nima uchun qo&apos;yilgani (faktlari) ochiladi.</p>
      </>}>
      <StaffTabs current="baho" director={s.role === "DIRECTOR"} />
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-slate-600">
            {day ? <>Baholangan kun: <b>{dateRu(day)}</b> (oxirgi 7 kun){rows[0] ? <> · {dateTime(rows[0].createdAt)} da{rows.some((r) => r.byAi) ? ", AI" : ", formula"}</> : null}</> : "Baholanmoqda… sahifa o'zi yangilanadi"}
          </div>
          <span className="text-xs text-slate-500">Har {STAFF_RATING_EVERY_MIN} daqiqada avtomatik yangilanadi</span>
          <AutoRefresh />
        </div>

        {days.length > 1 && (
          <div className="flex flex-wrap gap-1.5 text-xs">
            {days.map((d) => { const k = d.day.toISOString().slice(0, 10); const on = day?.getTime() === d.day.getTime();
              return <Link key={k} href={href({ kun: k })} className={on ? "rounded-full bg-slate-900 px-2.5 py-1 text-white" : "rounded-full bg-slate-100 px-2.5 py-1 text-slate-600 hover:bg-slate-200"}>{dateRu(d.day).slice(0, 5)}</Link>; })}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Baholangan xodimlar" value={String(list.length)} icon={Users} hint={role ? roles.find(([k]) => k === role)?.[1] : "barcha bo'limlar"} />
          <Kpi label="O'rtacha baho" value={list.length ? `${fmtNum(avg, 1)} / 10` : "—"} icon={Star} tone="brand" />
          <Kpi label="A'lo va yaxshi (8+)" value={String(good.length)} icon={Sparkles} tone="success" hint={good.slice(0, 3).map((r) => r.user.fullName).join(", ") || undefined} />
          <Kpi label="Past (4 va kam)" value={String(bad.length)} icon={ThumbsDown} tone={bad.length ? "danger" : "default"} hint={bad.slice(0, 3).map((r) => r.user.fullName).join(", ") || undefined} />
        </div>
        {opAvg != null && <Insight title="OPERATOR MUOMALASI" tone="info"><PhoneCall size={13} className="mr-1 inline" />{ops.length} operatorning qo&apos;ng&apos;iroqlari AI tahlilidan o&apos;rtacha muomala bahosi — <b>{fmtNum(opAvg, 1)}/10</b>.{" "}{ops.filter((r) => r.f.operator!.avg < 6).length ? <>Past: {ops.filter((r) => r.f.operator!.avg < 6).map((r) => `${r.user.fullName} (${fmtNum(r.f.operator!.avg, 1)})`).join(", ")}.</> : "Hammasi 6 dan yuqori."}</Insight>}

        {roles.length > 1 && (
          <div className="flex flex-wrap gap-1.5 text-xs">
            <Link href={href({ rol: undefined })} className={!role ? "rounded-full bg-slate-900 px-2.5 py-1 text-white" : "rounded-full bg-slate-100 px-2.5 py-1 text-slate-600 hover:bg-slate-200"}>Hammasi</Link>
            {roles.map(([k, label]) => <Link key={k} href={href({ rol: k })} className={role === k ? "rounded-full bg-slate-900 px-2.5 py-1 text-white" : "rounded-full bg-slate-100 px-2.5 py-1 text-slate-600 hover:bg-slate-200"}>{label}</Link>)}
          </div>
        )}

        <Panel title="Xodimlar bahosi" eyebrow={day ? `${list[0]?.f.from ? dateRu(new Date(list[0].f.from)) : ""} — ${dateRu(day)}` : undefined} padded={false}
          info="Baho ustiga yoki xodim nomiga bosing — faktlar ochiladi. Δ — 7 kun oldingi baho bilan farq.">
          <Table className="rounded-none border-0 shadow-none">
            <thead><tr><Th>#</Th><Th>Xodim</Th><Th>Baho</Th><Th right>Δ</Th><Th right>Faol kun</Th><Th right>Kirish</Th><Th right>Amallar</Th><Th right>Muomala</Th><Th>Nima uchun</Th></tr></thead>
            <tbody>
              {list.length === 0 && <Empty text="Baho yo'q" />}
              {list.map((r, i) => {
                const lg = r.f.logins, d = prevOf.has(r.userId) ? r.score - prevOf.get(r.userId)! : null;
                const link = `/bi-tahlil/xodimlar/${r.userId}${day ? `?kun=${day.toISOString().slice(0, 10)}` : ""}`;
                return (
                  <Tr key={r.id} style={{ boxShadow: `inset 4px 0 0 ${scoreBorder(r.score)}` }}>
                    <Td className="text-slate-400">{i + 1}</Td>
                    <Td><Link href={link} className="font-medium hover:underline">{r.user.fullName}</Link><div className="text-[11px] text-slate-400">{r.f.roleLabel}</div></Td>
                    <Td><Link href={link}><ScorePill score={r.score} /></Link></Td>
                    <Td right className={d == null ? "text-slate-400" : d > 0 ? "text-emerald-600" : d < 0 ? "text-red-600" : "text-slate-500"}>{d == null ? "—" : d > 0 ? `▲ ${d}` : d < 0 ? `▼ ${-d}` : "→"}</Td>
                    <Td right>{r.f.days.length}<span className="text-slate-400">/{r.f.workDays}</span></Td>
                    <Td right><span title={`Veb ${lg.web} · ECO ${lg.eco} · mobil ${lg.mobile}`}>{lg.web + lg.eco + lg.mobile}{lg.eco ? <span className="ml-1 text-[11px] text-slate-400">ECO {lg.eco}</span> : null}</span></Td>
                    <Td right>{r.f.actions}</Td>
                    <Td right>{r.f.operator ? <span className={r.f.operator.avg < 6 ? "text-red-600" : r.f.operator.avg >= 8 ? "text-emerald-600" : ""}>{fmtNum(r.f.operator.avg, 1)}</span> : <span className="text-slate-300">—</span>}</Td>
                    <Td className="max-w-md text-[12px] leading-snug text-slate-600">{r.note}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </Panel>
        <Note>Direktor baholanmaydi. Nofaol (bloklangan) xodimlar ro&apos;yxatga kirmaydi.</Note>
      </div>
    </BiPage>
  );
}
