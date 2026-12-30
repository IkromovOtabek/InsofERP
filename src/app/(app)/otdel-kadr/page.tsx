import { ExcelImportOnly } from "@/components/excel-export";
import Link from "next/link";
import { BriefcaseBusiness, CakeSlice, Building2, CalendarCheck, Clock, Scale, FileSpreadsheet, IdCard, Paperclip, PhoneCall, Plus, Search, UserCheck, User, Users, UsersRound, TriangleAlert } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage, requireRoles } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { positionCatalog, workPositions } from "@/lib/positions";
import { allowedBlocks } from "@/lib/home-blocks";
import { parsePerms } from "@/lib/auth";
import { TEMPLATE_ROLE_OPTIONS, templateRoleLabel } from "@/lib/perm-template";
import { date } from "@/lib/format";
import { Badge, Button, Callout, Card, CardHeader, Empty, InfoButton, Input, LinkButton, PageHeader, Select, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { toCyrillic } from "@/lib/translit";
import {
  DEFAULT_SHIFT, dayUtc, isoDay, monthDays, monthOf, today, validDay, validMonth, workedMinutes,
} from "@/lib/davomat";
import { DeleteButton } from "@/components/delete-button";
import { deleteDepartment } from "./bolim-actions";
import { NewPositionForm, PositionRow, SyncPositionsButton } from "./position-forms";
import { OrgChart, type OrgEmployee } from "./org-chart";
import { DavomatKun, type KunOutside, type KunRow } from "./davomat-kun";
import { parseSchedule, shiftOf, sourceLabel } from "@/lib/attendance-time";
import { IshVaqti, type IshVaqtiRow } from "./ish-vaqti";
import { DavomatOy, type OyRow } from "./davomat-oy";
import { DismissButton, PurgeButton, RestoreButton } from "../employees/dismiss-form";
import { distanceText } from "@/lib/attendance-zone";
import { faceScope } from "@/lib/face-id";
import { canMarkAttendance } from "@/lib/hr/face-only";
import { employeesInWindow } from "@/lib/attendance-report";
import { plansFor } from "@/lib/hr/shifts";
import { getLateFine } from "@/lib/hr/late-fine";
import { JarimaTab } from "./hr-tabs";
import { QongiroqTab } from "./qongiroqlar";
import { KomandaTab } from "./komandalar";

/**
 * Kabinet tablari. Smena grafigi, arizalar, cheklist, KPI, yollash, moslashuv, o'qitish, so'rovnoma, murojaatlar va
 * kadr hisobotlari olib tashlangan (ma'lumot va `lib/hr/*` qoidalari bazada qoladi). Ishchi lavozimlar (login shablonlari
 * bilan) tablarda yo'q — direktor menyuning Boshqaruv bo'limidan ochadi.
 */
const TABS = [
  ["xodimlar", "Xodimlar ro'yxati", Users],
  ["bolimlar", "Bo'limlar", Building2],
  ["davomat", "Davomat", CalendarCheck],
  ["ish-vaqti", "Ish vaqti", Clock],
  ["taqvim", "Kadr taqvimi", CakeSlice],
  ["jarima-bonus", "Jarima va bonuslar", Scale],
  ["qongiroqlar", "Qo'ng'iroqlar jurnali", PhoneCall],
  ["komandalar", "Komanda va brigadalar", UsersRound],
] as const;

/** Tug'ilgan kunigacha necha kun qolgani (yilni hisobga olmay). */
function daysToAnniversary(d: Date) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const next = new Date(today.getFullYear(), d.getMonth(), d.getDate());
  if (next < today) next.setFullYear(today.getFullYear() + 1);
  return Math.round((next.getTime() - today.getTime()) / 86_400_000);
}
const inDays = (n: number) => (n === 0 ? "bugun" : n === 1 ? "ertaga" : `${n} kundan keyin`);

/**
 * Qidiruv uchun: kichik harf, tutuq belgisining barcha shakli (ʻ ‘ ’ `) bitta ' ga, ortiqcha bo'shliqsiz;
 * kirillda o'zbekcha harflar ruscha yozilishiga tenglanadi (Шохруҳ = Шохрух, Йўлдош = Йулдош).
 */
