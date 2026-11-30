-- AlterEnum
ALTER TYPE "LedgerType" ADD VALUE 'BONUS';

-- CreateTable
CREATE TABLE "DriverBonus" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
    "rides" INTEGER NOT NULL,
    "amountXaf" INTEGER NOT NULL,
    "ledgerEntryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriverBonus_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DriverBonus_ledgerEntryId_key" ON "DriverBonus"("ledgerEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "DriverBonus_driverId_weekStart_rides_key" ON "DriverBonus"("driverId", "weekStart", "rides");

-- AddForeignKey
ALTER TABLE "DriverBonus" ADD CONSTRAINT "DriverBonus_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

