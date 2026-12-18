-- AlterTable
ALTER TABLE "Brigade" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "BruSalesShare" (
    "month" TEXT NOT NULL,
    "throughDay" INTEGER NOT NULL,
    "loadPlace" TEXT NOT NULL,
    "brigadeId" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "BruSalesShare_pkey" PRIMARY KEY ("month","brigadeId")
);

-- CreateIndex
CREATE INDEX "BruSalesShare_brigadeId_idx" ON "BruSalesShare"("brigadeId");

-- AddForeignKey
ALTER TABLE "BruSalesShare" ADD CONSTRAINT "BruSalesShare_brigadeId_fkey" FOREIGN KEY ("brigadeId") REFERENCES "Brigade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
