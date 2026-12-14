-- CreateEnum
CREATE TYPE "OrderRestAction" AS ENUM ('SHIFT', 'AUTO_SHIFT', 'MOVE', 'CANCEL');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "autoCarryRest" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OrderRestLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "action" "OrderRestAction" NOT NULL,
    "restText" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "fromDate" TIMESTAMP(3),
    "toDate" TIMESTAMP(3),
    "targetOrderId" TEXT,
    "reason" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderRestLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderRestLog_orderId_idx" ON "OrderRestLog"("orderId");

-- CreateIndex
CREATE INDEX "OrderRestLog_targetOrderId_idx" ON "OrderRestLog"("targetOrderId");

-- CreateIndex
CREATE INDEX "OrderRestLog_createdAt_idx" ON "OrderRestLog"("createdAt");

-- AddForeignKey
ALTER TABLE "OrderRestLog" ADD CONSTRAINT "OrderRestLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRestLog" ADD CONSTRAINT "OrderRestLog_targetOrderId_fkey" FOREIGN KEY ("targetOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

