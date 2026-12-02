-- DropIndex
DROP INDEX "ActivityLog_at_idx";

-- AlterTable
ALTER TABLE "ActivityLog" ADD COLUMN "deviceId" TEXT;

-- CreateIndex
CREATE INDEX "ActivityLog_deviceId_id_idx" ON "ActivityLog"("deviceId", "id");
