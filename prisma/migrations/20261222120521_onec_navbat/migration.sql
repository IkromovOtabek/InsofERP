-- CreateEnum
CREATE TYPE "OneCSource" AS ENUM ('PAYMENT', 'CASH_TX');

-- CreateEnum
CREATE TYPE "OneCStatus" AS ENUM ('BLOCKED', 'READY', 'SENT', 'ERROR', 'SKIPPED');

-- CreateEnum
CREATE TYPE "OneCOp" AS ENUM ('CREATE', 'UPDATE', 'CANCEL');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "splitFromId" TEXT;

-- CreateTable
CREATE TABLE "OneCConfig" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "startDate" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OneCConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OneCMap" (
    "key" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "name" TEXT,
    "needParty" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OneCMap_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "OneCDoc" (
    "id" TEXT NOT NULL,
    "source" "OneCSource" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "status" "OneCStatus" NOT NULL,
    "op" "OneCOp" NOT NULL DEFAULT 'CREATE',
    "income" BOOLEAN NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "facts" JSONB NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "problems" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "factHash" TEXT NOT NULL,
    "sentHash" TEXT,
    "stateSig" TEXT NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "remoteRef" TEXT,
    "sentAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "skipReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OneCDoc_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OneCDoc_status_date_idx" ON "OneCDoc"("status", "date");

-- CreateIndex
CREATE UNIQUE INDEX "OneCDoc_source_sourceId_key" ON "OneCDoc"("source", "sourceId");