const CYR_RU: Record<string, string> = { ҳ: "х", қ: "к", ғ: "г", ў: "у", ё: "е" };
const fold = (v: string) => v.toLowerCase().replace(/[ʻʼ‘’`´]/g, "'").replace(/[ҳқғўё]/g, (c) => CYR_RU[c]).replace(/\s+/g, " ").trim();

/** Xodimlar ro'yxatidagi holat filtri: bo'shatilgan — firedAt bor, nofaol — bo'shatilmay o'chirilgan. */
const EMP_HOLAT = [
  ["faol", "Ishlayotganlar"],
  ["boshatilgan", "Bo'shatilganlar"],
  ["nofaol", "Nofaol (bo'shatilmagan)"],
] as const;
const empHolat = (e: { isActive: boolean; firedAt: Date | null }) => (e.firedAt ? "boshatilgan" : e.isActive ? "faol" : "nofaol");

export default async function OtdelKadrPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; qoshildi?: string; yangilandi?: string; kun?: string; oy?: string; holat?: string; q?: string; lavozim?: string; suhbat?: string }>;
}) {
  // Direktor modulni "yo'q" qilib qo'ygan bo'lsa — HR roli bo'lsa ham sahifa yopiq (perms)
  await requirePage("/otdel-kadr");
  const s = await requireRoles(["HR"], { module: "employees" });
  const canPurge = canDo(s, "employees", "delete");
  const sp = await searchParams;
  const { qoshildi, yangilandi, kun, oy, holat, q = "", lavozim = "", suhbat } = sp;
  // Olib tashlangan tab (eski havola, bildirishnoma) — xodimlar ro'yxati; lavozimlar faqat direktorga
  const tab = TABS.some(([k]) => k === sp.tab) || (sp.tab === "lavozimlar" && s.role === "DIRECTOR") ? sp.tab! : "xodimlar";

  // Davomat tabi: `oy` berilsa oylik tabel, aks holda kunlik belgilash oynasi
  const oyParam = validMonth(oy);
  const kunIso = validDay(kun) ?? today();
  const oyIso = oyParam ?? monthOf(kunIso);
  const davomat = tab === "davomat";

  const [employees, positions, catalog, orderStages, tripStages] = await Promise.all([
    db.employee.findMany({ where: { external: false }, orderBy: [{ isActive: "desc" }, { fullName: "asc" }], include: { user: { select: { role: true, isActive: true } }, _count: { select: { documents: true } } } }),
    workPositions({ all: true }),
    positionCatalog(), // ro'yxatda yo'q (Excel'dan qolgan) lavozimlarni ko'rsatish uchun
    tab === "bolimlar" ? db.order.groupBy({ by: ["status"], _count: true }) : [],
    tab === "bolimlar" ? db.trip.groupBy({ by: ["status"], _count: true }) : [],
  ]);

  const { strays } = catalog;
  const depts = tab === "lavozimlar" ? await db.department.findMany({ orderBy: { name: "asc" }, include: { positions: { select: { name: true }, orderBy: { name: "asc" } } } }) : [];
  const active = employees.filter((e) => e.isActive);
  const withLogin = employees.filter((e) => e.userId).length;
  const monthAgo = new Date(); monthAgo.setMonth(monthAgo.getMonth() - 1);
  const newHires = employees.filter((e) => e.hiredAt && e.hiredAt >= monthAgo).length;
  const countByPosition = new Map<string, number>();
  for (const e of employees) countByPosition.set(e.position, (countByPosition.get(e.position) ?? 0) + 1);
  // Lavozimdagi faol login egalari — login shabloni shularga qo'llanadi
  const loginsByPosition = new Map<string, number>();
  for (const e of employees) if (e.isActive && e.user?.isActive) loginsByPosition.set(e.position, (loginsByPosition.get(e.position) ?? 0) + 1);

  // ── Xodimlar ro'yxati: qidiruv (F.I.O., telefon, tabel №, JSHSHIR, bo'linma) va filtrlar ──
  // Har so'z alohida qidiriladi ("Aliyev Sardor" = "Sardor Aliyev"); lotincha yozilsa kirillda kiritilgan ism ham topiladi
  // Sukut — faqat ishlayotganlar; bo'shatilganlar «Holat» filtridan ochiladi, "hammasi" — barchasi
  const holatF = holat === "hammasi" ? "" : EMP_HOLAT.some(([k]) => k === holat) ? holat! : "faol";
  const lavozimF = fold(lavozim);
  const words = fold(q).split(" ").filter(Boolean).map((w) => ({ w, cyr: fold(toCyrillic(w)), d: w.replace(/\D/g, "") }));
  const holatCount = new Map<string, number>();
  for (const e of employees) holatCount.set(empHolat(e), (holatCount.get(empHolat(e)) ?? 0) + 1);
  const listed = employees.filter((e) => {
    if (holatF && empHolat(e) !== holatF) return false;
    if (lavozimF && fold(e.position) !== lavozimF) return false;
    if (!words.length) return true;
    const hay = fold([e.fullName, e.position, e.subdivision, e.tabelNo, e.pinfl, e.phone].filter(Boolean).join(" "));
    const phone = (e.phone ?? "").replace(/\D/g, ""); // "90-123" ham "+998901234567" ni topsin
    return words.every(({ w, cyr, d }) => hay.includes(w) || hay.includes(cyr) || (d.length >= 3 && phone.includes(d)));
  });
  const filtering = !!(words.length || lavozimF || holatF !== "faol");
  const hiddenCount = employees.length - (holatCount.get("faol") ?? 0);
  const showAllHref = `/otdel-kadr?${new URLSearchParams({ tab: "xodimlar", holat: "hammasi", ...(q && { q }), ...(lavozim && { lavozim }) })}`;

  // ── Bo'limlar tabi: tuzilma diagrammasi uchun sodda ma'lumot + etaplardagi jonli sanoq ──
  const orgEmployees: OrgEmployee[] = employees.map((e) => ({
    id: e.id, fullName: e.fullName, position: e.position, phone: e.phone,
    hiredAt: e.hiredAt ? date(e.hiredAt) : null, photo: !!e.photo,
    isActive: e.isActive, login: !!e.userId, docs: e._count.documents,
  }));
  // Yashirilgan lavozim ham xodimi bo'lsa chizmada qoladi — aks holda odam ko'rinmay qoladi
  const orgPositions = positions
    .filter((p) => p.isActive || (countByPosition.get(p.name) ?? 0) > 0)
    .map((p) => ({ id: p.id, name: p.name, note: p.note, department: p.department, loginRole: p.loginRole, isDriver: p.isDriver }));

  // ── Davomat: kunlik ro'yxat yoki oylik tabel ──
  // Tabelda xodim ishga kirgan kundan bo'shagan kunigacha turadi; shu oyning eski
  // kunlarini to'g'rilash uchun bo'shatilganlar ham oynadan tushib qolmaydi.
  const inWindow = employeesInWindow;
  const tabelOrder = [{ position: "asc" as const }, { fullName: "asc" as const }];

  let kunRows: KunRow[] = [];
  let oyRows: OyRow[] = [];
  if (davomat && oyParam) {
    const days = monthDays(oyIso);
    const from = dayUtc(days[0].iso);
    const to = dayUtc(days[days.length - 1].iso);
    const [list, marks] = await Promise.all([
      db.employee.findMany({ where: inWindow(from, to), orderBy: tabelOrder, select: { id: true, fullName: true, position: true } }),
      db.attendance.findMany({ where: { date: { gte: from, lte: to } } }),
    ]);
    const byEmp = new Map<string, OyRow["cells"]>();
    for (const m of marks) {
      const cells = byEmp.get(m.employeeId) ?? {};
      // Hududdan tashqaridagi belgi — katakda nuqta, izohda masofa
      const km = (d: number | null) => (d == null ? "" : ` ${distanceText(d)}`);
      const outs = m.status === "PRESENT" ? [m.checkInOutside && `keldi${km(m.checkInDistance)}`, m.checkOutOutside && `ketdi${km(m.checkOutDistance)}`].filter(Boolean) : [];
      cells[isoDay(m.date)] = { status: m.status, min: workedMinutes(m.checkIn, m.checkOut), note: m.note, out: outs.length ? `Hududdan tashqarida: ${outs.join(", ")}` : null, late: m.status === "PRESENT" ? m.lateMinutes : null };
      byEmp.set(m.employeeId, cells);
    }
    oyRows = list.map((e) => ({ ...e, cells: byEmp.get(e.id) ?? {} }));
  } else if (davomat) {
    const day = dayUtc(kunIso);
    const [list, marks] = await Promise.all([
      db.employee.findMany({ where: inWindow(day, day), orderBy: tabelOrder, select: { id: true, fullName: true, position: true, photo: true, workSchedule: true, attendanceAnywhere: true } }),
      db.attendance.findMany({ where: { date: day } }),
    ]);
    const markers = new Map((await db.user.findMany({ where: { id: { in: [...new Set(marks.map((m) => m.markedById).filter((x): x is string => !!x))] } }, select: { id: true, role: true } })).map((u) => [u.id, u.role]));
    const byEmp = new Map(marks.map((m) => [m.employeeId, m]));
    // Hududdan tashqaridagi belgi: nuqta, masofa va joy rasmi (rasmni yuz kadri kabi faqat skaner huquqi borlar ochadi)
    const photos = !!faceScope(s);
    const outside = (m: (typeof marks)[number] | undefined, k: "in" | "out"): KunOutside | null => {
      if (!m || m.status !== "PRESENT") return null;
      const [on, lat, lng, dist, photo] = k === "in"
        ? [m.checkInOutside, m.checkInLat, m.checkInLng, m.checkInDistance, m.checkInPlacePhoto]
        : [m.checkOutOutside, m.checkOutLat, m.checkOutLng, m.checkOutDistance, m.checkOutPlacePhoto];
      if (!on || lat == null || lng == null) return null;
      return { lat, lng, distanceM: dist == null ? null : Math.round(dist), photo: photos && photo ? `/otdel-kadr/joy-rasmi?a=${m.id}&k=${k}` : null };
    };
    const plans = await plansFor(list.map((e) => e.id), kunIso); // smena grafigi (katak bo'lmasa — kartadagi grafik)
    kunRows = list.map((e) => {
      const m = byEmp.get(e.id);
      const plan = plans.get(e.id) ?? shiftOf(e.workSchedule);
      return {
        id: e.id, fullName: e.fullName, position: e.position, photo: !!e.photo,
        shiftStart: plan.start, shiftEnd: plan.end,
        source: m ? sourceLabel(m.source, { face: !!m.facePhoto && !!m.faceVerifiedAt, markerRole: m.markedById ? markers.get(m.markedById) ?? null : null }) : null,
        status: m?.status ?? null, checkIn: m?.checkIn ?? null, checkOut: m?.checkOut ?? null, note: m?.note ?? null,
        ver: m?.updatedAt.toISOString() ?? "",
        anywhere: e.attendanceAnywhere, outsideIn: outside(m, "in"), outsideOut: outside(m, "out"),
      } satisfies KunRow;
    });
  }

  // ── Ish vaqti tabi: faol xodimlar smenasi (lavozim, keyin F.I.O. tartibida) ──
  const ishVaqtiRows: IshVaqtiRow[] = tab === "ish-vaqti"
    ? active
      .map((e) => ({ id: e.id, fullName: e.fullName, position: e.position, ...parseSchedule(e.workSchedule) }))
      .sort((a, b) => a.position.localeCompare(b.position) || a.fullName.localeCompare(b.fullName))
    : [];

  const oc = new Map(orderStages.map((r) => [String(r.status), Number(r._count)]));
  const tc = new Map(tripStages.map((r) => [String(r.status), Number(r._count)]));
  const nOf = (m: Map<string, number>, ...keys: string[]) => keys.reduce((n, k) => n + (m.get(k) ?? 0), 0);
  const stageCounts = {
    zayavka: nOf(oc, "DRAFT"),
    tasdiq: nOf(oc, "BLOCKED"),
    ishlab: nOf(oc, "CONFIRMED", "IN_PRODUCTION"),
    yuklash: nOf(tc, "PLANNED", "LOADED"),
    reys: nOf(tc, "ON_ROAD"),
    tolov: nOf(oc, "DELIVERED"),
  };

  return (
    <div>
      {tab === "lavozimlar"
        ? <PageHeader title="Lavozimlar va bosh sahifa" info="Ishchi lavozimlar ro'yxati: bo'lim, lavozim bo'yicha tizimga kirish ruxsatlari (Login shabloni) va xodimlar bosh sahifasidagi bloklar (Bosh sahifa)." />
        : <PageHeader title="Otdel kadr" info="Xodimlar ro'yxati, bo'limlar, davomat va kadr taqvimi shu yerda. Xodim kartasi — Xodimlar sahifasida." />}

      {(qoshildi || yangilandi) && (
        <Callout tone="success" title="Excel import bajarildi">
          {Number(qoshildi) || 0} ta yangi xodim qo&apos;shildi, {Number(yangilandi) || 0} tasining kartasi yangilandi — surat va hujjat nusxalarini kartadan yuklaysiz.
        </Callout>
      )}

      {tab !== "lavozimlar" && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Jami xodim" value={employees.length} hint={`${active.length} faol`} icon={Users} tone="brand" href="/otdel-kadr?tab=xodimlar" />
            <StatCard label="Tizimga kiradi" value={withLogin} hint="login berilgan" icon={IdCard} tone="info" href="/employees" />
            <StatCard label="Ishchi lavozim" value={positions.filter((p) => p.isActive).length} hint={`${positions.length} tadan faol`} icon={BriefcaseBusiness} href="/otdel-kadr?tab=bolimlar" />
            <StatCard label="Oxirgi oyda qabul" value={newHires} hint="ishga kirgan" icon={UserCheck} tone="success" href="/otdel-kadr?tab=xodimlar" />
          </div>

          <Tabs current={tab} items={TABS.map(([k, label, icon]) => ({ key: k, label, href: `/otdel-kadr?tab=${k}`, icon }))} />
        </>
      )}

      {tab === "xodimlar" && (
        <Card padded={false}>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
            <div>
              <h2 className="flex items-center gap-1 text-sm font-semibold">Xodimlar ro&apos;yxati<InfoButton title="Xodimlar ro'yxati">Yangi xodim ma&apos;lumotlari va hujjat nusxalari bilan kiritiladi.</InfoButton></h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <ExcelImportOnly module="employees" win="kadr"><LinkButton href="/otdel-kadr/import" variant="secondary"><FileSpreadsheet size={16} /> Excel orqali qo&apos;shish</LinkButton></ExcelImportOnly>
              <LinkButton href="/otdel-kadr/yangi"><Plus size={16} /> Xodim qo&apos;shish</LinkButton>
            </div>
          </div>
          <form action="/otdel-kadr" className="grid grid-cols-1 items-end gap-2 border-b border-slate-100 px-4 py-3 sm:grid-cols-[1fr_220px_220px_auto]">
            <input type="hidden" name="tab" value="xodimlar" />
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Qidiruv</span>
              <Input name="q" type="search" aria-label="Xodimni qidirish" defaultValue={q} placeholder="F.I.O., telefon, tabel № yoki JSHSHIR" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Lavozim</span>
              <Select name="lavozim" defaultValue={lavozim}>
                <option value="">Hammasi</option>
                {[...countByPosition].sort(([a], [b]) => a.localeCompare(b)).map(([p, n]) => <option key={p} value={p}>{p} ({n})</option>)}
              </Select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Holat</span>
              <Select name="holat" defaultValue={holatF || "hammasi"}>
                <option value="hammasi">Hammasi ({employees.length})</option>
                {EMP_HOLAT.map(([k, label]) => <option key={k} value={k}>{label} ({holatCount.get(k) ?? 0})</option>)}
              </Select>
            </label>
            <div className="flex items-center gap-3">
              <Button variant="secondary"><Search size={16} /> Qidirish</Button>
              {filtering && <Link href="/otdel-kadr?tab=xodimlar" className="text-sm text-slate-500 hover:text-slate-900">Tozalash</Link>}
            </div>
            {(filtering || (holatF === "faol" && hiddenCount > 0)) && (
              <p className="text-xs text-slate-500 sm:col-span-4">
                {filtering && <>Topildi: {listed.length} ta xodim ({employees.length} tadan). </>}
                {holatF === "faol" && hiddenCount > 0 && (
                  <>Ishdan bo&apos;shatilgan va nofaol {hiddenCount} ta xodim ko&apos;rsatilmayapti — <Link href={showAllHref} className="font-medium text-slate-700 underline">hammasini ko&apos;rsatish</Link></>
                )}
              </p>
            )}
          </form>
          <Table>
            <thead><tr><Th>Surat</Th><Th>F.I.O.</Th><Th>Lavozim</Th><Th>Telefon</Th><Th>Ishga kirgan</Th><Th right>Hujjat</Th><Th>Holat</Th><Th></Th></tr></thead>
            <tbody>
              {employees.length === 0 && <Empty text="Xodim yo'q — 'Xodim qo'shish' tugmasi bilan boshlang" />}
              {employees.length > 0 && listed.length === 0 && <Empty icon={Search} text="Bu qidiruv va filtr bo'yicha xodim topilmadi" />}
              {listed.map((e) => (
                <Tr key={e.id}>
                  <Td>
                    <span className="flex h-10 w-8 items-center justify-center overflow-hidden rounded border border-slate-200 bg-slate-50 text-slate-400">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {e.photo ? <img src={`/employees/${e.id}/surat`} alt="" className="h-full w-full object-cover" /> : <User size={14} />}
                    </span>
                  </Td>
                  <Td className="font-medium">
                    <Link href={`/employees/${e.id}`} className="hover:underline">{e.fullName}</Link>
                    {e.tabelNo && <div className="text-xs font-normal text-slate-500">Tabel № {e.tabelNo}</div>}
                    {e.attendanceAnywhere && <div className="mt-0.5 font-normal"><Badge color="violet">Hududdan tashqarida davomat</Badge></div>}
                  </Td>
                  <Td>
                    {e.position}
                    {e.subdivision && <div className="text-xs text-slate-500">{e.subdivision}</div>}
                  </Td>
                  <Td>{e.phone ?? "—"}</Td>
                  <Td>{e.hiredAt ? date(e.hiredAt) : <span className="text-slate-400">—</span>}</Td>
                  <Td right>{e._count.documents > 0 ? <span className="inline-flex items-center gap-1 text-slate-600"><Paperclip size={13} />{e._count.documents}</span> : <span className="text-slate-400">—</span>}</Td>
                  <Td>
                    {e.firedAt ? <Badge color="red">Bo&apos;shatilgan</Badge> : e.isActive ? <Badge color="green">Faol</Badge> : <Badge>Nofaol</Badge>}
                    {e.firedAt && <div className="mt-0.5 text-xs font-normal text-slate-500">{date(e.firedAt)}{e.firedReason ? ` · ${e.firedReason}` : ""}</div>}
                  </Td>
                  <Td>
                    <span className="flex items-center justify-end gap-2">
                      {e.userId !== s.userId && (e.firedAt
                        ? <><RestoreButton employeeId={e.id} compact />{canPurge && <PurgeButton employeeId={e.id} fullName={e.fullName} compact />}</>
                        : <DismissButton employeeId={e.id} fullName={e.fullName} compact />)}
                    </span>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      {tab === "lavozimlar" && (
        <div className="space-y-4">
          <Card>
            <CardHeader title="Yangi ishchi lavozim" info={s.role === "DIRECTOR" ? "Qo'shilgani darhol Xodimlar sahifasidagi ro'yxatga tushadi. Lavozim tizimga kirsin desangiz — ro'yxatdagi «Login shabloni» orqali asosiy bo'lim va ruxsatlarni belgilang." : "Qo'shilgani darhol Xodimlar sahifasidagi ro'yxatga tushadi. Lavozimni tizimga kiradigan qilishni (login shabloni) direktor belgilaydi."} icon={BriefcaseBusiness} />
            <NewPositionForm nextOrder={(positions.at(-1)?.sortOrder ?? 0) + 10} />
          </Card>
          {s.role === "DIRECTOR" && (
            <Card>
              <CardHeader
                title="Bo'limlar"
                info="O'zingiz yaratgan bo'limlar: qaysi tizim bo'limi asosida ishlashi va ruxsatlari. Bo'limdagi lavozimga ochilgan login shu ruxsatlar bilan kiradi; bo'lim o'zgarsa, undagi loginlarga darhol qo'llanadi."
                icon={Building2}
                action={<LinkButton href="/otdel-kadr/bolim/new" size="sm"><Plus size={14} /> Yangi bo&apos;lim</LinkButton>}
              />
              <Table>
                <thead><tr><Th>Bo&apos;lim</Th><Th>Asosiy bo&apos;lim</Th><Th>Lavozimlar</Th><Th></Th></tr></thead>
                <tbody>
                  {depts.length === 0 && <Empty text="Hali bo'lim yaratilmagan" />}
                  {depts.map((d) => (
                    <Tr key={d.id}>
                      <Td className="font-medium"><Link href={`/otdel-kadr/bolim/${d.id}`} className="hover:underline">{d.name}</Link>{d.note && <div className="text-xs text-slate-500">{d.note}</div>}</Td>
                      <Td>{templateRoleLabel(d.role)}</Td>
                      <Td>{d.positions.map((p) => p.name).join(", ") || <span className="text-slate-400">—</span>}</Td>
                      <Td right>{d.positions.length === 0 && <DeleteButton action={deleteDepartment} id={d.id} name={d.name} title="Bo'limni o'chirish" />}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
          <Card>
            <CardHeader title="Lavozimlarni tartibga solish" info="Excel orqali kelgan xodimlarning lavozimini ro'yxat bilan moslaydi: bir xil ishning turli yozilishi bitta nomga keltiriladi, ro'yxatda yo'q lavozim ro'yxatga olinadi — shundan keyin lavozim Xodimlar sahifasida, filtrlarda va tuzilma diagrammasida bir xil ko'rinadi." icon={BriefcaseBusiness} />
            <SyncPositionsButton strays={strays} />
          </Card>
          <Card padded={false}>
            <div className="border-b border-slate-100 px-3 py-2.5">
              <h2 className="flex items-center gap-1 text-sm font-semibold">Lavozimlar ro&apos;yxati
                <InfoButton title="Lavozimlar ro'yxati">
                  <p>Nomni o&apos;zgartirsangiz shu lavozimdagi xodimlar kartasi ham yangilanadi.</p>
                  <p>Bandi bor lavozimni o&apos;chirib bo&apos;lmaydi — yashiring.</p>
                </InfoButton>
              </h2>
            </div>
            {positions.length === 0 && <div className="px-3 py-6 text-center text-sm text-slate-500">Lavozim yo&apos;q</div>}
            {positions.map((p) => (
              <div key={p.id} className={p.isActive ? "" : "bg-slate-50/70 opacity-70"}>
                <PositionRow
                  p={{ ...p, perms: parsePerms(p.perms) ?? {} }}
                  used={countByPosition.get(p.name) ?? 0}
                  logins={loginsByPosition.get(p.name) ?? 0}
                  roles={TEMPLATE_ROLE_OPTIONS}
                  depts={depts.map((d) => ({ id: d.id, name: d.name, role: d.role }))}
                  canTemplate={s.role === "DIRECTOR"}
                  blocks={p.loginRole ? allowedBlocks(p.loginRole, parsePerms(p.perms)).map(({ key, label, group, hint }) => ({ key, label, group, hint })) : []}
                />
              </div>
            ))}
          </Card>
        </div>
      )}

      {tab === "bolimlar" && (
        <div className="space-y-3">
          <OrgChart employees={orgEmployees} positions={orgPositions} stageCounts={stageCounts} />
        </div>
      )}

      {davomat && (oyParam
        ? <DavomatOy ym={oyIso} rows={oyRows} fine={await getLateFine()} />
        : <DavomatKun key={kunIso} iso={kunIso} rows={kunRows} canEdit={canMarkAttendance(s)} />)}

      {tab === "ish-vaqti" && <IshVaqti rows={ishVaqtiRows} std={{ start: DEFAULT_SHIFT.checkIn, end: DEFAULT_SHIFT.checkOut }} />}

      {tab === "taqvim" && <KadrTaqvim employees={active} />}
      {tab === "jarima-bonus" && <JarimaTab s={s} employees={active} positions={catalog.names} oy={oy} />}
      {tab === "komandalar" && <KomandaTab s={s} />}
      {tab === "qongiroqlar" && <QongiroqTab s={s} month={oyIso} q={q} suhbat={suhbat} lavozim={lavozim} workPositions={catalog.names} />}
    </div>
  );
}

type Emp = { id: string; fullName: string; position: string; phone: string | null; hiredAt: Date | null; birthDate: Date | null };

/** Otdel kadr kundalik ishi: yaqin tug'ilgan kunlar, ish yubileylari va to'ldirilmagan kartalar. */
function KadrTaqvim({ employees }: { employees: Emp[] }) {
  const birthdays = employees
    .filter((e) => e.birthDate)
    .map((e) => ({ e, days: daysToAnniversary(e.birthDate!) }))
    .filter((x) => x.days <= 45)
    .sort((a, b) => a.days - b.days);

  const anniversaries = employees
    .filter((e) => e.hiredAt)
    // Yil yubiley kunining o'zidan olinadi: dekabrda keyingi yanvardagi yubiley bir yil ko'p to'ladi
    .map((e) => { const days = daysToAnniversary(e.hiredAt!); return { e, days, years: new Date(Date.now() + days * 86_400_000).getFullYear() - e.hiredAt!.getFullYear() }; })
    .filter((x) => x.days <= 45 && x.years >= 1)
    .sort((a, b) => a.days - b.days);

  const incomplete = employees.filter((e) => !e.phone || !e.hiredAt || !e.birthDate);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card padded={false}>
        <div className="border-b border-slate-100 px-4 py-3"><h2 className="text-sm font-semibold">Yaqin tug&apos;ilgan kunlar</h2><p className="text-xs text-slate-500">Keyingi 45 kun</p></div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Sana</Th><Th right>Qachon</Th></tr></thead>
          <tbody>
            {birthdays.length === 0 && <Empty text="Yaqin kunlarda tug'ilgan kun yo'q" />}
            {birthdays.map(({ e, days }) => (
              <Tr key={e.id}>
                <Td className="font-medium">{e.fullName}<div className="text-xs text-slate-500">{e.position}</div></Td>
                <Td>{date(e.birthDate!)}</Td>
                <Td right>{days <= 7 ? <Badge color="amber">{inDays(days)}</Badge> : <span className="text-slate-500">{inDays(days)}</span>}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card padded={false}>
        <div className="border-b border-slate-100 px-4 py-3"><h2 className="flex items-center gap-1 text-sm font-semibold">Ish yubileylari<InfoButton title="Ish yubileylari">Zavodda ishlagan yillari to&apos;ladigan xodimlar</InfoButton></h2></div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Ishga kirgan</Th><Th right>Qachon</Th></tr></thead>
          <tbody>
            {anniversaries.length === 0 && <Empty text="Yaqin kunlarda yubiley yo'q" />}
            {anniversaries.map(({ e, days, years }) => (
              <Tr key={e.id}>
                <Td className="font-medium">{e.fullName}<div className="text-xs text-slate-500">{e.position}</div></Td>
                <Td>{date(e.hiredAt!)} <span className="text-slate-500">· {years} yil</span></Td>
                <Td right><span className="text-slate-500">{inDays(days)}</span></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card padded={false} className="lg:col-span-2">
        <div className="flex items-start gap-2 border-b border-slate-100 px-4 py-3">
          {incomplete.length > 0 && <TriangleAlert size={16} className="mt-0.5 text-amber-600" />}
          <div><h2 className="flex items-center gap-1 text-sm font-semibold">To&apos;ldirilmagan kartalar<InfoButton title="To'ldirilmagan kartalar">Telefon, ishga kirgan yoki tug&apos;ilgan sanasi yo&apos;q faol xodimlar — Xodimlar sahifasida to&apos;ldiring</InfoButton></h2></div>
        </div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th>Lavozim</Th><Th>Yetishmayapti</Th></tr></thead>
          <tbody>
            {incomplete.length === 0 && <Empty text="Barcha kartalar to'liq" />}
            {incomplete.map((e) => (
              <Tr key={e.id}>
                <Td className="font-medium">{e.fullName}</Td>
                <Td>{e.position}</Td>
                <Td>
                  <span className="flex flex-wrap gap-1.5">
                    {!e.phone && <Badge color="amber">telefon</Badge>}
                    {!e.hiredAt && <Badge color="amber">ishga kirgan sana</Badge>}
                    {!e.birthDate && <Badge color="amber">tug&apos;ilgan sana</Badge>}
                  </span>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
