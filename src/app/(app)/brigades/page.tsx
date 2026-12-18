import Link from "next/link";
import { HardHat, ArrowRight, Boxes, Package, TriangleAlert, Users, Wallet } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { qty, money } from "@/lib/format";
import { brigadeStocks, undistributedMaterials } from "@/lib/brigade-stock";
import { unitLabel } from "@/lib/unit";
import { canDo, canSeeStaffAttendance } from "@/lib/permissions";
import { brigadeDefectsMonth, brigadePayMonth, brigadeProducts } from "@/lib/brigade-pay";
import { canDeleteDefect } from "@/lib/defects";
import { MonthBar, parseMonth } from "../bi-tahlil/month-bar";
import { BrigadeProductsView } from "./brigade-products";
import { BrigadePayView, BrigadeDefectsView } from "./pay-view";
import { BrigadeStaffView } from "./staff-view";
import { productionStaff } from "@/lib/production-staff";
import { pathAllowed, ROLE_LABELS } from "@/lib/nav";
import { bruSalesMonth } from "@/lib/bru-sales";
import { BruSalesSummary } from "@/components/bru-sales-summary";
import { Badge, Card, LinkButton, PageHeader, Progress, Tabs } from "@/components/ui";
import { RowForm } from "@/components/row-form";
import { deleteBrigade, saveBrigade, toggleBrigade } from "./actions";
import { BrigadeCardActions } from "./card-actions";

/**
 * Brigadalar: ro'yxat (brigadir, topshiriq, xomashyo), «Xodimlar» — brigadaga xodim tayinlash, «Mahsulotlar» — qaysi brigadada qanday mahsulot va necha pullik,
 * «Oylik» — sdelka fondi − brak = brigada oyligi, «Brak» — kunlik brak va summasini tahrirlash (`lib/brigade-pay.ts`).
 */
const TURI: [string, string][] = [["", "Brigada (ishlab chiqarish)"], ["bru", "BRU (beton qorishma uzeli)"]];
/** Ish haqi → Tabel: brigada varag'ida oy fondi a'zolarga qanday bo'linadi */
const BOLISH: [string, string][] = [["soat", "Soat bo'yicha (sdelka)"], ["teng", "A'zolarga teng (oklad + ulush)"]];

