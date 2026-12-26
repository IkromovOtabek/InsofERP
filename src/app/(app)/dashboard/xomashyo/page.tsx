import Link from "next/link";
import { notFound } from "next/navigation";
import { PackageMinus, PackagePlus, ScanLine, Warehouse } from "lucide-react";
import { requireRoles } from "@/lib/page-guard";
import { pathAllowed } from "@/lib/nav";
import { canDo } from "@/lib/permissions";
import { nazoratPeriod } from "@/lib/sklad-logistika";
import { BRU_KEY, materialPlaces, placeDetail, type MaterialPlace, type PlaceQty } from "@/lib/material-places";
import { categoriesFor } from "@/lib/material-category";
import { dateRu, fmtNum, isoDate, opAt } from "@/lib/format";
import { unitLabel, unitShort } from "@/lib/unit";
import { Badge, Empty, LinkButton, PageHeader, Section, StatCard, Table, Td, Th, Tr } from "@/components/ui";
import { PlateText } from "@/components/ui/plate";
import { DateRangeBar, rangeText } from "@/components/date-range-bar";
import { cn } from "@/lib/utils";
import { homeRange, lastDay } from "../mechanic-home";

export const dynamic = "force-dynamic";
export const metadata = { title: "Xomashyo qayerda" };

const KIND: Record<MaterialPlace["kind"], { label: string; color: "green" | "amber" | "blue" | "slate" }> = {
  sklad: { label: "Sklad", color: "green" }, bru: { label: "BRU", color: "amber" }, brigade: { label: "Brigada", color: "amber" },
  employee: { label: "Xodim", color: "blue" }, recipient: { label: "Oluvchi", color: "slate" }, vehicle: { label: "Transport", color: "slate" },
};

function Qty({ v, dash }: { v: PlaceQty; dash?: boolean }) {
  if (dash && v.zero) return <span className="text-slate-400">—</span>;
  return (
    <>
      <span className={cn("whitespace-nowrap", v.negative && "text-red-600")}>{v.text}</span>
      {v.parts.length > 1 && v.parts.map((x) => <span key={x.name} className="block text-xs font-normal text-slate-500">{x.name}: {x.text}</span>)}
    </>
  );
}

