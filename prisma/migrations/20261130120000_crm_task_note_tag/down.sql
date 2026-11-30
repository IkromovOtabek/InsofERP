DROP TABLE IF EXISTS "CrmClientTag";
DROP TABLE IF EXISTS "CrmNote";
DROP TABLE IF EXISTS "CrmTask";
ALTER TABLE "Customer" DROP COLUMN IF EXISTS "crmBlockReason", DROP COLUMN IF EXISTS "crmBlockedAt", DROP COLUMN IF EXISTS "crmBlockedById";
-- Enum qiymati (TAG) qoladi