export default async function BrigadesPage({ searchParams }: { searchParams: Promise<{ tab?: string; oy?: string; brigada?: string; arxiv?: string }> }) {
  const s = await requireRoles(["SUPERVISOR", "PRODUCTION", "HR", "SALES"], { module: "tasks" });
  const sp = await searchParams;
  // Server `saveBrigade` / `toggleBrigade` bilan bir xil qoida (`tasks` → `brigade`) — direktor bergan ruxsat ham hisobga olinadi
  const canEdit = canDo(s, "tasks", "brigade");
  // Pul (oylik, brak summasi) — sotuv bo'limiga kerak emas; summani tahrirlash — `tasks` → `pay` (ish boshqaruvchi)
  const showPay = s.role !== "SALES";
  const canPay = canDo(s, "tasks", "pay");
  const tab = ["mahsulotlar", ...(showPay ? ["xodimlar", "oylik", "brak"] : [])].includes(sp.tab ?? "") ? sp.tab! : "royxat";
  const month = parseMonth(sp.oy);
  const tabs = (
    <Tabs current={tab} items={[
      { key: "royxat", label: "Brigadalar", href: "/brigades", icon: HardHat },
      ...(showPay ? [{ key: "xodimlar", label: "Xodimlar", href: "/brigades?tab=xodimlar", icon: Users }] : []),
      { key: "mahsulotlar", label: "Mahsulotlar", href: "/brigades?tab=mahsulotlar", icon: Package },
      ...(showPay ? [
        { key: "oylik", label: "Oylik", href: `/brigades?tab=oylik&oy=${month}`, icon: Wallet },
        { key: "brak", label: "Brak (kunlik)", href: `/brigades?tab=brak&oy=${month}`, icon: TriangleAlert },
      ] : []),
    ]} />
  );
  if (tab !== "royxat") {
    const title = <PageHeader title="Brigadalar" info={tab === "xodimlar" ? <>
      <p>Xodimni brigadaga tayinlash yoki boshqasiga o&apos;tkazish — tanlansa darhol saqlanadi. Sex davomati va sdelka fondi shu tarkib bo&apos;yicha.</p>
      <p>Xodim bir vaqtda bir nechta brigadada ishlashi mumkin: «+ Xodim qo&apos;shish» uni boshqa brigadasidan chiqarmaydi — «qo&apos;shimcha» a&apos;zo bo&apos;ladi. Tabel, oylik va davomatdan avto soat asosiy brigadaga; qo&apos;shimcha brigada varag&apos;ida ulush shu brigadada soat yozilgan kunlarga.</p>
      <p>Brigadasi o&apos;zgartirilgan xodim sex davomatida yangi brigadada ko&apos;rinadi; sdelka fondi a&apos;zolarga ishlagan soati bo&apos;yicha bo&apos;linadi.</p>
    </> : tab === "mahsulotlar" ? "Ochiq topshiriqlar mahsulot bo'yicha: berilgan, bajarilgan, qoldiq — nechta va necha pullik (mahsulot narxida)" : tab === "oylik" ? "Brigada oyligi = bajarilgan hajm × sdelka narxi − brak summasi. Vedomostda brak sdelkadagi a'zolardan fond ulushi bo'yicha ushlanadi" : "Brak kun va brigada bo'yicha. Summa yozilganda miqdor × sotuv narxi — ish boshqaruvchi tahrirlaydi"} />;
    if (tab === "xodimlar") {
      const [staff, emps] = await Promise.all([
        productionStaff(),
        db.employee.findMany({ where: { isActive: true, firedAt: null }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true, brigadeId: true, extraBrigades: { select: { id: true } } } }),
      ]);
      const showAtt = canSeeStaffAttendance(s.role) || canDo(s, "production", "report");
      return <div>{title}{tabs}<BrigadeStaffView staff={staff} employees={emps.map((e) => ({ ...e, extraBrigadeIds: e.extraBrigades.map((b) => b.id) }))} canEdit={canDo(s, "production", "staff")} showAtt={showAtt} /></div>;
    }
    if (tab === "mahsulotlar") return <div>{title}{tabs}<BrigadeProductsView data={await brigadeProducts()} /></div>;
    const brigadaId = sp.brigada || null;
    if (tab === "oylik") return <div>{title}{tabs}<MonthBar base="/brigades" month={month} keep={{ tab }} /><BrigadePayView data={await brigadePayMonth(month)} /></div>;
    const defects = await brigadeDefectsMonth(month);
    // Brakni o'chirish — bosh sahifadagi «Brak» bilan bir xil qoida: `production` → `report` ruxsati va
    // `canDeleteDefect` (direktor — har doim, boshqalar — bugun o'zi yozganini)
    const deletable = canDo(s, "production", "report")
      ? new Set((await db.productDefect.findMany({ where: { id: { in: defects.list.map((d) => d.id) } }, select: { id: true, createdById: true, createdAt: true } }))
        .filter((d) => canDeleteDefect(d, s)).map((d) => d.id))
      : new Set<string>();
    return (
      <div>{title}{tabs}
        <MonthBar base="/brigades" month={month} keep={{ tab, brigada: brigadaId ?? undefined }} />
        <BrigadeDefectsView data={defects} month={month} brigadeId={brigadaId} canEdit={canPay} deletable={deletable} />
      </div>
    );
  }
  const salesPath = "/bi-tahlil/ombor/tayyor-mahsulot";
  const showSales = pathAllowed(salesPath, s.role, s.perms);
  const archive = sp.arxiv === "1";
  const [allBrigades, employees, stocks, undistributed, work, sales] = await Promise.all([
    // Brigadirning login roli ham kerak: topshiriq ECO ilovasiga faqat BRIGADIER logini bor brigadirga tushadi
    db.brigade.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { leader: { include: { user: { select: { role: true, isActive: true } } } }, tasks: { where: { status: { in: ["NEW", "IN_PROGRESS"] } } }, _count: { select: { members: { where: { isActive: true } }, extraMembers: { where: { isActive: true } } } } } }),
    db.employee.findMany({ where: { isActive: true }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } }),
    // Brigada qo'lidagi xomashyo va shu xomashyo bilan qancha chiqara olishi
    brigadeStocks({ includeInactive: true }),
    undistributedMaterials(),
    // BRU kartasida topshiriq yo'q — ochiq zayavkadagi beton markalari (m³, yuklangani, qoldiq)
    brigadeProducts(),
    showSales && !archive ? db.bruSalesShare.findFirst({ where: { month }, select: { month: true } })
      .then((share) => share ? bruSalesMonth(month) : null) : null,
  ]);
  const archived = allBrigades.filter((b) => b.archivedAt && !b.isActive);
  const brigades = archive ? archived : allBrigades.filter((b) => !b.archivedAt || b.isActive);
  const bruRows = new Map(work.filter((w) => w.isBru).map((w) => [w.id, w.rows]));
  const stockOf = new Map(stocks.map((x) => [x.id, x]));
  const leaderOptions: [string, string][] = [["", "—"], ...employees.map((e) => [e.id, `${e.fullName} · ${e.position}`] as [string, string])];

  return (
    <div>
      <PageHeader title={undistributed.count > 0
        ? <>Brigadalar <span className="rounded-full bg-red-100 px-2 py-0.5 text-sm font-bold text-red-700">{undistributed.count}</span></>
        : "Brigadalar"}
        info="Zayavkadagi mahsulotlar brigadalarga topshiriq sifatida biriktiriladi. Brigadir — Xodimlar ro'yxatidan. Qo'lidagi xomashyo topshiriq bajarilganda retsept bo'yicha kamayadi."
        subtitle={undistributed.count > 0 ? `Kelgan mahsulotlardan ${undistributed.count} tasi hali taqsimlanmagan: ${undistributed.names.slice(0, 5).join(", ")}.` : undefined}
        action={<LinkButton href="/stock?tab=brigades" variant="secondary"><Boxes size={16} /> Xomashyo taqsimlash</LinkButton>} />
      {tabs}
      {canEdit && !archive && (
        <Card className="mb-6">
          <h2 className="mb-3 font-semibold">Yangi brigada</h2>
          <RowForm action={saveBrigade.bind(null, null)} mode="create" cols={5} submit="Qo'shish" fields={[
            { name: "name", label: "Nomi *", placeholder: "1-brigada", required: true },
            { name: "leaderId", label: "Brigadir", type: "select", options: leaderOptions },
            { name: "phone", label: "Telefon" },
            { name: "turi", label: "Turi", type: "select", options: TURI },
            { name: "bolish", label: "Fond bo'linishi", type: "select", defaultValue: "soat", options: BOLISH },
            { name: "note", label: "Izoh" },
          ]} />
        </Card>
      )}
      {sales?.summary && (
        <div className="mb-5">
          <BruSalesSummary month={month} summary={sales.summary} />
          <Link href={`${salesPath}?oy=${month}&kor=beton`} className="inline-flex items-center gap-1 text-sm text-sky-700 hover:underline">Kunlik sotuvlar <ArrowRight size={14} /></Link>
        </div>
      )}
      {(archived.length > 0 || archive) && (
        <div className="mb-3 flex justify-end">
          <Link href={archive ? "/brigades" : "/brigades?arxiv=1"} className="text-sm text-slate-600 hover:underline">
            {archive ? "Brigadalarga qaytish" : `Arxiv (${archived.length})`}
          </Link>
        </div>
      )}
      {brigades.length === 0 ? <Card className="text-sm text-slate-500">Brigadalar yo&apos;q</Card> : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {brigades.map((b) => {
            const total = b.tasks.reduce((x, t) => x + Number(t.qty), 0);
            const done = b.tasks.reduce((x, t) => x + Number(t.doneQty), 0);
            const st = stockOf.get(b.id);
            const best = st?.makes.filter((m) => m.canMake > 0).sort((x, y) => y.canMake - x.canMake)[0] ?? null;
            return (
              <Card key={b.id} className={b.isActive ? "flex flex-col" : "flex flex-col opacity-70"}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><HardHat size={16} /></div>
                    <div className="min-w-0">
                      <div className="font-semibold leading-snug">{b.name}</div>
                      {b.note && <div className="text-xs text-slate-500">{b.note}</div>}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {b.isBru && <Badge color="blue">BRU</Badge>}
                    {b.equalSplit && <Badge color="amber" dot={false}>Fond teng</Badge>}
                    {b.isActive ? <Badge color="green">Faol</Badge> : <Badge>Nofaol</Badge>}
                  </div>
                </div>

                <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500">Brigadir</span>
                    <span className="truncate font-medium">{b.leader?.fullName ?? "—"}</span>
                  </div>
                  {b.leader && <div className="mt-0.5 text-right text-xs">{
                    !b.leader.user ? <span className="text-amber-700">Ilovaga kirmaydi — Xodimlar bo&apos;limidan login bering</span>
                    : b.leader.user.role === "BRIGADIER" ? <span className="text-emerald-700">Insof ECO ilovasiga kiradi</span>
                    : <span className="text-slate-500">Login bor · {ROLE_LABELS[b.leader.user.role]}</span>
                  }</div>}
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500">Telefon</span>
                    <span className="tabular">{b.phone ?? b.leader?.phone ?? "—"}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500">Xodimlar</span>
                    <Link href="/brigades?tab=xodimlar" className="hover:underline">{b._count.members + b._count.extraMembers} kishi</Link>
                  </div>
                </div>

                {b.isBru ? (
                  <div className="mt-3 rounded-lg border border-slate-100 px-3 py-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] uppercase tracking-wide text-slate-400">Beton markalari (ochiq zayavka)</span>
                      <Link href="/brigades?tab=mahsulotlar" className="text-xs text-slate-500 hover:underline">batafsil</Link>
                    </div>
                    {(bruRows.get(b.id) ?? []).length ? (
                      <ul className="mt-1.5 space-y-2">
                        {bruRows.get(b.id)!.map((r) => (
                          <li key={r.productId}>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="min-w-0 truncate font-medium">{r.name}</span>
                              <span className="shrink-0 font-semibold tabular">{qty(r.left)} {unitLabel(r.unit)}</span>
                            </div>
                            <Progress value={r.done} max={r.given || 1} tone={r.done >= r.given && r.given > 0 ? "success" : "default"} />
                            <div className="mt-0.5 text-[11px] text-slate-500 tabular">yuklandi {qty(r.done)} / {qty(r.given)}</div>
                          </li>
                        ))}
                      </ul>
                    ) : <div className="mt-1 text-xs text-slate-400">Ochiq zayavkada beton yo&apos;q</div>}
                  </div>
                ) : <>
                <div className="mt-3">
                  <div className="flex items-center justify-between text-sm">
                    <Link href={`/tasks?brigade=${b.id}`} className="inline-flex items-center gap-1 font-medium hover:underline">{b.tasks.length} ochiq topshiriq <ArrowRight size={13} /></Link>
                    <span className="text-xs text-slate-500 tabular">{qty(done)} / {qty(total)}</span>
                  </div>
                  <Progress value={done} max={total || 1} tone={done >= total && total > 0 ? "success" : "default"} />
                  <div className="mt-0.5 text-xs text-slate-500">qoldiq {qty(total - done)}</div>
                </div>

                <div className="mt-3 space-y-2 text-sm">
                  <div className="rounded-lg border border-slate-100 px-3 py-2">
                    <div className="text-[11px] uppercase tracking-wide text-slate-400">Qo&apos;lidagi xomashyo</div>
                    {st && st.materials.length > 0 ? (
                      <>
                        <div className="font-medium">{st.materials.length} xil · {money(st.value)}</div>
                        <div className="text-xs text-slate-500">{st.materials.slice(0, 3).map((m) => `${m.name} ${qty(m.qty)} ${unitLabel(m.unit)}`).join(", ")}{st.materials.length > 3 ? "…" : ""}</div>
                      </>
                    ) : <Link href="/stock?tab=brigades" className="text-xs text-slate-500 underline">xomashyo berilmagan</Link>}
                  </div>
                  <div className="rounded-lg border border-slate-100 px-3 py-2">
                    <div className="text-[11px] uppercase tracking-wide text-slate-400">Ishlab chiqara oladi</div>
                    {best ? <div className="font-semibold text-emerald-700">{qty(best.canMake)} {unitLabel(best.unit)}</div> : <div className="text-xs text-slate-400">—</div>}
                    {best && <div className="text-xs text-slate-500">{best.product}</div>}
                  </div>
                </div>
                </>}

                {canEdit && (
                  <BrigadeCardActions save={saveBrigade.bind(null, b.id)} toggle={toggleBrigade.bind(null, b.id)} remove={deleteBrigade.bind(null, b.id)} name={b.name} active={b.isActive} fields={[
                    { name: "name", label: "Nomi *", defaultValue: b.name, required: true },
                    // Eski brigadir ro'yxatda bo'lmasa (nofaol) ham tanlangan turadi — jimgina «—» ga tushib qolmasin
                    { name: "leaderId", label: "Brigadir", type: "select", defaultValue: b.leaderId ?? "",
                      options: b.leader && !employees.some((e) => e.id === b.leaderId) ? [...leaderOptions, [b.leader.id, `${b.leader.fullName} (nofaol)`]] : leaderOptions },
                    { name: "phone", label: "Telefon", defaultValue: b.phone ?? "" },
                    { name: "turi", label: "Turi", type: "select", defaultValue: b.isBru ? "bru" : "", options: TURI },
                    { name: "bolish", label: "Fond bo'linishi", type: "select", defaultValue: b.equalSplit ? "teng" : "soat", options: BOLISH },
                    { name: "note", label: "Izoh", defaultValue: b.note ?? "" },
                    { name: "aliases", label: b.isBru ? "Boshqa nomlari (Realizatsiya «Ortilgan joy», vergul bilan)" : "Boshqa nomlari (Excel tabel varag'i, vergul bilan)",
                      defaultValue: b.aliases.join(", "), placeholder: b.isBru ? "Masalan: INSOF, BSU-1" : undefined, className: "sm:col-span-2" },
                  ]} />
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
