import { notFound } from "next/navigation";
import { Activity, Database, KeyRound, ListChecks, ScrollText, Settings2, ShieldAlert, BookOpen, Clock } from "lucide-react";
import { Badge, Callout, Card, CardHeader, DL, Empty, LinkButton, PageHeader, StatCard, Table, Tabs, Td, Th, Tr } from "@/components/ui";
import { db } from "@/lib/db";
import { originsOf } from "@/lib/api/domain";
import { guideText } from "@/lib/api/guide";
import { API_ERROR, LOG_KEEP_DAYS, RESOURCES, resourceLabel, scopeLabel, SCOPES } from "@/lib/api/scopes";
import { todayIso } from "@/lib/crm/dates";
import { date, dateTime, fmtNum } from "@/lib/format";
import { requireRoles } from "@/lib/page-guard";
import { publicOrigin } from "@/lib/public-url";
import { CopyButton, GrantButton, KeyActions, ScopesForm, SettingsForm } from "../forms";
import { ApiStatus } from "../status";

const DAYS = 30;
const PAGE = 50;

export default async function ApiClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; page?: string; bad?: string }> }) {
  await requireRoles(["DIRECTOR"]);
  const { id } = await params, sp = await searchParams;
  const c = await db.apiClient.findUnique({ where: { id } });
  if (!c) notFound();
  const tab = sp.tab ?? "home", href = (t: string) => `/settings/api/${id}${t === "home" ? "" : `?tab=${t}`}`;

  return (
    <div>
      <PageHeader title={c.name} back={{ href: "/settings/api", label: "API ulanishlar" }} action={<ApiStatus c={c} />} />
      <Tabs current={tab} className="mb-6" items={[
        { key: "home", label: "Umumiy", href: href("home"), icon: Activity },
        { key: "scopes", label: "Ruxsatlar", href: href("scopes"), icon: ListChecks, count: c.scopes.length || undefined },
        { key: "log", label: "Jurnal", href: href("log"), icon: ScrollText },
        { key: "guide", label: "Qo'llanma", href: href("guide"), icon: BookOpen },
        { key: "settings", label: "Kalit va sozlamalar", href: href("settings"), icon: Settings2 },
      ]} />
      {tab === "home" && <HomeTab id={id} scopes={c.scopes} domain={c.domain} revoked={!!c.revokedAt} />}
      {tab === "scopes" && (
        <Card>
          <CardHeader title="Nimalarga ruxsat bor" icon={ListChecks} info="Belgilanmagan bo'lim yopiq. O'zgarish keyingi so'rovdan kuchga kiradi va audit jurnaliga yoziladi. Kassa, ish haqi, tannarx va qo'ng'iroq audiosi API orqali umuman berilmaydi." />
          {c.revokedAt ? <OpenScopes scopes={c.scopes} /> : <ScopesForm id={id} scopes={c.scopes} />}
        </Card>
      )}
      {tab === "log" && <LogTab id={id} page={Math.max(1, Math.floor(Number(sp.page)) || 1)} bad={sp.bad === "1"} />}
      {tab === "guide" && <GuideTab c={c} />}
      {tab === "settings" && (
        <div className="space-y-4">
          <Card>
            <CardHeader title="Kalit" icon={KeyRound} />
            <div className="mb-4"><DL items={[{ k: "Kalit", v: `insof_…${c.keyHint}` }, { k: "Berilgan", v: dateTime(c.createdAt) }, { k: "Muddati", v: c.expiresAt ? date(c.expiresAt) : "muddatsiz" }, ...(c.revokedAt ? [{ k: "Uzilgan", v: dateTime(c.revokedAt) }] : [])]} /></div>
            {!c.revokedAt && <KeyActions id={id} active={c.active} />}
          </Card>
          {!c.revokedAt && (
            <Card>
              <CardHeader title="Sozlamalar" icon={Settings2} />
              <SettingsForm id={id} v={{ name: c.name, domain: c.domain ?? "", contact: c.contact ?? "", allowedIps: c.allowedIps.join(", "), ratePerMin: c.ratePerMin, expiresAt: c.expiresAt ? todayIso(c.expiresAt) : "" }} />
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

const OpenScopes = ({ scopes }: { scopes: string[] }) => (
  <div className="flex flex-wrap gap-2">
    {scopes.length ? SCOPES.filter((s) => scopes.includes(s.key)).map((s) => <Badge key={s.key} color={s.sensitive ? "amber" : "green"}>{s.label}</Badge>) : <span className="text-sm text-slate-500">Hech qaysi bo'lim ochilmagan</span>}
  </div>
);

async function HomeTab({ id, scopes, domain, revoked }: { id: string; scopes: string[]; domain: string | null; revoked: boolean }) {
  const since = new Date(Date.now() - DAYS * 86_400_000);
  const [byResource, denied, badCount, places] = await Promise.all([
    db.apiRequestLog.groupBy({ by: ["resource"], where: { clientId: id, createdAt: { gte: since }, error: null }, _count: { _all: true }, _sum: { rows: true }, _max: { createdAt: true } }),
    db.apiRequestLog.groupBy({ by: ["resource"], where: { clientId: id, createdAt: { gte: since }, error: "NO_SCOPE" }, _max: { createdAt: true } }),
    db.apiRequestLog.count({ where: { clientId: id, createdAt: { gte: since }, error: { not: null } } }),
    db.apiRequestLog.groupBy({ by: ["ip", "origin"], where: { clientId: id, createdAt: { gte: since } }, _count: { _all: true }, _min: { createdAt: true }, _max: { createdAt: true }, orderBy: { _max: { createdAt: "desc" } }, take: 10 }),
  ]);
  const { resolved, byIp } = await originsOf(domain, [...new Set(places.flatMap((p) => (p.ip ? [p.ip] : [])))]);
  const last = places[0]?._max.createdAt ?? null;
  // Xizmat so'ragan, lekin hali yopiq bo'limlar — bitta tugma bilan ochiladi
  const wanted = [...new Set(denied.flatMap((d) => RESOURCES.find((r) => r.key === d.resource)?.scope ?? []))].filter((s) => !scopes.includes(s));
  const sum = (f: (r: (typeof byResource)[number]) => number) => byResource.reduce((s, r) => s + f(r), 0);

  return (
    <div className="space-y-4">
      {!revoked && wanted.length > 0 && (
        <Callout tone="warning" title="Xizmat so'radi, lekin ruxsat berilmagan">
          <ul className="mt-2 space-y-2">
            {wanted.map((s) => (
              <li key={s} className="flex flex-wrap items-center gap-3">
                <span className="font-medium">{scopeLabel(s)}</span>
                {SCOPES.find((x) => x.key === s)?.sensitive && <Badge color="amber" dot={false}>Maxfiy</Badge>}
                <GrantButton id={id} scope={s} />
              </li>
            ))}
          </ul>
        </Callout>
      )}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label={`So'rovlar, ${DAYS} kun`} value={fmtNum(sum((r) => r._count._all))} icon={Activity} />
        <StatCard label="Olingan yozuvlar" value={fmtNum(sum((r) => r._sum.rows ?? 0))} icon={Database} />
        <StatCard label="Rad etilgan" value={fmtNum(badCount)} icon={ShieldAlert} tone={badCount ? "warning" : "default"} href={`/settings/api/${id}?tab=log&bad=1`} />
        <StatCard label="Oxirgi murojaat" value={last ? dateTime(last) : "—"} icon={Clock} />
      </div>
      <Card padded={false}>
        <div className="px-5 pt-5"><CardHeader title="Qayerdan ulanmoqda" info="Serverdan serverga so'rovda domen yuborilmaydi, aniq ma'lum bo'lgani — IP manzil. Shuning uchun siz kiritgan domenning IP'si haqiqiy IP bilan solishtiriladi. «Mos emas» har doim ham begona degani emas: xizmat Cloudflare ortida bo'lsa yoki so'rovni boshqa serveridan yuborsa ham shunday chiqadi — hamkordan so'rang. Ishonchli cheklov uchun sozlamalarda IP manzilni kiriting." /></div>
        {places.length ? (
          <Table>
            <thead><tr><Th>IP manzil</Th><Th>Server nomi</Th><Th>Domenga mosligi</Th><Th>Brauzer domeni</Th><Th right>So'rovlar</Th><Th>Birinchi</Th><Th>Oxirgi</Th></tr></thead>
            <tbody>
              {places.map((p) => {
                const o = p.ip ? byIp.get(p.ip) : undefined;
                return (
                  <Tr key={`${p.ip}|${p.origin}`}>
                    <Td className="font-mono text-xs">{p.ip ?? "—"}</Td>
                    <Td>{o?.host ?? "—"}</Td>
                    <Td>{!domain ? "domen kiritilmagan" : !resolved ? <Badge color="slate">Domen IP'si topilmadi</Badge> : o?.matches ? <Badge color="green">{domain}</Badge> : <Badge color="amber">{domain} ga mos emas</Badge>}</Td>
                    <Td>{p.origin ?? "—"}</Td>
                    <Td right>{fmtNum(p._count._all)}</Td>
                    <Td className="whitespace-nowrap">{p._min.createdAt ? dateTime(p._min.createdAt) : "—"}</Td>
                    <Td className="whitespace-nowrap">{p._max.createdAt ? dateTime(p._max.createdAt) : "—"}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        ) : <div className="p-5"><Empty text="Hali ulanmagan. Kalit va qo'llanmani hamkorga bering." /></div>}
      </Card>
      <Card padded={false}>
        <div className="px-5 pt-5"><CardHeader title="Qanday ma'lumot olmoqda" /></div>
        {byResource.length ? (
          <Table>
            <thead><tr><Th>Bo'lim</Th><Th right>So'rovlar</Th><Th right>Yozuvlar</Th><Th>Oxirgi marta</Th></tr></thead>
            <tbody>
              {byResource.sort((a, b) => (b._sum.rows ?? 0) - (a._sum.rows ?? 0)).map((r) => (
                <Tr key={r.resource ?? "-"}>
                  <Td className="font-medium">{resourceLabel(r.resource)}</Td>
                  <Td right>{fmtNum(r._count._all)}</Td>
                  <Td right>{fmtNum(r._sum.rows ?? 0)}</Td>
                  <Td className="whitespace-nowrap">{r._max.createdAt ? dateTime(r._max.createdAt) : "—"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        ) : <div className="p-5"><Empty text="Hali ma'lumot olinmagan" /></div>}
      </Card>
      <Card><CardHeader title="Ochiq ruxsatlar" action={!revoked && <LinkButton size="sm" variant="secondary" href={`/settings/api/${id}?tab=scopes`}>O'zgartirish</LinkButton>} /><OpenScopes scopes={scopes} /></Card>
    </div>
  );
}

async function LogTab({ id, page, bad }: { id: string; page: number; bad: boolean }) {
  const where = { clientId: id, ...(bad ? { error: { not: null } } : {}) };
  const rows = await db.apiRequestLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE, take: PAGE + 1 });
  const url = (p: number, b = bad) => `/settings/api/${id}?tab=log${b ? "&bad=1" : ""}${p > 1 ? `&page=${p}` : ""}`;
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader title="So'rovlar jurnali" icon={ScrollText} info={`Har so'rov: vaqti, so'ralgan bo'lim va filtr, natija, nechta yozuv berilgani va qaysi IP'dan. Berilgan ma'lumotning o'zi yozilmaydi. Bir xil xato ketma-ket kelsa daqiqasiga 5 tasi yoziladi. ${LOG_KEEP_DAYS} kun saqlanadi.`}
          action={<LinkButton size="sm" variant="secondary" href={url(1, !bad)}>{bad ? "Hammasi" : "Faqat rad etilganlar"}</LinkButton>} />
      </div>
      {rows.length ? (
        <Table>
          <thead><tr><Th>Vaqt</Th><Th>Amal</Th><Th>Filtr</Th><Th>Natija</Th><Th right>Yozuvlar</Th><Th>IP</Th><Th>Dastur</Th><Th right>Tezlik</Th></tr></thead>
          <tbody>
            {rows.slice(0, PAGE).map((r) => (
              <Tr key={r.id}>
                <Td className="whitespace-nowrap">{dateTime(r.createdAt)}</Td>
                <Td><span className="font-medium">{resourceLabel(r.resource)}</span>{!r.resource && <span className="block break-all text-xs text-slate-500">{r.path}</span>}</Td>
                <Td className="break-all text-xs text-slate-500">{r.query?.replaceAll("&", " · ") ?? "—"}</Td>
                <Td>{r.error ? <Badge color="red">{API_ERROR[r.error] ?? r.error}</Badge> : <Badge color="green">Berildi</Badge>}</Td>
                <Td right>{fmtNum(r.rows)}</Td>
                <Td className="font-mono text-xs">{r.ip ?? "—"}</Td>
                <Td className="max-w-48 truncate text-xs text-slate-500">{r.userAgent ?? "—"}</Td>
                <Td right className="whitespace-nowrap">{fmtNum(r.ms)} ms</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : <div className="p-5"><Empty text={bad ? "Rad etilgan so'rov yo'q" : "Hali so'rov kelmagan"} /></div>}
      {(page > 1 || rows.length > PAGE) && (
        <div className="flex gap-2 p-4">
          {page > 1 && <LinkButton size="sm" variant="secondary" href={url(page - 1)}>Oldingi</LinkButton>}
          {rows.length > PAGE && <LinkButton size="sm" variant="secondary" href={url(page + 1)}>Keyingi</LinkButton>}
        </div>
      )}
    </Card>
  );
}

async function GuideTab({ c }: { c: { name: string; scopes: string[]; ratePerMin: number; allowedIps: string[] } }) {
  const text = guideText(c, (await publicOrigin()).origin);
  return (
    <Card>
      <CardHeader title="Hamkor dasturchisiga beriladigan qo'llanma" icon={BookOpen} action={<CopyButton text={text} />} info="Faqat shu xizmatga ochilgan bo'limlar yoziladi. Ruxsat o'zgarsa qo'llanmani qayta yuboring. Kalit bu yerda yo'q — uni alohida bering." />
      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 text-xs leading-relaxed text-slate-800">{text}</pre>
    </Card>
  );
}
