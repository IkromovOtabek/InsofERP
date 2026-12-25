-- AlterTable
ALTER TABLE "Camera" ADD COLUMN     "alertedAt" TIMESTAMP(3),
ADD COLUMN     "wasOnline" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CameraAgent" ADD COLUMN     "alertedAt" TIMESTAMP(3);

