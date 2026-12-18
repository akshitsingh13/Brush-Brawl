-- DropForeignKey
ALTER TABLE "Report" DROP CONSTRAINT "Report_room_id_fkey";

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "return_deadline_at" TIMESTAMP(3),
ADD COLUMN     "return_requested_by_guest_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Report" ALTER COLUMN "room_id" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;
