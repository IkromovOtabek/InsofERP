-- CreateTable
CREATE TABLE "RepairChat" (
    "chatId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepairChat_pkey" PRIMARY KEY ("chatId")
);

