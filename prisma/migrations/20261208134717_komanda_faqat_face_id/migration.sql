-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "faceOnlySince" DATE;


-- AUP komandasi (tabel Excel'idagi «Ауп» varag'idan) — 2026-12-09 dan davomat faqat Face ID orqali (Otabek 2026-12-08)
UPDATE "Team" SET "faceOnlySince" = DATE '2026-12-09' WHERE lower(btrim(name)) IN ('ауп', 'aup');
