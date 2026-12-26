-- CreateTable
CREATE TABLE "BruStockCount" (
    "id" TEXT NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "materialId" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,

    CONSTRAINT "BruStockCount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BruStockCount_materialId_asOf_idx" ON "BruStockCount"("materialId", "asOf");

-- AddForeignKey
ALTER TABLE "BruStockCount" ADD CONSTRAINT "BruStockCount_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "Material"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BruStockCount" ADD CONSTRAINT "BruStockCount_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

