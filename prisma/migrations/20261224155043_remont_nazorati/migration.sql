-- CreateEnum
CREATE TYPE "RepairStatus" AS ENUM ('PLANNED', 'IN_PROGRESS', 'REVIEW', 'DONE', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RepairOutcome" AS ENUM ('DONE', 'FAILED');

-- CreateTable
CREATE TABLE "RepairTask" (
    "id" TEXT NOT NULL,
    "no" SERIAL NOT NULL,
    "date" DATE NOT NULL,
    "line" TEXT,
    "equipment" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "status" "RepairStatus" NOT NULL DEFAULT 'PLANNED',
    "outcome" "RepairOutcome",
    "returnNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "tgChatId" TEXT,
    "tgMessageId" INTEGER,
    "cancelReason" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepairTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepairReport" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "outcome" "RepairOutcome" NOT NULL,
    "note" TEXT NOT NULL,
    "photos" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved" BOOLEAN,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decisionNote" TEXT,

    CONSTRAINT "RepairReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepairContact" (
    "employeeId" TEXT NOT NULL,
    "chatId" TEXT,
    "inviteKey" TEXT,
    "linkedAt" TIMESTAMP(3),

    CONSTRAINT "RepairContact_pkey" PRIMARY KEY ("employeeId")
);

-- CreateTable
CREATE TABLE "RepairDraft" (
    "chatId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "reportId" TEXT,
    "photos" TEXT[],
    "photoIds" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepairDraft_pkey" PRIMARY KEY ("chatId")
);

-- CreateTable
CREATE TABLE "RepairNotice" (
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepairNotice_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "RepairSettings" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "groupChatId" TEXT,
    "groupTitle" TEXT,
    "sheetId" TEXT,
    "sheetEmail" TEXT,
    "sheetKey" TEXT,
    "sheetSyncedAt" TIMESTAMP(3),
    "sheetError" TEXT,

    CONSTRAINT "RepairSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RepairTask_no_key" ON "RepairTask"("no");

-- CreateIndex
CREATE INDEX "RepairTask_date_status_idx" ON "RepairTask"("date", "status");

-- CreateIndex
CREATE INDEX "RepairTask_assigneeId_status_idx" ON "RepairTask"("assigneeId", "status");

-- CreateIndex
CREATE INDEX "RepairReport_taskId_idx" ON "RepairReport"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "RepairContact_chatId_key" ON "RepairContact"("chatId");

-- CreateIndex
CREATE UNIQUE INDEX "RepairContact_inviteKey_key" ON "RepairContact"("inviteKey");

-- AddForeignKey
ALTER TABLE "RepairTask" ADD CONSTRAINT "RepairTask_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairTask" ADD CONSTRAINT "RepairTask_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairTask" ADD CONSTRAINT "RepairTask_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairReport" ADD CONSTRAINT "RepairReport_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "RepairTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairReport" ADD CONSTRAINT "RepairReport_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairContact" ADD CONSTRAINT "RepairContact_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

