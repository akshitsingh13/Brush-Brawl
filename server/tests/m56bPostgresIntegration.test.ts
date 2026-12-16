import { randomUUID } from 'node:crypto';
import type { DrawingOperation } from '@draw-battle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectPrisma, getPrismaClient } from '../dist/database/prisma.js';
import {
  buildSubmissionArtifactPath,
  PostgresSubmissionArtifactStore,
} from '../dist/modules/match/submissionArtifact.store.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || '';
const hasTestDatabaseUrl = testDatabaseUrl.length > 0;

function assertSafeTestDatabase(): string {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to run PostgreSQL integration tests when NODE_ENV=production.',
    );
  }
  const configuredAppDb = process.env.DATABASE_URL?.trim();
  const configuredDirectDb = process.env.DIRECT_URL?.trim();
  if (
    (configuredAppDb && testDatabaseUrl === configuredAppDb) ||
    (configuredDirectDb && testDatabaseUrl === configuredDirectDb)
  ) {
    throw new Error(
      'Refusing to run PostgreSQL integration tests against DATABASE_URL or DIRECT_URL; configure an isolated TEST_DATABASE_URL.',
    );
  }
  return testDatabaseUrl;
}

const SAMPLE_OP: DrawingOperation = {
  sequence: 1,
  type: 'stroke',
  tool: 'brush',
  color: '#1F2937',
  size: 8,
  opacity: 1,
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.7, y: 0.8 },
  ],
};

describe.skipIf(!hasTestDatabaseUrl)(
  'M5.6B Real PostgreSQL Integration',
  () => {
    afterAll(async () => {
      await disconnectPrisma();
    });

    it('persists non-blank JSONB artifacts, blank submissions, and cascades cleanup on room deletion', async () => {
      const dbUrl = assertSafeTestDatabase();
      const prisma = getPrismaClient(dbUrl);
      const suffix = randomUUID().slice(0, 8);
      const guest1Id = `pg_g1_${suffix}`;
      const guest2Id = `pg_g2_${suffix}`;
      const roomCode = `PG${suffix.slice(0, 4).toUpperCase()}`.replace(
        /[01IO]/g,
        '2',
      );

      let roomId: string | null = null;
      try {
        await prisma.guest.createMany({
          data: [
            {
              id: guest1Id,
              username: `P1_${suffix}`.slice(0, 16),
              avatar: 'brush',
              sessionTokenHash: `hash1_${suffix}`,
            },
            {
              id: guest2Id,
              username: `P2_${suffix}`.slice(0, 16),
              avatar: 'pencil',
              sessionTokenHash: `hash2_${suffix}`,
            },
          ],
        });

        const room = await prisma.room.create({
          data: {
            code: roomCode,
            hostId: guest1Id,
            status: 'EVALUATING',
          },
        });
        roomId = room.id;

        const match = await prisma.match.create({
          data: {
            roomId: room.id,
            status: 'EVALUATING',
            currentRoundNumber: 1,
            playerOneGuestId: guest1Id,
            playerTwoGuestId: guest2Id,
          },
        });

        const now = new Date();
        const round = await prisma.round.create({
          data: {
            matchId: match.id,
            roundNumber: 1,
            isSuddenDeath: false,
            targetWord: 'house',
            status: 'ENDED',
            startedAt: now,
            endsAt: now,
            endedAt: now,
            revealedAt: now,
          },
        });

        const nonBlankPath = buildSubmissionArtifactPath(
          room.id,
          round.id,
          guest1Id,
        );
        const subNonBlank = await prisma.drawingSubmission.create({
          data: {
            roundId: round.id,
            guestId: guest1Id,
            imagePath: nonBlankPath,
            operationsJson: [SAMPLE_OP],
            isBlank: false,
          },
        });
        const subBlank = await prisma.drawingSubmission.create({
          data: {
            roundId: round.id,
            guestId: guest2Id,
            imagePath: null,
            isBlank: true,
          },
        });

        const store = new PostgresSubmissionArtifactStore(prisma);
        const restored = await store.getArtifact(nonBlankPath);
        expect(restored).not.toBeNull();
        expect(restored!.operations).toEqual([SAMPLE_OP]);
        expect(restored!.roomId).toBe(room.id);
        expect(restored!.matchId).toBe(match.id);

        const blankRecord = await prisma.drawingSubmission.findUnique({
          where: { id: subBlank.id },
        });
        expect(blankRecord?.isBlank).toBe(true);
        expect(blankRecord?.operationsJson).toBeNull();
        expect(
          await store.getArtifact(
            buildSubmissionArtifactPath(room.id, round.id, guest2Id),
          ),
        ).toBeNull();

        // Deleting Room must cascade-delete Match, Round, and DrawingSubmissions
        await prisma.room.delete({ where: { id: room.id } });
        roomId = null;

        expect(
          await prisma.match.findUnique({ where: { id: match.id } }),
        ).toBeNull();
        expect(
          await prisma.round.findUnique({ where: { id: round.id } }),
        ).toBeNull();
        expect(
          await prisma.drawingSubmission.findUnique({
            where: { id: subNonBlank.id },
          }),
        ).toBeNull();
        expect(
          await prisma.drawingSubmission.findUnique({
            where: { id: subBlank.id },
          }),
        ).toBeNull();
      } finally {
        if (roomId) {
          await prisma.room.delete({ where: { id: roomId } }).catch(() => {});
        }
        await prisma.guest
          .deleteMany({ where: { id: { in: [guest1Id, guest2Id] } } })
          .catch(() => {});
      }
    });
  },
);
