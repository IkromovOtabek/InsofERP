/**
 * Mijozga (sotuv) deb yozilgan TTN'larni skladlararo ko'chirishga aylantirish (2026-12-25: Gisht Zavod mijoz emas, ikkinchi sklad).
 *
 *   ENV_FILE=… npx tsx scripts/ttn-mijoz-skladga.ts "<mijoz nomi>" "<sklad nomi>"          (sinov, bekor qilinadi)
 *   ENV_FILE=… npx tsx scripts/ttn-mijoz-skladga.ts "<mijoz nomi>" "<sklad nomi>" --yes    (yozish; oldin pg_dump!)
 *
 * Har yozilgan TTN uchun, bitta tranzaksiyada:
 *  · Hisob varag'i qatori realizatsiyadan uzilib yuk xatiga ulanadi — haydovchi, km va haq o'zgarmaydi; dostavka kirimi olinadi
 *    (o'z skladimizga olib borish uchun hech kim to'lamaydi);
 *  · realizatsiya qatorlari o'chadi, skladdan chiqimi qaytadi; o'rniga AYNAN o'sha omborlardan `TRANSFER` yoziladi.
 *  · Sotuvda skladdan chiqmagan qator (ro'yxatda kartasi yo'q «Brak…» yoki sverkagacha yozilgan) ko'chirilmaydi — TTN'da yozuv
 *    bo'lib qoladi va hisobotda alohida ko'rsatiladi.
 * Shuning uchun manba skladning har brigada qoldig'i o'zgarmaydi, qabul skladiga TTN'dagi miqdor qo'shiladi. Shu ikkisidan biri
 * yoki haydovchi haqi jami buzilsa — hech narsa yozilmaydi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as LockMod from "@/lib/stock-lock";
import type * as LogMod from "@/lib/realization-log";
import type * as TransferMod from "@/lib/waybill-transfer";
import type * as FinMod from "@/lib/logistics-finance";
import type * as RzMod from "@/lib/realization-stock";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "ttn-mijoz-skladga";
const argv = process.argv.slice(2);
const yes = argv.includes("--yes");
const [customerName, warehouseName] = argv.filter((a) => !a.startsWith("--"));
class DryRun extends Error {}
const r3 = (n: number) => Math.round(n * 1000) / 1000;

async function main() {
  if (!customerName || !warehouseName) throw new Error('Kerak: "<mijoz nomi>" "<sklad nomi>"');
  const load = async <T>(p: string) => (await import(join(ROOT, p))) as T;
  (await load<typeof EnvMod>("scripts/env")).loadEnv();
  const { db } = await load<typeof DbMod>("src/lib/db");
  const { audit } = await load<typeof AuditMod>("src/lib/audit");
  const { lockStock } = await load<typeof LockMod>("src/lib/stock-lock");
  const { removeEntriesTx } = await load<typeof LogMod>("src/lib/realization-log");
  const { transferLines, writeTransferTx } = await load<typeof TransferMod>("src/lib/waybill-transfer");
  const { syncEntryRevenueTx } = await load<typeof FinMod>("src/lib/logistics-finance");
  const { RZ_STOCK_REF } = await load<typeof RzMod>("src/lib/realization-stock");

  const director = await db.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!director) throw new Error("Faol direktor topilmadi — audit kimga yozilishini bilmaymiz");
  const userId = director.id;
  const customers = await db.customer.findMany({ where: { name: customerName }, select: { id: true, name: true } });
  if (customers.length !== 1) throw new Error(`Mijoz «${customerName}»: ${customers.length} ta topildi — aniq bitta bo'lsin`);
  const to = await db.warehouse.findFirst({ where: { name: warehouseName, isActive: true }, select: { id: true, name: true } });
  if (!to) throw new Error(`Faol sklad «${warehouseName}» topilmadi`);
  const main = await db.warehouse.findFirst({ where: { isDefault: true, isActive: true }, select: { id: true } });
  if (!main || main.id === to.id) throw new Error("Asosiy sklad belgilanmagan yoki qabul skladining o'zi");
  const log: string[] = [];
  let paperQty = 0;

  try {
    await db.$transaction(async (tx) => {
      await lockStock(tx);
      const entries = await tx.realizationEntry.findMany({ where: { customerId: customers[0]!.id, cancelledAt: null } });
      const byId = new Map(entries.map((e) => [e.id, e]));
      const waybills = await tx.waybill.findMany({ where: { status: "POSTED", toWarehouseId: null, lines: { some: { realizationEntryId: { in: [...byId.keys()] } } } }, include: { lines: { orderBy: { pos: "asc" } } }, orderBy: [{ date: "asc" }, { no: "asc" }] });
      const covered = new Set(waybills.flatMap((w) => w.lines.map((l) => l.realizationEntryId)));
      const loose = entries.filter((e) => !covered.has(e.id));
      if (loose.length) throw new Error(`TTN'siz sotuv qatorlari bor (${loose.length} ta) — avval ularni ko'rib chiqing: ${loose.map((e) => `${e.productName} ${Number(e.qty)}`).join("; ")}`);
      if (!waybills.length) throw new Error("O'tkaziladigan TTN yo'q");

      const balances = async () => {
        const g = await tx.stockMove.groupBy({ by: ["warehouseId", "productId", "ownerBrigadeId"], where: { productId: { not: null } }, _sum: { qty: true } });
        return new Map(g.map((x) => [`${x.warehouseId}|${x.productId}|${x.ownerBrigadeId ?? ""}`, r3(Number(x._sum.qty ?? 0))]));
      };
      const paySum = async () => {
        const a = await tx.logisticsEntry.aggregate({ where: { cancelledAt: null }, _sum: { payAmount: true, km: true }, _count: true });
        return `${a._count} qator, haq ${Number(a._sum.payAmount ?? 0)}, km ${Number(a._sum.km ?? 0)}`;
      };
      const before = await balances(), payBefore = await paySum();
      const moved = new Map<string, number>();
      let revenue = 0, sales = 0;

      for (const w of waybills) {
        const ids = w.lines.map((l) => l.realizationEntryId);
        if (ids.some((id) => !id || !byId.has(id))) throw new Error(`TTN №${w.no}: qatorlarning hammasi shu mijozniki emas`);
        const rz = ids.map((id) => byId.get(id!)!);
        // Sotuv qaysi omborlardan chiqqan bo'lsa, ko'chirish ham o'shalardan
        const g = (await tx.stockMove.groupBy({ by: ["refId", "warehouseId", "productId", "ownerBrigadeId"], where: { refType: RZ_STOCK_REF, refId: { in: ids as string[] } }, _sum: { qty: true } }))
          .map((x) => ({ refId: x.refId!, warehouseId: x.warehouseId, productId: x.productId!, owner: x.ownerBrigadeId, qty: r3(-Number(x._sum.qty ?? 0)) })).filter((x) => x.qty !== 0);
        const inStock = new Set(g.map((x) => x.refId));
        const kept = w.lines.map((l, n) => ({ l, e: rz[n]! })).filter((x) => inStock.has(x.e.id));
        const paper = w.lines.filter((_, n) => !inStock.has(rz[n]!.id));
        const lines = await transferLines(kept.map(({ l }) => ({ productName: l.productName, qty: Number(l.qty) })));
        for (const [n, l] of lines.entries()) if (l.productId !== kept[n]!.e.productId || l.qty !== r3(Number(kept[n]!.e.qty))) throw new Error(`TTN №${w.no}: sotuv qatori bilan mos emas (${l.name} ${l.qty} ↔ ${kept[n]!.e.productName} ${Number(kept[n]!.e.qty)})`);
        const whs = [...new Set(g.map((x) => x.warehouseId))];
        if (whs.length > 1 || whs[0] === to.id || g.some((x) => x.qty < 0)) throw new Error(`TTN №${w.no}: sotuv chiqimi bitta manba skladdan emas`);
        for (const l of lines) {
          const need = r3(lines.filter((x) => x.productId === l.productId).reduce((s, x) => s + x.qty, 0)), got = r3(g.filter((x) => x.productId === l.productId).reduce((s, x) => s + x.qty, 0));
          if (need !== got) throw new Error(`TTN №${w.no}: ${l.name} — TTN'da ${need}, skladdan chiqqani ${got}`);
        }
        const from = await tx.warehouse.findUniqueOrThrow({ where: { id: whs[0] ?? main.id }, select: { id: true, name: true } });

        const les = await tx.logisticsEntry.findMany({ where: { realizationEntryId: { in: ids as string[] }, cancelledAt: null } });
        if (les.length > 1) throw new Error(`TTN №${w.no}: Hisob varag'ida ${les.length} ta qator — bittasi bo'lsin`);
        const le = les[0];
        if (le) {
          const data = { realizationEntryId: null, waybillId: w.id, revenue: null, revenueType: null, note: `Sklad: ${to.name} · TTN ${w.no}` };
          await tx.logisticsEntry.update({ where: { id: le.id }, data });
          await audit(tx, userId, "UPDATE", "LogisticsEntry", le.id, le, { ...data, via: VIA });
          await syncEntryRevenueTx(tx, le.id, userId);
          revenue += Number(le.revenue ?? 0);
        }
        sales += rz.reduce((s, e) => s + Number(e.qty) * Number(e.price) + Number(e.delivery) + Number(e.vat), 0);
        await removeEntriesTx(tx, ids as string[], `TTN №${w.no} — sotuv emas, «${to.name}» skladiga ko'chirish`, userId);
        await tx.waybillLine.updateMany({ where: { waybillId: w.id }, data: { realizationEntryId: null, price: 0 } });
        const data = { fromWarehouseId: from.id, toWarehouseId: to.id, customerName: to.name, refName: null, orderId: null, delivery: 0 };
        await tx.waybill.update({ where: { id: w.id }, data });
        await audit(tx, userId, "UPDATE", "Waybill", w.id, w, { ...data, removedEntries: ids, via: VIA });
        await writeTransferTx(tx, { id: w.id, no: w.no, date: w.date, from, to }, lines, userId, g);
        for (const l of lines) moved.set(l.productId, r3((moved.get(l.productId) ?? 0) + l.qty));
        paperQty = r3(paperQty + paper.reduce((x, l) => x + Number(l.qty), 0));
        log.push(`  TTN №${w.no}: ${lines.map((l) => `${l.name} ${l.qty}`).join("; ") || "ko'chadigan yuk yo'q"}${paper.length ? ` [faqat qog'ozda: ${paper.map((l) => `${l.productName} ${Number(l.qty)}`).join("; ")}]` : ""} · ${from.name} → ${to.name}${le ? ` · haq ${Number(le.payAmount ?? 0)}` : " · Hisob varag'i qatori yo'q"}`);
      }

      const after = await balances(), payAfter = await paySum();
      for (const k of new Set([...before.keys(), ...after.keys()])) {
        const [wh, pid, owner] = k.split("|");
        const want = r3((before.get(k) ?? 0) + (wh === to.id && !owner ? moved.get(pid!) ?? 0 : 0));
        if ((after.get(k) ?? 0) !== want) throw new Error(`Qoldiq mos emas (${k}): kutilgan ${want}, chiqdi ${after.get(k) ?? 0} — hech narsa yozilmadi`);
      }
      if (payAfter !== payBefore) throw new Error(`Haydovchi haqi o'zgarib qoldi — hech narsa yozilmadi\n  oldin: ${payBefore}\n  keyin: ${payAfter}`);
      const names = new Map((await tx.product.findMany({ where: { id: { in: [...moved.keys()] } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
      log.push(`  «${to.name}» ga kirdi — ${r3([...moved.values()].reduce((s, x) => s + x, 0))} dona: ${[...moved].map(([id, q]) => `${names.get(id)} ${q}`).join("; ")}`);
      if (paperQty) log.push(`  Skladga kirmadi (sotuvda ham skladdan chiqmagan, TTN'da yozuv qoladi): ${paperQty} dona`);
      log.push(`  Sotuvdan chiqdi: ${entries.length} qator, ${Math.round(sales)} so'm (QQS bilan); logistika kirimidan chiqdi: ${revenue} so'm`);
      log.push(`  Manba sklad qoldig'i o'zgarmadi. Hisob varag'i: ${payAfter}`);
      if (!yes) throw new DryRun();
    }, { timeout: 180_000, maxWait: 30_000 });
  } catch (e) { if (!(e instanceof DryRun)) throw e; }
  console.log(`\n${yes ? "YOZILDI" : "Sinov — bekor qilindi"}\n${log.join("\n")}\n`);
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
