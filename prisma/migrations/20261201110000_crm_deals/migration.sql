-- CreateEnum
CREATE TYPE "CrmStageKind" AS ENUM ('UNSORTED', 'OPEN', 'WON', 'LOST');

-- AlterEnum
ALTER TYPE "CrmOptionKind" ADD VALUE 'LOSS_REASON';

-- AlterTable
ALTER TABLE "CrmNote" ADD COLUMN     "dealId" TEXT,
ADD COLUMN     "importKey" TEXT;

-- AlterTable
ALTER TABLE "CrmTask" ADD COLUMN     "dealId" TEXT,
ADD COLUMN     "importKey" TEXT;

-- CreateTable
CREATE TABLE "CrmPipeline" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "amoId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmPipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmStage" (
    "id" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CrmStageKind" NOT NULL DEFAULT 'OPEN',
    "color" TEXT NOT NULL DEFAULT 'slate',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "amoId" INTEGER,

    CONSTRAINT "CrmStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDeal" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "ownerId" TEXT,
    "productId" TEXT,
    "quantity" DECIMAL(18,3),
    "objectType" TEXT,
    "objectPlace" TEXT,
    "sourceId" TEXT,
    "lossReasonId" TEXT,
    "lossNote" TEXT,
    "note" TEXT,
    "utm" JSONB,
    "stageChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "amoId" INTEGER,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDeal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmPipeline_amoId_key" ON "CrmPipeline"("amoId");

-- CreateIndex
CREATE INDEX "CrmStage_pipelineId_sort_idx" ON "CrmStage"("pipelineId", "sort");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStage_pipelineId_amoId_key" ON "CrmStage"("pipelineId", "amoId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeal_amoId_key" ON "CrmDeal"("amoId");

-- CreateIndex
CREATE INDEX "CrmDeal_pipelineId_stageId_idx" ON "CrmDeal"("pipelineId", "stageId");

-- CreateIndex
CREATE INDEX "CrmDeal_customerId_idx" ON "CrmDeal"("customerId");

-- CreateIndex
CREATE INDEX "CrmDeal_ownerId_idx" ON "CrmDeal"("ownerId");

-- CreateIndex
CREATE INDEX "CrmDeal_closedAt_idx" ON "CrmDeal"("closedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmNote_importKey_key" ON "CrmNote"("importKey");

-- CreateIndex
CREATE INDEX "CrmNote_dealId_idx" ON "CrmNote"("dealId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTask_importKey_key" ON "CrmTask"("importKey");

-- CreateIndex
CREATE INDEX "CrmTask_dealId_idx" ON "CrmTask"("dealId");

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "CrmDeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNote" ADD CONSTRAINT "CrmNote_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "CrmDeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStage" ADD CONSTRAINT "CrmStage_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "CrmPipeline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "CrmPipeline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "CrmStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_productId_fkey" FOREIGN KEY ("productId") REFERENCES "CrmOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "CrmOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_lossReasonId_fkey" FOREIGN KEY ("lossReasonId") REFERENCES "CrmOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

