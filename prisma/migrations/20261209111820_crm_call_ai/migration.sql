-- AlterTable
ALTER TABLE "CompanySettings" ADD COLUMN     "crmAiEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "crmAiFrom" TIMESTAMP(3),
ADD COLUMN     "crmAiMinTalkSec" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "crmAiTelegram" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "CrmCall" ADD COLUMN     "aiAt" TIMESTAMP(3),
ADD COLUMN     "aiError" TEXT,
ADD COLUMN     "aiResult" JSONB,
ADD COLUMN     "aiStatus" TEXT,
ADD COLUMN     "aiTaskId" TEXT,
ADD COLUMN     "aiTries" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "transcript" TEXT;

-- CreateIndex
CREATE INDEX "CrmCall_aiStatus_idx" ON "CrmCall"("aiStatus");

