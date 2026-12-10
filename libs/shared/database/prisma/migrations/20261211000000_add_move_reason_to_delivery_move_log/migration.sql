-- CreateEnum
CREATE TYPE "MoveReason" AS ENUM ('VAN_BREAKDOWN', 'DRIVER_UNAVAILABLE', 'OVERLOAD', 'STOCK_SHORTAGE', 'ROUTE_REBALANCE', 'OTHER');

-- AlterTable (additive, all nullable — existing rows unaffected)
ALTER TABLE "DeliveryItemMoveLog" ADD COLUMN "reason" "MoveReason",
ADD COLUMN "note" TEXT,
ADD COLUMN "batchId" TEXT;

-- CreateIndex
CREATE INDEX "DeliveryItemMoveLog_batchId_idx" ON "DeliveryItemMoveLog"("batchId");

-- CreateIndex
CREATE INDEX "DeliveryItemMoveLog_vendorId_reason_movedAt_idx" ON "DeliveryItemMoveLog"("vendorId", "reason", "movedAt");
