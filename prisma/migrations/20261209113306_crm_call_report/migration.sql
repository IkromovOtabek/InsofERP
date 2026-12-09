-- AlterTable
ALTER TABLE "CompanySettings" ADD COLUMN     "crmAiReport" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "crmAiReportDay" TEXT,
ADD COLUMN     "crmAiReportHour" INTEGER NOT NULL DEFAULT 19;

