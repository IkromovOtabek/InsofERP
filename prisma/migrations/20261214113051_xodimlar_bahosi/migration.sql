-- CreateTable
CREATE TABLE "StaffRating" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "userId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "formula" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "byAi" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffRating_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StaffRating_userId_day_idx" ON "StaffRating"("userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "StaffRating_day_userId_key" ON "StaffRating"("day", "userId");

-- CreateIndex
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "StaffRating" ADD CONSTRAINT "StaffRating_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

