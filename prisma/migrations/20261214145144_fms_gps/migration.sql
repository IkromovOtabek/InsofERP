-- AlterTable
ALTER TABLE "CompanySettings" ADD COLUMN     "fmsInviteToken" TEXT;

-- CreateTable
CREATE TABLE "FmsAccount" (
    "id" TEXT NOT NULL,
    "personName" TEXT NOT NULL,
    "phone" TEXT,
    "apiKeyEnc" TEXT,
    "keyHash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabledAt" TIMESTAMP(3),

    CONSTRAINT "FmsAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FmsDevice" (
    "imei" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "plate" TEXT,
    "vehicleId" TEXT,
    "manualLink" BOOLEAN NOT NULL DEFAULT false,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "speedKmh" INTEGER,
    "angle" INTEGER,
    "fixAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FmsDevice_pkey" PRIMARY KEY ("imei")
);

-- CreateIndex
CREATE UNIQUE INDEX "FmsAccount_keyHash_key" ON "FmsAccount"("keyHash");

-- CreateIndex
CREATE INDEX "FmsDevice_accountId_idx" ON "FmsDevice"("accountId");

-- CreateIndex
CREATE INDEX "FmsDevice_vehicleId_idx" ON "FmsDevice"("vehicleId");

-- AddForeignKey
ALTER TABLE "FmsDevice" ADD CONSTRAINT "FmsDevice_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FmsAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FmsDevice" ADD CONSTRAINT "FmsDevice_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

