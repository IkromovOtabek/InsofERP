-- AlterTable
ALTER TABLE "CompanySettings" ADD COLUMN     "crmLivePrices" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "crmLiveSubtitles" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "crmLiveTips" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "crmTaskStepMin" INTEGER NOT NULL DEFAULT 30;

