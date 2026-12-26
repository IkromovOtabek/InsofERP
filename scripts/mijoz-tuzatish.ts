/**
 * Mijozlar bo'yicha ma'lumotni ro'yxat asosida tuzatish (Otabek, 2026-12-26: takror kartalar va bog'lanmagan to'lovlar).
 * Ro'yxat — alohida JSON (aniq ID, nom va summalar; mijoz ma'lumoti bo'lgani uchun repoga qo'yilmaydi):
 *   moves  — boshqa mijoz kartasiga tushgan to'lovni egasiga ko'chirish
 *   merges — takror kartalarni bitta kartaga birlashtirish (`lib/customer-merge.ts`); `confirm` — zavod tasdig'i kerak, sukutda o'tkazib yuboriladi
 *   splits — umumiy karta realizatsiya qatorlarini telefon bo'yicha o'z kartasiga ajratish (karta bo'lmasa ochiladi)
 *   links  — bog'lanmagan «Savdo» to'lovini mijoz qarziga bog'lash (`lib/unlinked-payments.ts`)
 *
 *   ENV_FILE=… npx tsx scripts/mijoz-tuzatish.ts <royxat.json>                 reja (ulanish read-only)
 *   ... --yes --expect <amallar soni>                                          yozish (oldin pg_dump!)
 *   ... --hammasi                                                              `confirm` guruhlari ham
 *
 * Avval hammasi tekshiriladi: ID, nom yoki summa mos kelmasa hech narsa yozilmaydi. Har bosqichdan keyin jami sotuv, to'lov va qarz
 * solishtiriladi, farq chiqsa skript to'xtaydi. Bajarilgan amal ikkinchi marta yozilmaydi — uzilgan joydan qayta ishga tushirsa bo'ladi.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as EnvMod from "./env";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as MergeMod from "@/lib/customer-merge";
import type * as LinkMod from "@/lib/unlinked-payments";
import type * as BalMod from "@/lib/receivables";
import type * as PhoneMod from "@/lib/customer-phone";
import type * as LimitMod from "@/lib/credit-default";
import type * as EcoMod from "@/lib/eco/client";
import type * as EcoCustMod from "@/lib/eco/customers";

type Card = { id: string; name: string };
type NewCard = { id?: string; name: string };
type Plan = {
  moves: { id: string; amount: number; from: Card; to: Card }[];
  merges: { to: Card; from: Card[]; confirm?: boolean }[];
  splits: { from: Card; to: NewCard; rows: { id: string; ttn: string; sum: number }[] }[];
  links: { id: string; amount: number; who: string; to: NewCard }[];
};

const ROOT = process.env.INSOF_ROOT || process.cwd();
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? null; };
const mln = (n: number) => (n / 1e6).toFixed(3);
const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
const REASON = "Takror mijoz kartasi (ro'yxat bo'yicha tuzatish)";

async function main() {
  const yes = process.argv.includes("--yes"), all = process.argv.includes("--hammasi");
  const file = process.argv.slice(2).find((a) => a.endsWith(".json"));
  if (!file) throw new Error("Ro'yxat fayli (JSON) ko'rsatilmagan");
  const plan = JSON.parse(readFileSync(file, "utf8")) as Plan;
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  if (!yes) {
    const u = new URL(process.env.DATABASE_URL!);
    u.searchParams.set("options", "-c default_transaction_read_only=on");
    process.env.DATABASE_URL = u.toString();
  }
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit, auditMany } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;
  const { mergeCustomers, customerMergePreview } = (await import(join(ROOT, "src/lib/customer-merge"))) as typeof MergeMod;
  const { linkUnlinkedPayment, UNLINKED_WHERE } = (await import(join(ROOT, "src/lib/unlinked-payments"))) as typeof LinkMod;
  const { customerBalances } = (await import(join(ROOT, "src/lib/receivables"))) as typeof BalMod;
  const { phoneFields, phoneOwners, lockPhone } = (await import(join(ROOT, "src/lib/customer-phone"))) as typeof PhoneMod;
  const { defaultCreditLimit } = (await import(join(ROOT, "src/lib/credit-default"))) as typeof LimitMod;
  const { ecoEnabled } = (await import(join(ROOT, "src/lib/eco/client"))) as typeof EcoMod;
  const { syncCustomerLater } = (await import(join(ROOT, "src/lib/eco/customers"))) as typeof EcoCustMod;

  const bad: string[] = [];
  const admin = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new Error("Direktor foydalanuvchisi topilmadi");

  // ── Tekshiruv ──
  const groups = plan.merges.filter((m) => all || !m.confirm), held = plan.merges.filter((m) => !all && m.confirm);
  const sources = plan.merges.flatMap((m) => m.from);
  const mergedInto = new Map(plan.merges.flatMap((m) => m.from.map((s) => [s.id, m.to.id] as const)));
  if (new Set(sources.map((s) => s.id)).size !== sources.length || plan.merges.some((m) => mergedInto.has(m.to.id))) throw new Error("Ro'yxatda bitta karta ikki guruhda");
  const cards = new Map((await db.customer.findMany({ select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  /** Karta bormi va nomi ro'yxatdagidekmi; birlashib ketgan bo'lsa — hozirgi egasi */
  const now = (c: Card): string => {
    if (cards.has(c.id)) { if (cards.get(c.id) !== c.name) bad.push(`Karta nomi boshqa: ro'yxatda «${c.name}», bazada «${cards.get(c.id)}»`); return c.id; }
    const to = mergedInto.get(c.id);
    if (!to) bad.push(`Karta topilmadi: «${c.name}» (${c.id})`);
    return to ?? c.id;
  };
  /** Yangi (yoki shu skript avval ochgan) karta ID'si; hali yo'q bo'lsa null */
  const known = (c: NewCard): string | null => {
    if (c.id) return now({ id: c.id, name: c.name });
    const hit = [...cards].filter(([, n]) => n === c.name);
    if (hit.length > 1) bad.push(`«${c.name}» nomli karta bir nechta`);
    return hit[0]?.[0] ?? null;
  };

  const cash = new Map((await db.cashTransaction.findMany({
    where: { id: { in: [...plan.moves, ...plan.links].map((x) => x.id) } }, select: { id: true, amount: true, customerId: true, cancelledAt: true, counterparty: true },
  })).map((t) => [t.id, t]));
  const free = new Set((await db.cashTransaction.findMany({ where: { ...UNLINKED_WHERE, id: { in: plan.links.map((l) => l.id) } }, select: { id: true } })).map((t) => t.id));
  const cashOk = (id: string, amount: number, label: string) => {
    const t = cash.get(id);
    if (!t || t.cancelledAt || !same(Number(t.amount), amount)) { bad.push(`To'lov mos emas (topilmadi, bekor yoki summasi boshqa): ${label} ${mln(amount)}`); return null; }
    return t;
  };

  const moves = plan.moves.filter((m) => {
    const t = cashOk(m.id, m.amount, `${m.from.name} → ${m.to.name}`), from = now(m.from), to = now(m.to);
    if (!t || t.customerId === to) return false;
    if (t.customerId !== from) bad.push(`To'lov boshqa mijozda turibdi: ${m.from.name} ${mln(m.amount)}`);
    return true;
  });

  const merges: { to: Card; from: Card[] }[] = [];
  for (const g of groups) {
    now(g.to);
    const left: Card[] = [];
    for (const s of g.from) {
      if (!cards.has(s.id)) {
        const log = await db.auditLog.findFirst({ where: { entity: "Customer", entityId: s.id, action: "DELETE" }, select: { id: true } });
        if (!log) bad.push(`Karta topilmadi: «${s.name}» (${s.id})`);
        continue;
      }
      now(s);
      const p = await customerMergePreview(s.id, g.to.id);
      if (!p.ok) bad.push(`«${s.name}» → «${g.to.name}»: ${p.error}`);
      left.push(s);
    }
    if (left.length) merges.push({ to: g.to, from: left });
  }

  const splits: { from: string; to: NewCard; rows: Plan["splits"][number]["rows"] }[] = [];
  for (const s of plan.splits) {
    const from = now(s.from), to = known(s.to);
    if (!to) {
      const own = await phoneOwners(phoneFields(s.to.name, null).phone);
      if (own.length) bad.push(`«${s.to.name}» telefoni band: «${own[0].name}»`);
    }
    const have = new Map((await db.realizationEntry.findMany({ where: { id: { in: s.rows.map((r) => r.id) } } })).map((e) => [e.id, e]));
    if (await db.waybillLine.count({ where: { realizationEntryId: { in: s.rows.map((r) => r.id) } } })) bad.push(`«${s.to.name}»: qator yuk xatidan kelgan — yuk xatida tuzatiladi`);
    const left = s.rows.filter((r) => {
      const e = have.get(r.id);
      const sum = e ? Number(e.qty) * Number(e.price) + Number(e.delivery) + Number(e.vat) : NaN;
      if (!e || e.cancelledAt || e.ttn !== r.ttn || !same(sum, r.sum)) { bad.push(`Realizatsiya qatori mos emas: TTN ${r.ttn} (${s.to.name}), ro'yxatda ${mln(r.sum)}, bazada ${mln(sum)}`); return false; }
      if (to && e.customerId === to) return false;
      if (e.customerId !== from) bad.push(`TTN ${r.ttn} boshqa mijozda turibdi (${e.customerName})`);
      return true;
    });
    if (left.length) splits.push({ from, to: s.to, rows: left });
  }

  const links = plan.links.filter((l) => {
    const t = cashOk(l.id, l.amount, l.who), to = known(l.to);
    if (!to && !plan.splits.some((s) => s.to.name === l.to.name)) bad.push(`Karta topilmadi: «${l.to.name}»`);
    if (!t || (to && t.customerId === to)) return false;
    if (t.customerId || !free.has(l.id)) bad.push(`To'lov allaqachon boshqa mijozga bog'langan: ${l.who} ${mln(l.amount)}`);
    return true;
  });

  // ── Reja ──
  const totals = async () => {
    const m = await customerBalances({ includeInternal: true });
    let sold = 0, paid = 0;
    for (const b of m.values()) { sold += b.invoiced; paid += b.paid; }
    return { m, sold, paid, bal: (id: string) => m.get(id)?.balance ?? 0 };
  };
  const start = await totals();
  const nRows = splits.reduce((s, x) => s + x.rows.length, 0), nMerge = merges.reduce((s, x) => s + x.from.length, 0);
  const sumRows = (r: { sum: number }[]) => r.reduce((s, x) => s + x.sum, 0);
  const count = moves.length + nMerge + nRows + links.length;
  console.log(`Jami hozir (mln): sotuv ${mln(start.sold)} · to'lov ${mln(start.paid)} · qoldiq ${mln(start.sold - start.paid)} · karta ${cards.size}`);
  console.log(`\n1. To'lovni ko'chirish: ${moves.length}`);
  for (const m of moves) console.log(`   ${mln(m.amount)}  «${m.from.name}» → «${m.to.name}»`);
  console.log(`\n2. Birlashtirish: ${nMerge} karta → ${merges.length} mijoz`);
  for (const g of merges) console.log(`   «${g.to.name}» ← ${g.from.map((s) => `«${s.name}» ${mln(start.bal(s.id))}`).join(", ")}  = ${mln([g.to, ...g.from].reduce((s, c) => s + start.bal(c.id), 0))}`);
  for (const g of held) if (g.from.some((s) => cards.has(s.id))) console.log(`   ZAVOD TASDIG'I KUTILMOQDA: «${g.to.name}» ← ${g.from.map((s) => `«${s.name}»`).join(", ")}`);
  console.log(`\n3. Ajratish: ${nRows} qator, ${mln(splits.reduce((s, x) => s + sumRows(x.rows), 0))}`);
  for (const s of splits) console.log(`   ${mln(sumRows(s.rows))}  TTN ${[...new Set(s.rows.map((r) => r.ttn))].join(", ")} → «${s.to.name}»${known(s.to) ? "" : " (yangi karta)"}`);
  console.log(`\n4. Bog'lash: ${links.length} to'lov, ${mln(links.reduce((s, l) => s + l.amount, 0))}`);
  for (const l of links) console.log(`   ${mln(l.amount)}  ${l.who} → «${l.to.name}»`);
  console.log(`\nAmallar soni: ${count}`);
  if (bad.length) throw new Error(`Mos kelmagani bor, hech narsa yozilmadi:\n - ${[...new Set(bad)].join("\n - ")}`);
  if (!count) { console.log("Bajariladigan ish qolmagan."); return db.$disconnect(); }
  if (!yes) { console.log("Bu reja, hech narsa yozilmadi."); return db.$disconnect(); }
  if (Number(arg("expect")) !== count) throw new Error(`--expect ${arg("expect")} rejadagi ${count} bilan mos emas, hech narsa yozilmadi`);

  // ── Yozish ──
  let prev = start;
  /** Bosqichdan keyin jami: sotuv o'zgarmaydi, to'lov aynan `paid` ga oshadi */
  const check = async (step: string, paid = 0) => {
    const t = await totals();
    if (!same(t.sold, prev.sold) || !same(t.paid, prev.paid + paid)) {
      throw new Error(`${step}: jami mos kelmadi, to'xtatildi. Sotuv ${mln(prev.sold)} → ${mln(t.sold)}, to'lov ${mln(prev.paid)} → ${mln(t.paid)} (kutilgan +${mln(paid)}). Shu payt kimdir sotuv yoki to'lov kiritgan bo'lishi mumkin`);
    }
    prev = t;
    console.log(`   ✓ ${step}: jami mos`);
    return t;
  };

  if (moves.length) {
    await db.$transaction(async (tx) => {
      for (const m of moves) {
        const u = await tx.cashTransaction.updateMany({ where: { id: m.id, customerId: now(m.from), cancelledAt: null }, data: { customerId: now(m.to) } });
        if (u.count !== 1) throw new Error(`To'lov shu payt o'zgardi: ${m.from.name}`);
        await audit(tx, admin.id, "UPDATE", "CashTransaction", m.id, { customerId: now(m.from), customer: m.from.name }, { customerId: now(m.to), customer: m.to.name, via: "mijoz-tuzatish" });
      }
    });
    await check("To'lovni ko'chirish");
  }

  for (const g of merges) {
    const before = await totals();
    const want = [g.to, ...g.from].reduce((s, c) => s + before.bal(c.id), 0);
    for (const s of g.from) {
      const r = await mergeCustomers(s.id, g.to.id, REASON, admin.id);
      if (!r.ok) throw new Error(`«${s.name}» → «${g.to.name}»: ${r.error}`);
      console.log(`   ${r.note}`);
    }
    const got = (await totals()).bal(g.to.id);
    if (!same(got, want)) throw new Error(`«${g.to.name}»: qoldiq ${mln(got)}, kutilgan ${mln(want)} — to'xtatildi`);
  }
  if (merges.length) await check("Birlashtirish");

  const opened: string[] = [];
  if (splits.length) {
    await db.$transaction(async (tx) => {
      const limit = await defaultCreditLimit(tx);
      for (const s of splits) {
        let to = known(s.to);
        if (!to) {
          const ph = phoneFields(s.to.name, null);
          await lockPhone(tx, ph.phone);
          if ((await phoneOwners(ph.phone, null, tx)).length) throw new Error(`«${s.to.name}» telefoni band`);
          const c = await tx.customer.create({ data: { name: s.to.name, ...ph, creditLimit: limit } });
          await audit(tx, admin.id, "CREATE", "Customer", c.id, undefined, { ...c, via: "mijoz-tuzatish" });
          cards.set(c.id, c.name);
          opened.push(c.id);
          to = c.id;
        }
        const old = await tx.realizationEntry.findMany({ where: { id: { in: s.rows.map((r) => r.id) } }, select: { id: true, ttn: true, customerName: true } });
        // Nomi ham o'zgaradi: qator tahrirlansa mijoz nom bo'yicha qayta topiladi
        const u = await tx.realizationEntry.updateMany({ where: { id: { in: old.map((r) => r.id) }, customerId: s.from, cancelledAt: null }, data: { customerId: to, customerName: s.to.name } });
        if (u.count !== s.rows.length) throw new Error(`«${s.to.name}»: qatorlar shu payt o'zgardi`);
        await auditMany(tx, admin.id, "UPDATE", "RealizationEntry", old.map((r) => ({ id: r.id, before: { customerId: s.from, customerName: r.customerName }, after: { customerId: to, customerName: s.to.name, via: "mijoz-tuzatish" } })));
        // Hisob varag'idagi avtomatik izoh («Realizatsiya: <mijoz> · TTN …»)
        for (const r of old) {
          const tail = r.ttn ? ` · TTN ${r.ttn}` : "";
          await tx.logisticsEntry.updateMany({ where: { realizationEntryId: r.id, note: `Realizatsiya: ${r.customerName}${tail}` }, data: { note: `Realizatsiya: ${s.to.name}${tail}` } });
        }
      }
    }, { timeout: 60_000, maxWait: 15_000 });
    const was = prev, t = await check("Ajratish");
    for (const s of splits) {
      const id = known(s.to)!, plus = sumRows(splits.filter((x) => known(x.to) === id).flatMap((x) => x.rows));
      if (!same(t.bal(id), was.bal(id) + plus)) throw new Error(`«${s.to.name}»: qoldiq ${mln(t.bal(id))}, kutilgan ${mln(was.bal(id) + plus)}`);
    }
  }

  for (const l of links) {
    const r = await linkUnlinkedPayment(l.id, known(l.to)!, admin.id);
    if (r.error) throw new Error(`${l.who}: ${r.error}`);
  }
  const end = links.length ? await check("Bog'lash", links.reduce((s, l) => s + l.amount, 0)) : prev;

  console.log("\nTuzatilgan kartalar qoldig'i (mln):");
  const merged = new Set(merges.flatMap((g) => g.from.map((s) => s.id)));
  const last = (id: string) => (merged.has(id) ? mergedInto.get(id)! : id);
  const seen = new Set([...moves.flatMap((m) => [now(m.from), now(m.to)]), ...merges.map((g) => g.to.id), ...splits.flatMap((s) => [s.from, known(s.to)!]), ...links.map((l) => known(l.to)!)].map(last));
  for (const id of seen) console.log(`   ${mln(end.bal(id)).padStart(10)}  ${cards.get(id)}`);
  console.log(`\nJami (mln): sotuv ${mln(end.sold)} · to'lov ${mln(end.paid)} · qoldiq ${mln(end.sold - end.paid)} · karta ${await db.customer.count()}`);
  if (ecoEnabled()) {
    opened.forEach((id) => syncCustomerLater(id));
    console.log("Ilova (ECO) bilan sinxronlash kutilmoqda…");
    await new Promise((r) => setTimeout(r, 25_000));
  }
  console.log("Yozildi.");
  await db.$disconnect();
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(/INSOF_PERIOD_CLOSED/.test(m) ? `Yozuv yopilgan oyga tegishli. Avval oyni ochish kerak.\n${m.slice(-200)}` : m);
  process.exit(1);
});
