-- CreateEnum
CREATE TYPE "CameraPlace" AS ENUM ('LOADING', 'GATE');

-- AlterTable
ALTER TABLE "Camera" ADD COLUMN     "bruId" TEXT,
ADD COLUMN     "place" "CameraPlace";

