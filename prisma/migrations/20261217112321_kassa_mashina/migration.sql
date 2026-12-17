-- AlterTable
ALTER TABLE "CashTransaction" ADD COLUMN     "vehicleId" TEXT;

-- CreateIndex
CREATE INDEX "CashTransaction_vehicleId_idx" ON "CashTransaction"("vehicleId");

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

