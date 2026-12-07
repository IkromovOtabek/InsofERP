-- AlterTable
ALTER TABLE "Brigade" ADD COLUMN     "equalSplit" BOOLEAN NOT NULL DEFAULT false;


-- BRU brigadalari: fond a'zolarga teng bo'linadi (foydalanuvchi qarori 2026-12-07)
UPDATE "Brigade" SET "equalSplit" = true WHERE "isBru" = true;
