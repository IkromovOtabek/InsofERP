-- CreateEnum
CREATE TYPE "DataIssueStatus" AS ENUM ('OPEN', 'IGNORED', 'RESOLVED');

-- CreateTable
CREATE TABLE "DataIssue" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "href" TEXT NOT NULL,
    "hrefB" TEXT,
    "diffs" JSONB NOT NULL,
    "hash" TEXT NOT NULL,
    "docDate" TIMESTAMP(3) NOT NULL,
    "status" "DataIssueStatus" NOT NULL DEFAULT 'OPEN',
    "assigneeId" TEXT,
    "assigneeRole" "Role" NOT NULL,
    "answer" TEXT,
    "answeredById" TEXT,
    "answeredAt" TIMESTAMP(3),
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "DataIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataIssueRun" (
    "id" TEXT NOT NULL,
    "day" TIMESTAMP(3),
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rules" TEXT[],
    "found" INTEGER NOT NULL DEFAULT 0,
    "opened" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "DataIssueRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DataIssue_key_key" ON "DataIssue"("key");

-- CreateIndex
CREATE INDEX "DataIssue_status_assigneeId_idx" ON "DataIssue"("status", "assigneeId");

-- CreateIndex
CREATE INDEX "DataIssue_rule_status_idx" ON "DataIssue"("rule", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DataIssueRun_day_key" ON "DataIssueRun"("day");

-- CreateIndex
CREATE INDEX "DataIssueRun_ranAt_idx" ON "DataIssueRun"("ranAt");

-- AddForeignKey
ALTER TABLE "DataIssue" ADD CONSTRAINT "DataIssue_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataIssue" ADD CONSTRAINT "DataIssue_answeredById_fkey" FOREIGN KEY ("answeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

