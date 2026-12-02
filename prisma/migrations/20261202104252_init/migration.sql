-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('LOBBY', 'COUNTDOWN', 'ROUND_ACTIVE', 'EVALUATING', 'ROUND_RESULT', 'SUDDEN_DEATH', 'MATCH_COMPLETED', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "Difficulty" AS ENUM ('easy', 'medium', 'hard');

-- CreateEnum
CREATE TYPE "RoundStatus" AS ENUM ('PENDING', 'ACTIVE', 'ENDED');

-- CreateEnum
CREATE TYPE "EvaluationStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReportReason" AS ENUM ('harassment', 'inappropriate_content', 'spam', 'other');

-- CreateTable
CREATE TABLE "Guest" (
    "id" TEXT NOT NULL,
    "username" VARCHAR(16) NOT NULL,
    "avatar" VARCHAR(64) NOT NULL,
    "session_token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Guest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Room" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(6) NOT NULL,
    "host_id" TEXT NOT NULL,
    "status" "MatchStatus" NOT NULL DEFAULT 'LOBBY',
    "join_open" BOOLEAN NOT NULL DEFAULT true,
    "difficulty" "Difficulty" NOT NULL DEFAULT 'medium',
    "rounds" INTEGER NOT NULL DEFAULT 3,
    "round_duration_seconds" INTEGER NOT NULL DEFAULT 60,
    "last_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomMembership" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,
    "is_ready" BOOLEAN NOT NULL DEFAULT false,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMP(3),

    CONSTRAINT "RoomMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Match" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "status" "MatchStatus" NOT NULL DEFAULT 'LOBBY',
    "current_round_number" INTEGER NOT NULL DEFAULT 0,
    "player_one_guest_id" TEXT NOT NULL,
    "player_two_guest_id" TEXT NOT NULL,
    "player_one_score" INTEGER NOT NULL DEFAULT 0,
    "player_two_score" INTEGER NOT NULL DEFAULT 0,
    "winner_guest_id" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Match_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Round" (
    "id" TEXT NOT NULL,
    "match_id" TEXT NOT NULL,
    "round_number" INTEGER NOT NULL,
    "is_sudden_death" BOOLEAN NOT NULL DEFAULT false,
    "target_word" TEXT NOT NULL,
    "status" "RoundStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DrawingSubmission" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,
    "image_path" TEXT,
    "is_blank" BOOLEAN NOT NULL DEFAULT false,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DrawingSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Evaluation" (
    "id" TEXT NOT NULL,
    "submission_id" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "rubric_version" TEXT NOT NULL,
    "status" "EvaluationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "recognizability_score" INTEGER,
    "key_features_score" INTEGER,
    "relevance_score" INTEGER,
    "completeness_score" INTEGER,
    "total_score" INTEGER,
    "error_message" TEXT,
    "evaluated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Evaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "reporter_guest_id" TEXT NOT NULL,
    "reported_guest_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "reason" "ReportReason" NOT NULL,
    "reported_message_text" VARCHAR(200) NOT NULL,
    "context_json" JSONB NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Guest_session_token_hash_key" ON "Guest"("session_token_hash");

-- CreateIndex
CREATE INDEX "Room_code_idx" ON "Room"("code");

-- CreateIndex
CREATE INDEX "Room_last_activity_at_idx" ON "Room"("last_activity_at");

-- CreateIndex
CREATE UNIQUE INDEX "Room_active_code_key" ON "Room"("code") WHERE (closed_at IS NULL);

-- CreateIndex
CREATE INDEX "RoomMembership_room_id_idx" ON "RoomMembership"("room_id");

-- CreateIndex
CREATE UNIQUE INDEX "RoomMembership_room_id_guest_id_key" ON "RoomMembership"("room_id", "guest_id");

-- CreateIndex
CREATE INDEX "Match_room_id_created_at_idx" ON "Match"("room_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "Round_match_id_round_number_key" ON "Round"("match_id", "round_number");

-- CreateIndex
CREATE UNIQUE INDEX "DrawingSubmission_round_id_guest_id_key" ON "DrawingSubmission"("round_id", "guest_id");

-- CreateIndex
CREATE UNIQUE INDEX "Evaluation_submission_id_key" ON "Evaluation"("submission_id");

-- CreateIndex
CREATE INDEX "Report_expires_at_idx" ON "Report"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "Report_reporter_guest_id_message_id_key" ON "Report"("reporter_guest_id", "message_id");

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomMembership" ADD CONSTRAINT "RoomMembership_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomMembership" ADD CONSTRAINT "RoomMembership_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_player_one_guest_id_fkey" FOREIGN KEY ("player_one_guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_player_two_guest_id_fkey" FOREIGN KEY ("player_two_guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_winner_guest_id_fkey" FOREIGN KEY ("winner_guest_id") REFERENCES "Guest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Round" ADD CONSTRAINT "Round_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DrawingSubmission" ADD CONSTRAINT "DrawingSubmission_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "Round"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DrawingSubmission" ADD CONSTRAINT "DrawingSubmission_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "DrawingSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_reporter_guest_id_fkey" FOREIGN KEY ("reporter_guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_reported_guest_id_fkey" FOREIGN KEY ("reported_guest_id") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
