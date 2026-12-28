-- DropForeignKey
ALTER TABLE "Camera" DROP CONSTRAINT "Camera_siteId_fkey";

-- AlterTable
ALTER TABLE "Camera" ADD COLUMN     "removedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CameraAgent" ADD COLUMN     "publicKeyHash" TEXT;

-- AddForeignKey
ALTER TABLE "Camera" ADD CONSTRAINT "Camera_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "CameraSite"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