/**
 * Xomashyo kartasi (Sheben / Klines / Qum) bosilganda: davrda kelgani qayerga ketgan va hozir kimda qancha turibdi (`?tur=`).
 * Joy bosilsa (`?kim=`) — shu joyga berilgan hamma narsa va chiqimlar tarixi. Hisob — `lib/material-places.ts`.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ tur?: string; kim?: string; date?: string; dan?: string; gacha?: string }> }) {
  const s = await requireRoles(["MECHANIC", "LOGISTICS", "DISPATCHER", "WAREHOUSE", "PROCUREMENT", "PRODUCTION", "SUPERVISOR", "FINANCE", "ACCOUNTING"]);
  const sp = await searchParams;
  const tur = sp.tur ?? "sheben";
  const range = homeRange(nazoratPeriod(sp));
  const dates = { dan: isoDate(range.from), gacha: isoDate(lastDay(range)) };
  const text = rangeText(range.from, lastDay(range));
  const href = (kim?: string) => `/dashboard/xomashyo?${new URLSearchParams({ tur, ...(kim ? { kim } : {}), ...dates })}`;
  const bar = <DateRangeBar base="/dashboard/xomashyo" from={range.from} to={lastDay(range)} keep={{ tur, kim: sp.kim }} />;

  if (sp.kim) {
    const d = await placeDetail(sp.kim, range, categoriesFor(s.role));
    if (!d) notFound();
    const isBru = sp.kim === BRU_KEY;
    const noRecipe = d.concrete?.filter((c) => !c.hasRecipe) ?? [];
    return (
      <div>
        <PageHeader back={{ href: href(), label: "Qayerda qancha" }} title={<PlateText text={d.name} size="lg" />} subtitle={`Skladdan nima berilgan · ${text}`}
          action={isBru && canDo(s, "stock", "adjust") ? <LinkButton href="/stock/inventarizatsiya/bru" variant="secondary"><ScanLine size={16} /> Qoldiqni sanab kiritish</LinkButton> : undefined} />
        {bar}
        <Section title={`Nima berilgan — ${d.materials.length} xil`} info={isBru ? <><p>«Hozir qoldi» — oxirgi sanoq + undan keyin berilgani − undan keyin betonga ketgani. Sanoq bo&apos;lmasa hisob eng birinchi chiqimdan boshlanadi va taxminiy bo&apos;ladi.</p><p>«Betonga ketdi» — sotilgan beton (Realizatsiya va TTN) × faol retsept. Zamesi skladdan yozilgan beton bu yerda ayirilmaydi.</p><p>Plita va blok kabi dona mahsulotga BRU&apos;dan olingan beton qayd qilinmaydi, shuning uchun u ayirilmagan.</p><p>Bu hisob faqat ko&apos;rsatish uchun: sklad qoldig&apos;i va tannarx o&apos;zgarmaydi.</p></> : d.isPlace && !d.tracked ? "Bu joyning sarfi tizimga yozilmaydi, shuning uchun «Hozir turibdi» — jami berilgani (bekor qilinganlari ayirilgan)." : undefined}>
          {d.materials.length === 0 ? <Empty text="Hech narsa berilmagan" /> : isBru ? (
            <Table>
              <thead><tr><Th>Nomi</Th><Th right>Hozir qoldi</Th><Th right>Davrda berildi</Th><Th right>Davrda betonga ketdi</Th><Th right>Oxirgi sanoq</Th><Th right>Sanoqdan keyin berildi</Th><Th right>Sanoqdan keyin betonga ketdi</Th></tr></thead>
              <tbody>
                {d.materials.map((m) => (
                  <Tr key={m.id}>
                    <Td className="font-medium">{m.name}{m.usedAll == null && <span className="block text-xs font-normal text-slate-500">beton retseptida yo&apos;q, sarfi noma&apos;lum</span>}</Td>
                    <Td right className={cn("whitespace-nowrap font-semibold tabular", m.negative && "text-red-600")}>{m.now}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.period}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.usedPeriod ?? "—"}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.counted ? <>{m.counted.text}<span className="block text-xs text-slate-500">{dateRu(m.counted.asOf)} boshida</span></> : "sanalmagan"}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.given}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.usedAll ?? "—"}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <Table>
              <thead><tr><Th>Nomi</Th><Th right>Davrda berildi</Th>{d.isPlace && <Th right>{d.tracked ? "Hozir turibdi" : "Hozir turibdi (jami berilgan)"}</Th>}</tr></thead>
              <tbody>
                {d.materials.map((m) => (
                  <Tr key={m.id}>
                    <Td className="font-medium">{m.name}</Td>
                    <Td right className="whitespace-nowrap tabular">{m.period}</Td>
                    {d.isPlace && <Td right className={cn("whitespace-nowrap font-semibold tabular", m.negative && "text-red-600")}>{m.now}</Td>}
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
        {d.concrete && (
          <Section title="Davrda sotilgan beton">
            {noRecipe.length > 0 && <p className="mb-2 text-sm text-red-600">Retsepti yo&apos;q, xomashyosi ayirilmadi: {noRecipe.map((c) => `${c.name} (${fmtNum(c.qty, 2)} m³)`).join(", ")}</p>}
            {d.concrete.length === 0 ? <Empty text="Bu davrda beton sotilmagan" /> : (
              <Table>
                <thead><tr><Th>Marka</Th><Th right>Hajm</Th></tr></thead>
                <tbody>
                  {d.concrete.map((c) => <Tr key={c.name}><Td className="font-medium">{c.name}</Td><Td right className="whitespace-nowrap tabular">{fmtNum(c.qty, 2)} {unitLabel("m3")}</Td></Tr>)}
                  <tr className="bg-slate-50 font-semibold"><Td>Jami</Td><Td right className="whitespace-nowrap tabular">{fmtNum(d.concrete.reduce((n, c) => n + c.qty, 0), 2)} {unitLabel("m3")}</Td></tr>
                </tbody>
              </Table>
            )}
          </Section>
        )}
        <Section title={`Chiqimlar — ${d.rows.length} ta`}>
          {d.rows.length === 0 ? <Empty text="Bu davrda chiqim yo'q" /> : (
            <Table>
              <thead><tr><Th>Sana</Th><Th>Nomi</Th><Th right>Miqdor</Th>{isBru && <Th>Kimga</Th>}<Th>Qayerdan</Th><Th>Izoh</Th></tr></thead>
              <tbody>
                {d.rows.map((r) => {
                  const state = r.kind === "storno" ? "Bekor qilish" : r.kind === "return" ? "Qaytarish" : r.cancelled ? "Bekor qilingan" : null;
                  return (
                    <Tr key={r.id} className={cn(state && "text-slate-500")}>
                      <Td className="whitespace-nowrap">{r.createdAt ? opAt(r.date, r.createdAt, dateRu) : dateRu(r.date)}</Td>
                      <Td className="font-medium">{r.material}</Td>
                      <Td right className="whitespace-nowrap tabular">{fmtNum(r.qty, 3)} {unitShort(r.unit)}</Td>
                      {isBru && <Td>{r.to}</Td>}
                      <Td>{r.from}</Td>
                      <Td className="text-xs text-slate-500">{state && <Badge color={r.kind === "return" ? "slate" : "red"} dot={false}>{state}</Badge>} {r.note}</Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Section>
      </div>
    );
  }

  const d = await materialPlaces(tur, range);
  if (!d) notFound();
  const untracked = d.places.some((x) => !x.tracked);
  return (
    <div>
      <PageHeader back={{ href: sp.dan || sp.gacha ? `/dashboard?${new URLSearchParams(dates)}` : "/dashboard", label: "Bosh sahifa" }} title={`${d.label} — qayerda qancha`} subtitle={text} />
      {bar}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Davrda keldi" value={d.came.text} hint={`davr boshida skladda ${d.opening.text}${d.otherIn.zero ? "" : ` · boshqa kirim ${d.otherIn.text}`}`} icon={PackagePlus} tone="brand"
          href={pathAllowed("/stock", s.role, s.perms) ? `/stock?${new URLSearchParams({ tab: "moves", period: "custom", from: dates.dan, to: dates.gacha })}` : undefined} />
        <StatCard label="Joylarga berildi" value={d.issued.text} hint="BRU, brigada, xodim va boshqalar" icon={PackageMinus} />
        <StatCard label="Davr oxirida skladda" value={d.closing.text} icon={Warehouse} tone={d.closing.negative ? "danger" : "default"} />
      </div>
      <Section title="Kimda qancha" info={<><p>«Davr bo&apos;yicha» — davr boshidagi qoldiq va kelgani qayerga ketgani, jami shu ikkisiga teng.</p><p>«Hozir turibdi»: skladda — qoldiq, brigadada — berilgani minus ishlatgani, BRU&apos;da — berilgani minus sotilgan betonga retsept bo&apos;yicha ketgani.</p><p>Brigada skladdan olganidan ko&apos;p ishlatgan bo&apos;lsa, qolganini BRU&apos;dan tayyor beton qilib olgan: qoldig&apos;i 0, ortig&apos;i pastida yozilgan. U BRU qoldig&apos;idan ayirilmagan.{untracked && " «Sarfi yozilmaydi» belgisi bor joyda — jami berilgani, chunki u yerda qancha ishlatilgani tizimga kiritilmaydi."}</p></>}>
        {!d.found ? <Empty text="Skladda bunday xomashyo yo'q" /> : (
          <Table>
            <thead><tr><Th>Joy</Th><Th right>Davr bo&apos;yicha</Th><Th right>Hozir turibdi</Th><Th>Oxirgi berilgan</Th></tr></thead>
            <tbody>
              {d.places.map((x) => (
                <Tr key={x.key}>
                  <Td>
                    {x.kind === "sklad" ? <span className="font-medium"><PlateText text={x.name} /></span> : <Link href={href(x.key)} prefetch={false} className="font-medium text-blue-700 hover:underline"><PlateText text={x.name} /></Link>}
                    {" "}{x.bru ? x.bru.members.length > 1 && x.bru.members.map((b) => <span key={b.name} className="block text-xs text-slate-500">{b.name}: {b.text}</span>) : <Badge color={KIND[x.kind].color} dot={false}>{KIND[x.kind].label}</Badge>}
                  </Td>
                  <Td right className="tabular"><Qty v={x.period} dash={x.kind !== "sklad"} /></Td>
                  <Td right className="font-semibold tabular"><Qty v={x.now} />{!x.tracked && <span className="block text-xs font-normal text-slate-500">sarfi yozilmaydi</span>}
                    {x.bru && <span className="block text-xs font-normal text-slate-500">{x.bru.counted && <>sanaldi {x.bru.counted.text} ({dateRu(x.bru.counted.asOf)}), keyin </>}berildi {x.bru.given.text}, betonga ketdi {x.bru.used.text}</span>}
                    {x.bru && x.bru.noNorm.length > 0 && <span className="block text-xs font-normal text-slate-500">retseptda yo&apos;q: {x.bru.noNorm.join(", ")}</span>}
                    {x.over && <span className="block text-xs font-normal text-slate-500">skladdan olganidan {x.over.text} ko&apos;p ishlatgan</span>}</Td>
                  <Td className="whitespace-nowrap text-slate-500">{x.lastAt ? dateRu(x.lastAt) : "—"}</Td>
                </Tr>
              ))}
              {d.used.map((x) => (
                <Tr key={x.key}>
                  <Td>{x.drill ? <Link href={href(x.key)} prefetch={false} className="font-medium text-blue-700 hover:underline"><PlateText text={x.name} /></Link> : <span className="font-medium"><PlateText text={x.name} /></span>} <Badge color="slate" dot={false}>Ishlatilgan</Badge></Td>
                  <Td right className="tabular"><Qty v={x.qty} /></Td><Td right className="text-slate-400">—</Td><Td>—</Td>
                </Tr>
              ))}
              <tr className="bg-slate-50 font-semibold"><Td>Jami</Td><Td right className="tabular"><Qty v={d.total} /></Td><Td right className="tabular"><Qty v={d.nowAll} /></Td><Td /></tr>
            </tbody>
          </Table>
        )}
      </Section>
    </div>
  );
}
