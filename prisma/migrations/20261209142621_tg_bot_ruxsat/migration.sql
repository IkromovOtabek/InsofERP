-- AlterTable
ALTER TABLE "CompanySettings" ADD COLUMN     "tgBotAdminId" TEXT;

-- AlterTable
ALTER TABLE "TelegramAccount" ADD COLUMN     "allowedAt" TIMESTAMP(3),
ADD COLUMN     "allowedById" TEXT,
ADD COLUMN     "requestedAt" TIMESTAMP(3);

