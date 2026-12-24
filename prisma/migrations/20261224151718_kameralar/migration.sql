-- CreateTable
CREATE TABLE "CameraAgent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" TEXT,
    "platform" TEXT,
    "recorders" JSONB,
    "lastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabledAt" TIMESTAMP(3),

    CONSTRAINT "CameraAgent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Camera" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "name" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Camera_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CameraAgent_keyHash_key" ON "CameraAgent"("keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "Camera_agentId_ref_key" ON "Camera"("agentId", "ref");

-- AddForeignKey
ALTER TABLE "Camera" ADD CONSTRAINT "Camera_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "CameraAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

