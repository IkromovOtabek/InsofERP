-- AlterTable
ALTER TABLE "PayrollLine" ADD COLUMN     "refuseReason" TEXT,
ADD COLUMN     "refusedAt" TIMESTAMP(3),
ADD COLUMN     "refusedById" TEXT;

