-- AlterEnum
ALTER TYPE "LedgerType" ADD VALUE 'DISCOUNT_TOPUP';

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "creditId" TEXT,
ADD COLUMN     "discountReason" TEXT,
ADD COLUMN     "discountXaf" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "inviteCode" TEXT,
ADD COLUMN     "invitedAt" TIMESTAMP(3),
ADD COLUMN     "invitedById" TEXT;

-- CreateTable
CREATE TABLE "RideCredit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountXaf" INTEGER NOT NULL,
    "inviteeId" TEXT,
    "usedTripId" TEXT,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RideCredit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RideCredit_inviteeId_key" ON "RideCredit"("inviteeId");

-- CreateIndex
CREATE UNIQUE INDEX "RideCredit_usedTripId_key" ON "RideCredit"("usedTripId");

-- CreateIndex
CREATE INDEX "RideCredit_userId_usedAt_idx" ON "RideCredit"("userId", "usedAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_inviteCode_key" ON "User"("inviteCode");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RideCredit" ADD CONSTRAINT "RideCredit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

