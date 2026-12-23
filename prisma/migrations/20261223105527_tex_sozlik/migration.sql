-- CreateTable
CREATE TABLE "TechUnit" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "driverName" TEXT,
    "vehicleId" TEXT,
    "broken" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "brokenSince" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TechUnit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TechUnit_isActive_idx" ON "TechUnit"("isActive");

-- CreateIndex
CREATE INDEX "TechUnit_vehicleId_idx" ON "TechUnit"("vehicleId");

-- AddForeignKey
ALTER TABLE "TechUnit" ADD CONSTRAINT "TechUnit_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

