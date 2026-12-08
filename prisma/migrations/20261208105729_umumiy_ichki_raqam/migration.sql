-- DropIndex
DROP INDEX "User_pbxExt_key";

-- CreateTable
CREATE TABLE "CrmCallIntent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tail" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCallIntent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmCallIntent_tail_createdAt_idx" ON "CrmCallIntent"("tail", "createdAt");

-- CreateIndex
CREATE INDEX "User_pbxExt_idx" ON "User"("pbxExt");

