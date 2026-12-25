-- AlterTable
ALTER TABLE "RepairTask" ADD COLUMN     "extra" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "createdById" DROP NOT NULL;

