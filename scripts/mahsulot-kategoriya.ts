/**
 * Mahsulotni kategoriyaga (yuqori papkaga) o'tkazish — qo'lda berilgan ro'yxat bo'yicha (2026-12-26, Otabek tasdiqlagan).
 *
 *   ENV_FILE=… npx tsx scripts/mahsulot-kategoriya.ts "Mahsulot=Papka" …          (sinov: READ ONLY)
 *   ENV_FILE=… npx tsx scripts/mahsulot-kategoriya.ts "Mahsulot=Papka" … --yes    (yozish; oldin pg_dump!)
 *
 * Faqat `Product.groupId` o'zgaradi. Papka mavjud va yuqori darajada bo'lishi shart (yangisi ochilmaydi), mahsulot — faol va
 * yagona. Bittasi topilmasa hech narsa yozilmaydi.
 */
import { join } from "node:path";
import type * as DbMod from "@/lib/db";
import type * as AuditMod from "@/lib/audit";
import type * as EnvMod from "./env";

const ROOT = process.env.INSOF_ROOT || process.cwd();
const VIA = "mahsulot-kategoriya";
const yes = process.argv.includes("--yes");
const pairs = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => a.split("=").map((x) => x.trim()));

async function main() {
  if (!pairs.length || pairs.some((p) => p.length !== 2 || !p[0] || !p[1])) throw new Error('Ro\'yxat kerak: "Mahsulot=Papka"');
  const { loadEnv } = (await import(join(ROOT, "scripts/env"))) as typeof EnvMod;
  loadEnv();
  const { db } = (await import(join(ROOT, "src/lib/db"))) as typeof DbMod;
  const { audit } = (await import(join(ROOT, "src/lib/audit"))) as typeof AuditMod;

  await db.$transaction(async (tx) => {
    if (!yes) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const groups = await tx.productGroup.findMany({ select: { id: true, name: true, parentId: true } });
    const path = (id: string | null): string => { const g = groups.find((x) => x.id === id); return g ? (g.parentId ? `${path(g.parentId)} / ` : "") + g.name : "—"; };
    const director = await tx.user.findFirst({ where: { role: "DIRECTOR", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!director) throw new Error("Faol direktor topilmadi — audit kimga yozilishini bilmaymiz");
    const log: string[] = [];
    let n = 0;
    for (const [name, group] of pairs) {
      const hit = await tx.product.findMany({ where: { name, isActive: true }, select: { id: true, groupId: true } });
      const gs = groups.filter((g) => g.name === group && !g.parentId);
      if (hit.length !== 1 || gs.length !== 1) throw new Error(`«${name}» → «${group}»: karta ${hit.length} ta, papka ${gs.length} ta — aynan bittadan bo'lishi kerak`);
      const p = hit[0]!, groupId = gs[0]!.id;
      log.push(`  «${name}»: ${path(p.groupId)} → ${group}${p.groupId === groupId ? " (o'zi shu yerda)" : ""}`);
      if (p.groupId === groupId) continue;
      n++;
      if (!yes) continue;
      await tx.product.update({ where: { id: p.id }, data: { groupId } });
      await audit(tx, director.id, "UPDATE", "Product", p.id, { groupId: p.groupId }, { groupId, via: VIA });
    }
    console.log(`Kategoriya — ${yes ? "YOZILDI" : "sinov (faqat o'qish)"}: ${n} ta o'zgaradi\n${log.join("\n")}`);
  }, { timeout: 60_000, maxWait: 30_000 });
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
