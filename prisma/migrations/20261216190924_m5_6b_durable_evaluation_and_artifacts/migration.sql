-- AlterTable
ALTER TABLE "DrawingSubmission" ADD COLUMN     "operations_json" JSONB;

-- AlterTable
ALTER TABLE "Evaluation" ADD COLUMN     "attempt_token" VARCHAR(64),
ADD COLUMN     "failure_category" VARCHAR(64),
ADD COLUMN     "is_retryable" BOOLEAN,
ADD COLUMN     "last_attempt_at" TIMESTAMP(3),
ADD COLUMN     "lease_expires_at" TIMESTAMP(3),
ADD COLUMN     "manual_retry_batches_used" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "processing_started_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Round" ADD COLUMN     "revealed_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Evaluation_status_lease_expires_at_idx" ON "Evaluation"("status", "lease_expires_at");
