import Link from "next/link";
import { ClipboardList, Eye, History, Pencil, Plus, Trash2 } from "lucide-react";
import { biContext, BiPage } from "../../shell";
import { Chip, Kpi, Panel } from "../../ui";
import { StaffTabs } from "../tabs";
import { requireRoles } from "@/lib/page-guard";
import { addDays } from "@/lib/bi/core";
import { KINDS, LOG_PAGE, staffLog, workOf, type Kind } from "@/lib/bi/staff-log";
import { VISIT_KEEP_DAYS } from "@/lib/visit-info";
import { dateRu, dateTime, fmtNum, isoDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DateRangeBar } from "@/components/date-range-bar";
import { Pager, pageOf } from "@/components/pager";
import { Badge, type BadgeColor, Empty, Table, Td, Th, Tr } from "@/components/ui";

export const dynamic = "force-dynamic";

const BASE = "/bi-tahlil/xodimlar/ishlar";
const KIND: Record<Kind, { label: string; color: BadgeColor }> = {
  create: { label: "Yaratgan", color: "green" }, edit: { label: "Tahrirlagan", color: "blue" },
  delete: { label: "O'chirgan", color: "amber" }, view: { label: "Ko'rgan", color: "slate" },
};

/** Tahlil → Xodimlar → «Qilgan ishlari»: kim, qachon, qaysi sahifada nima yaratgan / tahrirlagan / o'chirgan / ko'rgan (`lib/bi/staff-log.ts`). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRoles([]); // faqat direktor
  // Sukut — bugun: jurnal kunlik ko'riladi
  const { range, sp } = await biContext(searchParams.then((q) => (q.period || q.from ? q : { ...q, period: "day" })), "/bi-tahlil/xodimlar");
  const kind = KINDS.find((k) => k === sp.tur);
  const back = sp.orqa === "1";
  const d = await staffLog(range.from, range.to, { userId: sp.xodim || undefined, kind, section: sp.bolim || undefined, back, page: Number(sp.sahifa) || 1 });
  const user = sp.xodim ? d.users.find((u) => u.id === sp.xodim) : null;
  const period = { from: isoDate(range.from), to: isoDate(addDays(range.to, -1)) };
  const href = (q: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...period, xodim: sp.xodim, bolim: sp.bolim, tur: kind, orqa: back ? "1" : undefined, ...q })) if (v) p.set(k, v);
    return `${BASE}?${p}`;
  };
  const num = (n: number, to?: Record<string, string | undefined>, cls?: string) =>
    n ? (to ? <Link href={href(to)} prefetch={false} className={cn("hover:underline", cls)}>{fmtNum(n)}</Link> : <span className={cls}>{fmtNum(n)}</span>) : <span className="text-slate-300">—</span>;
  const red = "font-semibold text-red-600";

  return (
    <BiPage title="Xodimlar" subtitle="Qilgan ishlari" tab="staff" range={range} period={false}
      info={<>
        <p>Har xodim ERP&apos;da (veb, mobil, ECO) qilgan barcha ishlar: qaysi sahifada, nima yaratgan, nimani nimaga o&apos;zgartirgan, nimani o&apos;chirgan va qaysi sahifalarni ochgan — sana va vaqti bilan.</p>
        <p><b>Qizil — orqa sana (zadniy chislo)</b>: hujjat sanasi amal qilingan kundan oldin. Yangi hujjatga o&apos;tgan kun sanasi qo&apos;yilgan yoki o&apos;tgan kunga sanalangan hujjat tahrirlangan, o&apos;chirilgan, bekor qilingan. Zayavkada yetkazish sanasi hisobga olinadi.</p>
        <p>Holat o&apos;zgarishi (yetkazildi, tasdiqlandi) «Tahrirlagan»ga kiradi, lekin orqa sana hisoblanmaydi.</p>
        <p>«Ko&apos;rgan» — vebda ochilgan sahifalar, oxirgi {VISIT_KEEP_DAYS} kun saqlanadi. Mobil ilovada ko&apos;rilgan ekranlar yozilmaydi.</p>
      </>}>
      <StaffTabs current="ishlar" director />
      <DateRangeBar base={BASE} from={range.from} to={addDays(range.to, -1)} names={{ from: "from", to: "to" }} size="lg" className="mb-5"
        keep={{ xodim: sp.xodim, bolim: sp.bolim, tur: kind, orqa: back ? "1" : undefined }} />

      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Jami ishlar" value={fmtNum(workOf(d.totals))} icon={ClipboardList} tone="brand" hint={user?.fullName ?? "barcha xodimlar"} href={href({ tur: undefined, orqa: undefined })} />
          <Kpi label="Yaratgan" value={fmtNum(d.totals.create)} icon={Plus} tone="success" href={href({ tur: "create", orqa: undefined })} />
          <Kpi label="Tahrirlagan" value={fmtNum(d.totals.edit)} icon={Pencil} tone="info" href={href({ tur: "edit", orqa: undefined })} />
          <Kpi label="O'chirgan" value={fmtNum(d.totals.delete)} icon={Trash2} tone={d.totals.delete ? "warning" : "default"} href={href({ tur: "delete", orqa: undefined })} />
          <Kpi label="Ko'rgan sahifalari" value={fmtNum(d.totals.view)} icon={Eye} href={href({ tur: "view", orqa: undefined })} />
          <Kpi label="Orqa sana bilan" value={fmtNum(d.totals.back)} icon={History} tone={d.totals.back ? "danger" : "default"} href={href({ tur: undefined, orqa: "1" })} />
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Panel title="Xodimlar" className="xl:col-span-2" padded={false} info="Xodim ustiga bosing — faqat uning ishlari chiqadi. Songa bosing — shu xodimning shu turdagi ishlari.">
            <Table className="rounded-none border-0 shadow-none [&_td]:px-3 [&_th]:px-3" maxHeight={420}>
              <thead><tr><Th>Xodim</Th><Th right>Yaratgan</Th><Th right>Tahrirlagan</Th><Th right>O&apos;chirgan</Th><Th right>Ko&apos;rgan</Th><Th right>Orqa sana</Th><Th>Oxirgi amal</Th></tr></thead>
              <tbody>
                {d.users.map((u) => (
                  <Tr key={u.id} className={u.id === sp.xodim ? "bg-slate-100" : undefined}>
                    <Td><Link href={href({ xodim: u.id, bolim: undefined })} prefetch={false} className="font-medium hover:underline">{u.fullName}</Link><div className="text-[11px] text-slate-400">{u.role}{u.isActive ? "" : " · bloklangan"}</div></Td>
                    {KINDS.map((k) => <Td key={k} right>{num(u[k], { xodim: u.id, bolim: undefined, tur: k, orqa: undefined })}</Td>)}
                    <Td right>{num(u.back, { xodim: u.id, bolim: undefined, tur: undefined, orqa: "1" }, red)}</Td>
                    <Td className="whitespace-nowrap text-slate-500">{u.last ? dateTime(u.last) : <span className="text-slate-300">—</span>}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
          <Panel title="Qaysi sahifada" eyebrow={user?.fullName} padded={false} info="Ishlar ERP bo'limlari bo'yicha. Bo'lim ustiga bosing — faqat shu sahifadagi ishlar chiqadi.">
            <Table className="rounded-none border-0 shadow-none [&_td]:px-3 [&_th]:px-3" maxHeight={420}>
              <thead><tr><Th>Sahifa</Th><Th right>Ishlar</Th><Th right>Ko&apos;rgan</Th><Th right>Orqa sana</Th></tr></thead>
              <tbody>
                {d.sections.length === 0 && <Empty text="Bu davrda amal yo'q" />}
                {d.sections.map((s) => (
                  <Tr key={s.label} className={s.label === sp.bolim ? "bg-slate-100" : undefined}>
                    <Td><Link href={href({ bolim: s.label })} prefetch={false} className="font-medium hover:underline">{s.label}</Link></Td>
                    <Td right>{num(workOf(s))}</Td><Td right>{num(s.view)}</Td><Td right>{num(s.back, undefined, red)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        </div>

        <Panel title="Qilgan ishlari" eyebrow={`${fmtNum(d.total)} ta yozuv`} padded={false}>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-4 py-3">
            <Chip active={!kind && !back} href={href({ tur: undefined, orqa: undefined })}>Hammasi</Chip>
            {KINDS.map((k) => <Chip key={k} active={kind === k && !back} href={href({ tur: k, orqa: undefined })}>{KIND[k].label}</Chip>)}
            <Chip active={back} href={href({ tur: undefined, orqa: "1" })}>Orqa sana</Chip>
            {sp.xodim && <Link href={href({ xodim: undefined })} className="ml-2 text-xs font-medium text-slate-600 hover:underline">{user?.fullName ?? "Xodim"} ×</Link>}
            {sp.bolim && <Link href={href({ bolim: undefined })} className="ml-2 text-xs font-medium text-slate-600 hover:underline">{sp.bolim} ×</Link>}
          </div>
          <Table className="rounded-none border-0 shadow-none">
            <thead><tr><Th>Sana va vaqt</Th><Th>Xodim</Th><Th>Turi</Th><Th>Sahifa</Th><Th>Qilgan ishi</Th><Th>Hujjat sanasi</Th></tr></thead>
            <tbody>
              {d.rows.length === 0 && <Empty text="Bu filtr bo'yicha yozuv yo'q" />}
              {d.rows.map((r) => { const tone = r.back ? "text-red-700" : undefined; return (
                <Tr key={r.id} className={r.back ? "bg-red-50" : undefined} style={r.back ? { boxShadow: "inset 4px 0 0 #dc2626" } : undefined}>
                  <Td className={cn("whitespace-nowrap align-top", tone)}>{dateTime(r.at)}</Td>
                  <Td className={cn("align-top", tone)}><Link href={href({ xodim: r.userId })} prefetch={false} className="font-medium hover:underline">{r.by}</Link><div className={cn("text-[11px]", r.back ? "text-red-400" : "text-slate-400")}>{r.role}</div></Td>
                  <Td className="align-top"><Badge color={r.back ? "red" : KIND[r.kind].color}>{KIND[r.kind].label}</Badge></Td>
                  <Td className={cn("align-top", tone)}>{r.section}</Td>
                  <Td className={cn("max-w-xl align-top", tone)}>
                    <div>
                      <span className="font-medium">{r.what ? `${r.verb}: ${r.what}` : r.verb}</span>
                      {r.subject && <> — {r.href ? <Link href={r.href} prefetch={false} className="hover:underline">{r.subject}</Link> : r.subject}</>}
                      {!r.what && r.href && <> — <Link href={r.href} prefetch={false} className="text-slate-500 hover:underline">{r.href}</Link></>}
                    </div>
                    {r.details.length > 0 && <ul className={cn("mt-0.5 space-y-0.5 text-xs", r.back ? "text-red-600" : "text-slate-500")}>{(r.kind === "edit" ? r.details : [r.details.join(" · ")]).map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>}
                  </Td>
                  <Td className={cn("whitespace-nowrap align-top", tone)}>
                    {r.docDay ? <>{dateRu(r.docDay)}{r.back > 0 && <div className="text-xs font-semibold">{fmtNum(r.back)} kun orqaga</div>}</> : <span className="text-slate-300">—</span>}
                  </Td>
                </Tr>
              ); })}
            </tbody>
          </Table>
          <div className="px-4"><Pager p={pageOf(String(d.page), d.total, false, LOG_PAGE)} total={d.total} href={(p) => href({ sahifa: p > 1 ? String(p) : undefined })} /></div>
        </Panel>
      </div>
    </BiPage>
  );
}
