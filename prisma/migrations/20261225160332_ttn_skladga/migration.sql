-- AlterTable
ALTER TABLE "LogisticsEntry" ADD COLUMN     "waybillId" TEXT;

-- AlterTable
ALTER TABLE "RealizationEntry" ADD COLUMN     "warehouseId" TEXT;

-- AlterTable
ALTER TABLE "Waybill" ADD COLUMN     "fromWarehouseId" TEXT,
ADD COLUMN     "toWarehouseId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "LogisticsEntry_waybillId_key" ON "LogisticsEntry"("waybillId");

