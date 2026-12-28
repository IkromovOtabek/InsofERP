-- AlterTable
ALTER TABLE "Camera" ADD COLUMN     "info" JSONB,
ADD COLUMN     "location" TEXT,
ADD COLUMN     "siteId" TEXT;

-- CreateTable
CREATE TABLE "CameraSite" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "userIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CameraSite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CameraEvent" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "cameraId" TEXT,
    "type" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CameraEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CameraSite_name_key" ON "CameraSite"("name");

-- CreateIndex
CREATE INDEX "CameraEvent_at_idx" ON "CameraEvent"("at");

-- CreateIndex
CREATE INDEX "CameraEvent_cameraId_at_idx" ON "CameraEvent"("cameraId", "at");

-- CreateIndex
CREATE INDEX "CameraEvent_agentId_type_endedAt_idx" ON "CameraEvent"("agentId", "type", "endedAt");

-- AddForeignKey
ALTER TABLE "CameraEvent" ADD CONSTRAINT "CameraEvent_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "CameraAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CameraEvent" ADD CONSTRAINT "CameraEvent_cameraId_fkey" FOREIGN KEY ("cameraId") REFERENCES "Camera"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Camera" ADD CONSTRAINT "Camera_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "CameraSite"("id") ON DELETE SET NULL ON UPDATE CASCADE;

