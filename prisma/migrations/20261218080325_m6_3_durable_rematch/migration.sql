-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "rematch_accepted_guest_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "rematch_expires_at" TIMESTAMP(3),
ADD COLUMN     "rematch_requested_by_guest_id" TEXT;
