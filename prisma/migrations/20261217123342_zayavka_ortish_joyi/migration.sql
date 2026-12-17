-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "loadBrigadeId" TEXT;

-- CreateIndex
CREATE INDEX "OrderItem_loadBrigadeId_idx" ON "OrderItem"("loadBrigadeId");

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_loadBrigadeId_fkey" FOREIGN KEY ("loadBrigadeId") REFERENCES "Brigade"("id") ON DELETE SET NULL ON UPDATE CASCADE;

