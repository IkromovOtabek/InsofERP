-- CreateEnum
CREATE TYPE "WaybillStatus" AS ENUM ('DRAFT', 'POSTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Waybill" (
    "id" TEXT NOT NULL,
    "no" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "status" "WaybillStatus" NOT NULL DEFAULT 'DRAFT',
    "orderId" TEXT,
    "customerName" TEXT NOT NULL,
    "refName" TEXT,
    "loadPlace" TEXT,
    "destination" TEXT,
    "vehicle" TEXT,
    "driverId" TEXT,
    "driverName" TEXT,
    "payGroup" TEXT NOT NULL,
    "seller" TEXT,
    "note" TEXT,
    "clientToken" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "postedAt" TIMESTAMP(3),
    "postedById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,

    CONSTRAINT "Waybill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaybillLine" (
    "id" TEXT NOT NULL,
    "waybillId" TEXT NOT NULL,
    "pos" INTEGER NOT NULL,
    "productName" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "price" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "note" TEXT,
    "realizationEntryId" TEXT,

    CONSTRAINT "WaybillLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Waybill_clientToken_key" ON "Waybill"("clientToken");

-- CreateIndex
CREATE INDEX "Waybill_date_idx" ON "Waybill"("date");

-- CreateIndex
CREATE INDEX "Waybill_no_idx" ON "Waybill"("no");

-- CreateIndex
CREATE INDEX "Waybill_orderId_idx" ON "Waybill"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "WaybillLine_realizationEntryId_key" ON "WaybillLine"("realizationEntryId");

-- CreateIndex
CREATE INDEX "WaybillLine_waybillId_idx" ON "WaybillLine"("waybillId");

-- AddForeignKey
ALTER TABLE "WaybillLine" ADD CONSTRAINT "WaybillLine_waybillId_fkey" FOREIGN KEY ("waybillId") REFERENCES "Waybill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

