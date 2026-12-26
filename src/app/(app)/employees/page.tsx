import Link from "next/link";
import { AlertTriangle, Search, Truck } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage, requireRoles } from "@/lib/page-guard";
import { TEMPLATE_ROLE_OPTIONS } from "@/lib/perm-template";
import { POSITIONS, LOGIN_ROLE_OPTIONS, positionCatalog, roleForPosition } from "@/lib/positions";
import { ROLE_LABELS } from "@/lib/nav";
import { date, dateTime, isoDate, qty } from "@/lib/format";
import { licenseDaysLeft } from "@/lib/kadr";
import { Badge, Button, Card, Empty, Input, PageHeader, Select, Table, Td, Th, Tr } from "@/components/ui";
import { PlateNo } from "@/components/ui/plate";
import { EmployeeForm, GrantLoginForm } from "./employee-form";
import { ToggleLoginButton } from "./login-forms";
import { toggleEmployee } from "./actions";
import { ConfirmButton } from "../payments/confirm-button";
import { AccessRequests } from "./access-requests";
import { pendingAccessRequests } from "@/lib/access-request";
import type { Prisma } from "@/generated/prisma";

export default async function EmployeesPage({ searchParams }: { searchParams: Promise<{ q?: string; pos?: string; holat?: string; login?: string; lavozim?: string }> }) {
  // Direktor modulni "yo'q" qilib qo'ygan bo'lsa — HR roli bo'lsa ham sahifa yopiq (perms)
  await requirePage("/employees");
  const s = await requireRoles(["HR"], { module: "employees" });
  const isHR = ["HR", "DIRECTOR"].includes(s.role);
  const { q = "", pos = "", holat = "", login = "", lavozim } = await searchParams;

  const where: Prisma.EmployeeWhereInput = {
    // Ko'chadan chaqirilgan mashina haydovchilari shtatda emas — faqat reyslarda ko'rinadi
    external: false,
    ...(q ? { OR: [{ fullName: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }] } : {}),
    // Lavozim katta-kichik harf va ortiqcha bo'shliqqa qaramay topilsin (Excel'dan kelgan yozuvlar uchun)
    ...(pos ? { position: { equals: pos, mode: "insensitive" } } : {}),
    ...(holat === "faol" ? { isActive: true } : holat === "nofaol" ? { isActive: false } : {}),
    // Tizimga kirish: login ochilganlar / ochilmaganlar / bloklanganlar
    ...(login === "bor" ? { userId: { not: null } }
      : login === "yoq" ? { userId: null }
      : login === "blok" ? { user: { isActive: false } } : {}),
  };

  const [employees, catalog, workRows, staff, vehicles, access, depts] = await Promise.all([
    db.employee.findMany({ where, orderBy: [{ isActive: "desc" }, { fullName: "asc" }], include: { user: true, vehicle: true, _count: { select: { trips: true } } } }),
    positionCatalog(),
    db.workPosition.findMany({ select: { name: true, department: true, loginRole: true, isActive: true, dept: { select: { name: true } } } }),
    // Formadagi F.I.O. maydoni uchun: ro'yxatdagi xodimlar (Otdel kadr yoki Excel orqali kelganlar ham).
    // Nofaoli ham chiqadi — tanlansa qayta faollashtiriladi, aks holda odam topilmay qoladi.
    db.employee.findMany({ where: { external: false }, orderBy: [{ isActive: "desc" }, { fullName: "asc" }], select: { id: true, fullName: true, position: true, phone: true, userId: true, isActive: true, vehicle: true, licenseNo: true, licenseCategory: true, licenseExpiry: true } }),
    // Texnikaga hozir kim biriktirilgani — formada "band" degan ogohlantirish uchun
    db.vehicle.findMany({ where: { external: false }, orderBy: { plate: "asc" }, select: { plate: true, type: true, capacityM3: true, drivers: { where: { isActive: true }, select: { fullName: true }, take: 1 } } }),
    // Kirish sahifasidan kelgan "Ro'yxatdan o'tish" arizalari — tasdiqlashni kadr/direktor qiladi
    isHR ? pendingAccessRequests() : Promise.resolve([]),
    // Direktor yaratgan ruxsatli bo'limlar — «Yangi lavozim» shulardan biriga biriktiriladi
    s.role === "DIRECTOR" ? db.department.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);
  const { work: workNames, drivers, strays } = catalog;
  // Login qaysi bo'lim uchun ochilishi: bo'lim lavozimlari + haydovchi va brigadir ilovasi
  const LOGIN_ROLE_OPTS = LOGIN_ROLE_OPTIONS;
  // Ishchi lavozimga Otdel kadrda belgilangan bo'lim — login berishda taxmin bo'lib turadi
  const deptOf = new Map(workRows.filter((w) => w.department).map((w) => [w.name.trim().toLowerCase(), w.department as string]));
  // Tizimga kiradigan ishchi lavozim (direktor belgilagan login shabloni) — login shu bo'lim bilan ochiladi, ruxsatlari shablondan
  const tplOf = new Map(workRows.filter((w) => w.isActive && w.loginRole && w.loginRole !== "DIRECTOR").map((w) => [w.name.trim().toLowerCase(), w.loginRole as string]));
  // Ruxsatli bo'limga biriktirilgan lavozimlar (kichik harfda nomi → bo'lim nomi)
  const deptNameOf = new Map(workRows.filter((w) => w.isActive && w.dept).map((w) => [w.name.trim().toLowerCase(), w.dept!.name]));
  const staffOpts = staff.map((e) => ({
    id: e.id, fullName: e.fullName, position: e.position, phone: e.phone, hasLogin: !!e.userId, isActive: e.isActive,
    plate: e.vehicle?.plate ?? null, vehicleType: e.vehicle?.type ?? null, capacityM3: e.vehicle?.capacityM3 ? String(e.vehicle.capacityM3) : null,
    licenseNo: e.licenseNo, licenseCategory: e.licenseCategory, licenseExpiry: e.licenseExpiry ? isoDate(e.licenseExpiry) : null,
  }));
  const vehicleOpts = vehicles.map((v) => ({ plate: v.plate, type: v.type, capacityM3: v.capacityM3 ? String(v.capacityM3) : null, driver: v.drivers[0]?.fullName ?? null }));
  const filtering = !!(q || pos || holat || login);

  return (
    <div>
      <PageHeader
        title="Xodimlar"
        info={<>
          <p>Bo&apos;lim lavozimi tanlansa xodimga login beriladi va u faqat o&apos;z bo&apos;limini ko&apos;radi.</p>
          {isHR && <>
            <p>Lavozimni tanlang — F.I.O. maydonida o&apos;sha lavozimdagi faol xodimlar chiqadi (Otdel kadrda yoki Excel orqali kelganlar ham).
              Ro&apos;yxatdan tanlasangiz yangi karta ochilmaydi, shu xodimga login beriladi.</p>
            <p>To&apos;liq karta (hujjatlar, tabel, tarif) —{" "}
              <Link href="/otdel-kadr?tab=xodimlar" className="font-medium text-slate-700 underline">Otdel kadr → Xodimlar ro&apos;yxati</Link> da.</p>
          </>}
        </>}
        action={isHR ? <Link href="/otdel-kadr" className="text-sm font-medium text-slate-600 hover:text-slate-900">Otdel kadr →</Link> : undefined}
      />

      {access.length > 0 && (
        <AccessRequests
          rows={access.map((r) => ({ ...r, createdAt: dateTime(r.createdAt) }))}
          roles={LOGIN_ROLE_OPTS.filter((o) => POSITIONS.some((p) => p.role === o.value && p.role !== "DIRECTOR"))}
        />
      )}

      {isHR && (
        <Card className="mb-4">
          <EmployeeForm key={lavozim ?? ""} initialPosition={lavozim} deptNames={Object.fromEntries(deptNameOf)} access={s.role === "DIRECTOR" ? { depts, roles: TEMPLATE_ROLE_OPTIONS } : null} departments={POSITIONS} work={[...workNames, ...strays]} drivers={drivers} staff={staffOpts} vehicles={vehicleOpts} canGrant={isHR} templates={Object.fromEntries(tplOf)} />
        </Card>
      )}

      {/* Qidiruv — ro'yxat uzayganda kerak bo'ladi */}
      <form className="mb-4 grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_200px_150px_170px_auto_auto]">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Qidiruv</span>
          <Input name="q" aria-label="Qidirish" defaultValue={q} placeholder="F.I.O. yoki telefon" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Lavozim</span>
          <Select name="pos" defaultValue={pos}>
            <option value="">Hammasi</option>
            <optgroup label="Bo'limlar">{POSITIONS.map((p) => <option key={p.label} value={p.label}>{p.label}</option>)}</optgroup>
            <optgroup label="Ishchi lavozimlar">{[...new Set([...workNames, ...drivers])].map((w) => <option key={w} value={w}>{w}</option>)}</optgroup>
            {/* Xodimlarda bor, lekin ro'yxatga tushmagan lavozimlar — aks holda ular filtrda topilmaydi */}
            {strays.length > 0 && <optgroup label="Ro'yxatda yo'q (Excel'dan)">{strays.map((w) => <option key={w} value={w}>{w}</option>)}</optgroup>}
          </Select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Holat</span>
          <Select name="holat" defaultValue={holat}><option value="">Hammasi</option><option value="faol">Faol</option><option value="nofaol">Nofaol</option></Select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Tizimga kirish</span>
          <Select name="login" defaultValue={login}>
            <option value="">Hammasi</option>
            <option value="bor">Login ochilgan</option>
            <option value="yoq">Login ochilmagan</option>
            <option value="blok">Login bloklangan</option>
          </Select>
        </label>
        <Button variant="secondary"><Search size={16} /> Qidirish</Button>
        {filtering && <Link href="/employees" className="self-center text-sm text-slate-500 hover:text-slate-900">Tozalash</Link>}
      </form>

      <p className="mb-2 text-xs text-slate-500">
        {employees.length} ta xodim · loginli: <b className="text-slate-700">{employees.filter((e) => e.user).length}</b>
        {" "}· loginsiz: <b className="text-slate-700">{employees.filter((e) => !e.user).length}</b>
      </p>

      <Table>
        <thead><tr><Th>F.I.O.</Th><Th>Lavozim</Th><Th>Telefon</Th><Th>Ishga kirgan</Th><Th>Tizimga kirish</Th><Th right>Reyslar</Th><Th>Holat</Th><Th></Th></tr></thead>
        <tbody>
          {employees.length === 0 && <Empty text={filtering ? "Shu shartga mos xodim yo'q" : "Xodimlar yo'q"} />}
          {employees.map((e) => {
            // Bo'lim lavozimi — roli bor; haydovchi ham login olishi mumkin (DRIVER roli bilan)
            const role = roleForPosition(e.position) ?? (drivers.includes(e.position) ? "DRIVER" : null);
            return (
              <Tr key={e.id}>
                <Td className="font-medium">
                  {isHR ? <Link href={`/employees/${e.id}`} className="hover:underline">{e.fullName}</Link> : e.fullName}
                  {e.note && <div className="text-xs text-slate-500">{e.note}</div>}
                  {e.attendanceAnywhere && <div className="mt-0.5"><Badge color="violet">Hududdan tashqarida davomat</Badge></div>}
                </Td>
                <Td>
                  {e.position}
                  {e.vehicle && <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-500"><Truck size={12} /> <PlateNo plate={e.vehicle.plate} />{e.vehicle.capacityM3 ? ` · ${qty(e.vehicle.capacityM3)} m³` : ""}</div>}
                  {e.licenseExpiry && licenseDaysLeft(e.licenseExpiry) < 30 && (
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-red-600">
                      <AlertTriangle size={12} /> Guvohnoma {licenseDaysLeft(e.licenseExpiry) < 0 ? "muddati o'tgan" : `${licenseDaysLeft(e.licenseExpiry)} kundan keyin tugaydi`}
                    </div>
                  )}
                </Td>
                <Td>{e.phone ?? "—"}</Td>
                <Td>{e.hiredAt ? date(e.hiredAt) : <span className="text-slate-400">—</span>}</Td>
                <Td>
                  {e.user
                    ? (
                      <span className="flex flex-wrap items-center gap-1.5 text-sm">
                        <code className="rounded bg-slate-100 px-1.5 py-0.5">{e.user.login}</code>
                        <span className="text-slate-500">· {ROLE_LABELS[e.user.role]}{deptNameOf.has(e.position.trim().toLowerCase()) && ` · «${deptNameOf.get(e.position.trim().toLowerCase())}»`}</span>
                        {!e.user.isActive && <Badge color="red">bloklangan</Badge>}
                        {/* Kirishni bloklash — xodim ro'yxatda faol qoladi; nofaol qilish oxirgi ustunda, ishdan bo'shatish — kartada */}
                        {isHR && e.isActive && e.userId !== s.userId && <ToggleLoginButton employeeId={e.id} blocked={!e.user.isActive} compact />}
                      </span>
                    )
                    /* Ishchi lavozimdagi xodim ham login olsin — qaysi bo'lim uchun ekanini kadr tanlaydi */
                    : isHR && e.isActive ? <GrantLoginForm employeeId={e.id} roles={LOGIN_ROLE_OPTS} defaultRole={role ?? tplOf.get(e.position.trim().toLowerCase()) ?? deptOf.get(e.position.trim().toLowerCase()) ?? null} />
                    : <span className="text-slate-400">—</span>}
                </Td>
                <Td right>{e._count.trips}</Td>
                <Td>{e.isActive ? <Badge color="green">Faol</Badge> : <Badge>Nofaol</Badge>}</Td>
                <Td>
                  {/* Nofaol qilish — ishdan bo'shatish emas (u kartada): login bloklanadi, xodim ro'yxatda «Nofaol» bo'lib qoladi */}
                  {isHR && e.userId !== s.userId && !e.firedAt && (e.isActive
                    ? <ConfirmButton key="off" action={toggleEmployee.bind(null, e.id)} label="Nofaol qilish" question={`«${e.fullName}» nofaol qilinsinmi? Logini ham bloklanadi`} okText="Nofaol qilindi" className="whitespace-nowrap text-xs" />
                    : <ConfirmButton key="on" action={toggleEmployee.bind(null, e.id)} label="Yoqish" question={`«${e.fullName}» qayta faol qilinsinmi? Logini ham ochiladi`} okText="Faollashtirildi" className="whitespace-nowrap text-xs text-emerald-700 hover:bg-emerald-50" />)}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}
