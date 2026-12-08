-- AlterTable
ALTER TABLE "AdvanceLine" ADD COLUMN     "refuseReason" TEXT,
ADD COLUMN     "refusedAt" TIMESTAMP(3),
ADD COLUMN     "refusedById" TEXT;

