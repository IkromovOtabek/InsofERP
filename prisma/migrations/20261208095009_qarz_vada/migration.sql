-- AlterTable
ALTER TABLE "PlannedFlow" ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "supplierId" TEXT;

-- CreateIndex
CREATE INDEX "PlannedFlow_customerId_idx" ON "PlannedFlow"("customerId");

-- CreateIndex
CREATE INDEX "PlannedFlow_supplierId_idx" ON "PlannedFlow"("supplierId");

-- AddForeignKey
ALTER TABLE "PlannedFlow" ADD CONSTRAINT "PlannedFlow_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedFlow" ADD CONSTRAINT "PlannedFlow_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

