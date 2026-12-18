import {
  revealedDrawingArtifactParamsSchema,
  revealedDrawingArtifactResponseSchema,
  roundRevealParamsSchema,
  roundRevealPayloadSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type MatchStatus,
  type RevealedDrawingArtifactResponse,
  type RoundRevealPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type {
  Difficulty,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  defaultEvaluationService,
  type EvaluateRoundSubmissionsOutcome,
  type EvaluationConcurrencyLimiter,
  type EvaluationPrismaClient,
  type EvaluationService,
} from '../ai-judge/evaluation.service.js';
import type {
  DrawingJudge,
  JudgeEvaluationRequest,
} from '../ai-judge/judge.contract.js';
import { authorizeRoomMember } from '../rooms/room.authorization.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  lockRoomForUpdate,
} from '../rooms/room.helpers.js';
import {
  defaultMatchResultService,
  type ApplyRoundResultOutcome,
  type MatchResultDeps,
  type MatchResultPrismaClient,
  type MatchResultService,
} from './matchResult.service.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
} from './matchTimer.service.js';
import {
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from './submissionArtifact.store.js';

const POST_REVEAL_ALLOWED_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set([
  'EVALUATING',
  'ROUND_RESULT',
  'SUDDEN_DEATH',
  'MATCH_COMPLETED',
]);

export type MatchRevealPrismaClient = Pick<
  PrismaClient,
  | 'room'
  | 'roomMembership'
  | 'match'
  | 'round'
  | 'drawingSubmission'
  | '$transaction'
>;

export interface EvaluationHandoffSubmission {
  readonly submissionId: string;
  readonly guestId: string;
  readonly isBlank: boolean;
  readonly imagePath: string | null;
  readonly submittedAt: Date;
}

/**
 * Clean M5 AI evaluation handoff boundary emitted only after both submissions
 * are secured, verified, and simultaneously revealed via `round:reveal`.
 */
export interface EvaluationHandoffContext {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly targetWord: string;
  readonly difficulty: Difficulty;
  readonly revealedAt: Date;
  readonly submissions: readonly [
    EvaluationHandoffSubmission,
    EvaluationHandoffSubmission,
  ];
  readonly artifactStore: SubmissionArtifactStore;
}

export interface MatchRevealDeps {
  prisma?: MatchRevealPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  matchTimerService?: MatchTimerService;
  artifactStore?: SubmissionArtifactStore;
  drawingJudge?: DrawingJudge;
  evaluationService?: EvaluationService;
  matchResultService?: MatchResultService;
  onRoundResultApplied?: MatchResultDeps['onRoundResultApplied'];
  enableAutomaticRetries?: boolean;
  sleep?: (ms: number) => Promise<void>;
  onRevealCompleted?: (
    context: EvaluationHandoffContext,
  ) => void | Promise<void>;
}

/**
 * Projects the match-layer reveal handoff onto the narrower,
 * provider-independent `JudgeEvaluationRequest` contract.
 */
export function toJudgeEvaluationRequest(
  context: EvaluationHandoffContext,
): JudgeEvaluationRequest {
  const [first, second] = context.submissions;
  return {
    roomId: context.roomId,
    matchId: context.matchId,
    roundId: context.roundId,
    targetWord: context.targetWord,
    difficulty: context.difficulty,
    submissions: [
      {
        submissionId: first.submissionId,
        guestId: first.guestId,
        isBlank: first.isBlank,
        imagePath: first.imagePath,
      },
      {
        submissionId: second.submissionId,
        guestId: second.guestId,
        isBlank: second.isBlank,
        imagePath: second.imagePath,
      },
    ],
  };
}

export interface EvaluateRevealedRoundOutcome {
  readonly evaluationOutcome: EvaluateRoundSubmissionsOutcome;
  readonly appliedResult: ApplyRoundResultOutcome | null;
}

/**
 * Coordinates durable per-submission evaluation through `EvaluationService`,
 * reconstructs persisted `SUCCEEDED` scores from PostgreSQL, and forwards the
 * validated round result to `MatchResultService.applyEvaluatedResult` only
 * when both players' evaluations have succeeded.
 */
async function emitPublicEvaluationStatus(
  evaluationService: EvaluationService,
  params: {
    readonly roomId: string;
    readonly matchId: string;
    readonly roundId: string;
  },
  deps: {
    readonly prisma?: EvaluationPrismaClient;
    readonly io?: MatchResultDeps['io'];
    readonly now?: () => Date;
  },
): Promise<void> {
  if (!deps.io) {
    return;
  }
  const statusPayload = await evaluationService.getPublicRoundEvaluationStatus(
    params,
    { prisma: deps.prisma, now: deps.now },
  );
  if (statusPayload) {
    deps.io
      .to(roomChannel(params.roomId))
      .emit(SOCKET_EVENTS.EVALUATION_STATUS, statusPayload);
  }
}

export async function evaluateRevealedRoundWithJudge(
  context: EvaluationHandoffContext,
  deps: MatchResultDeps & {
    readonly drawingJudge: DrawingJudge;
    readonly evaluationService?: EvaluationService;
    readonly matchResultService?: MatchResultService;
    readonly leaseDurationMs?: number;
    readonly concurrencyLimiter?: EvaluationConcurrencyLimiter;
    readonly enableAutomaticRetries?: boolean;
    readonly sleep?: (ms: number) => Promise<void>;
  },
): Promise<EvaluateRevealedRoundOutcome> {
  const {
    drawingJudge,
    evaluationService,
    matchResultService,
    leaseDurationMs,
    concurrencyLimiter,
    enableAutomaticRetries,
    sleep,
    ...resultDeps
  } = deps;
  const resolvedEvaluationService =
    evaluationService ?? defaultEvaluationService;
  const evaluationPrisma = deps.prisma as EvaluationPrismaClient | undefined;

  await emitPublicEvaluationStatus(
    resolvedEvaluationService,
    {
      roomId: context.roomId,
      matchId: context.matchId,
      roundId: context.roundId,
    },
    { prisma: evaluationPrisma, io: deps.io, now: deps.now },
  );

  const evaluationOutcome =
    await resolvedEvaluationService.evaluateRoundSubmissions(
      toJudgeEvaluationRequest(context),
      {
        prisma: evaluationPrisma,
        now: deps.now,
        drawingJudge,
        leaseDurationMs,
        concurrencyLimiter,
        enableAutomaticRetries,
        sleep,
      },
    );

  const readyResultInput =
    await resolvedEvaluationService.readRoundResultInputIfReady(
      {
        roomId: context.roomId,
        matchId: context.matchId,
        roundId: context.roundId,
      },
      { prisma: evaluationPrisma },
    );

  if (!readyResultInput) {
    await emitPublicEvaluationStatus(
      resolvedEvaluationService,
      {
        roomId: context.roomId,
        matchId: context.matchId,
        roundId: context.roundId,
      },
      { prisma: evaluationPrisma, io: deps.io, now: deps.now },
    );
    return {
      evaluationOutcome,
      appliedResult: null,
    };
  }

  const resolvedResultService = matchResultService ?? defaultMatchResultService;
  const appliedResult = await resolvedResultService.applyEvaluatedResult(
    readyResultInput,
    resultDeps,
  );
  return {
    evaluationOutcome,
    appliedResult,
  };
}

export interface RevealRoundResult {
  readonly reveal: RoundRevealPayload;
  readonly alreadyRevealed: boolean;
}

/**
 * Builds a validated `RoundRevealPayload` from persisted round & submission records.
 */
function buildRevealPayloadFromRound(params: {
  roomId: string;
  round: {
    id: string;
    matchId: string;
    roundNumber: number;
    isSuddenDeath: boolean;
    targetWord: string;
    revealedAt: Date | null;
    match: {
      playerOneGuestId: string;
      playerTwoGuestId: string;
    };
    submissions: ReadonlyArray<{
      id: string;
      guestId: string;
      isBlank: boolean;
      submittedAt: Date;
    }>;
  };
  revealedAtFallback: Date;
}): RoundRevealPayload | null {
  const { round } = params;
  const p1Sub = round.submissions.find(
    (s) => s.guestId === round.match.playerOneGuestId,
  );
  const p2Sub = round.submissions.find(
    (s) => s.guestId === round.match.playerTwoGuestId,
  );
  if (!p1Sub || !p2Sub || round.submissions.length !== 2) {
    return null;
  }

  return roundRevealPayloadSchema.parse({
    roomId: params.roomId,
    matchId: round.matchId,
    roundId: round.id,
    roundNumber: round.roundNumber,
    isSuddenDeath: round.isSuddenDeath,
    targetWord: round.targetWord,
    revealedAt: (round.revealedAt ?? params.revealedAtFallback).toISOString(),
    drawings: [p1Sub, p2Sub].map((sub) => ({
      guestId: sub.guestId,
      submissionId: sub.id,
      isBlank: sub.isBlank,
      artifactRef: sub.isBlank ? null : sub.id,
      submittedAt: sub.submittedAt.toISOString(),
    })),
  });
}

/**
 * Orchestrates simultaneous round drawing reveal (`round:reveal`), authorized
 * private artifact retrieval, and the M5 evaluation handoff boundary.
 */
export class MatchRevealService {
  private readonly revealedRounds = new Map<string, RoundRevealPayload>();
  private readonly roundIdsByRoom = new Map<string, Set<string>>();
  private isShuttingDown = false;

  private trackRoomRound(roomId: string, roundId: string): void {
    let set = this.roundIdsByRoom.get(roomId);
    if (!set) {
      set = new Set<string>();
      this.roundIdsByRoom.set(roomId, set);
    }
    set.add(roundId);
  }

  hasRevealedRound(roundId: string): boolean {
    return this.revealedRounds.has(roundId);
  }

  getCachedRevealForRoom(
    roomId: string,
    roundId: string,
  ): RoundRevealPayload | null {
    const cached = this.revealedRounds.get(roundId);
    if (!cached || cached.roomId !== roomId) {
      return null;
    }
    return cached;
  }

  clearRoom(roomId: string): void {
    const rounds = this.roundIdsByRoom.get(roomId);
    if (rounds) {
      for (const roundId of rounds) {
        this.revealedRounds.delete(roundId);
      }
      this.roundIdsByRoom.delete(roomId);
    }
  }

  shutdown(): void {
    this.isShuttingDown = true;
    this.revealedRounds.clear();
    this.roundIdsByRoom.clear();
  }

  /**
   * Verifies both secured submissions and artifacts, emits `round:reveal`
   * exactly once per round, and invokes the M5 `onRevealCompleted` handoff.
   */
  async revealRound(
    params: {
      readonly roomId: string;
      readonly matchId: string;
      readonly roundId: string;
    },
    deps: MatchRevealDeps = {},
  ): Promise<RevealRoundResult | null> {
    const parsed = roundRevealParamsSchema.parse({
      roomId: params.roomId,
      roundId: params.roundId,
    });
    const prisma = deps.prisma ?? getPrismaClient();
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const artifactStore = deps.artifactStore ?? defaultSubmissionArtifactStore;
    const now = deps.now ? deps.now() : new Date();

    let handoffToNotify: EvaluationHandoffContext | null = null;

    const result = await matchTimerService.runWithRoomLock(
      parsed.roomId,
      async () => {
        if (this.isShuttingDown) {
          return null;
        }

        const existingReveal = this.revealedRounds.get(parsed.roundId);
        if (existingReveal) {
          return {
            reveal: existingReveal,
            alreadyRevealed: true,
          };
        }

        const validated = await prisma.$transaction(async (tx) => {
          await lockRoomForUpdate(tx, parsed.roomId);

          const txRoom = await tx.room.findUnique({
            where: { id: parsed.roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (!txRoom || txRoom.closedAt !== null) {
            throw new AppError(404, 'NOT_FOUND', 'Room not found.');
          }
          if (txRoom.status !== 'EVALUATING') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot reveal drawings when room is in state ${txRoom.status}.`,
            );
          }

          const txRound = await tx.round.findUnique({
            where: { id: parsed.roundId },
            include: {
              match: true,
              submissions: true,
            },
          });
          if (
            !txRound ||
            txRound.matchId !== params.matchId ||
            txRound.match.roomId !== parsed.roomId
          ) {
            throw new AppError(
              404,
              'NOT_FOUND',
              'Round not found for this room and match.',
            );
          }

          if (txRound.match.status !== 'EVALUATING') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot reveal drawings when match is in state ${txRound.match.status}.`,
            );
          }
          if (txRound.status !== 'ENDED') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot reveal drawings before round has ended (${txRound.status}).`,
            );
          }

          const p1Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerOneGuestId,
          );
          const p2Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerTwoGuestId,
          );
          if (!p1Sub || !p2Sub || txRound.submissions.length !== 2) {
            throw new AppError(
              409,
              'CONFLICT',
              'Both player submissions must be secured before reveal.',
            );
          }

          if (txRound.revealedAt != null) {
            const persistedReveal = buildRevealPayloadFromRound({
              roomId: parsed.roomId,
              round: txRound,
              revealedAtFallback: txRound.revealedAt,
            });
            return {
              alreadyRevealed: true as const,
              persistedReveal,
              difficulty: txRoom.difficulty,
              round: txRound,
              p1Sub,
              p2Sub,
            };
          }

          return {
            alreadyRevealed: false as const,
            persistedReveal: null,
            difficulty: txRoom.difficulty,
            round: txRound,
            p1Sub,
            p2Sub,
          };
        });

        if (validated.alreadyRevealed && validated.persistedReveal) {
          this.trackRoomRound(parsed.roomId, parsed.roundId);
          this.revealedRounds.set(parsed.roundId, validated.persistedReveal);
          return {
            reveal: validated.persistedReveal,
            alreadyRevealed: true,
          };
        }

        const orderedSubs = [validated.p1Sub, validated.p2Sub] as const;

        // Verify both artifacts exist and are readable BEFORE emitting reveal
        for (const sub of orderedSubs) {
          if (sub.isBlank) {
            continue;
          }
          if (!sub.imagePath) {
            throw new AppError(
              409,
              'CONFLICT',
              'Submitted drawing artifact is unavailable.',
            );
          }
          const artifact = await artifactStore.getArtifact(sub.imagePath);
          if (
            !artifact ||
            artifact.roomId !== parsed.roomId ||
            artifact.roundId !== parsed.roundId ||
            artifact.guestId !== sub.guestId
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              'Submitted drawing artifact is missing or unreadable.',
            );
          }
        }

        if (this.isShuttingDown) {
          return null;
        }

        const cachedAfterVerify = this.revealedRounds.get(parsed.roundId);
        if (cachedAfterVerify) {
          return {
            reveal: cachedAfterVerify,
            alreadyRevealed: true,
          };
        }

        const revealPayload = roundRevealPayloadSchema.parse({
          roomId: parsed.roomId,
          matchId: validated.round.matchId,
          roundId: validated.round.id,
          roundNumber: validated.round.roundNumber,
          isSuddenDeath: validated.round.isSuddenDeath,
          targetWord: validated.round.targetWord,
          revealedAt: now.toISOString(),
          drawings: orderedSubs.map((sub) => ({
            guestId: sub.guestId,
            submissionId: sub.id,
            isBlank: sub.isBlank,
            artifactRef: sub.isBlank ? null : sub.id,
            submittedAt: sub.submittedAt.toISOString(),
          })),
        });

        // Persist revealedAt atomically; if another process won the race, skip re-emission.
        const updatedReveal = await prisma.round.updateMany({
          where: {
            id: validated.round.id,
            revealedAt: null,
          },
          data: {
            revealedAt: now,
          },
        });
        if (updatedReveal.count === 0) {
          this.trackRoomRound(parsed.roomId, parsed.roundId);
          this.revealedRounds.set(parsed.roundId, revealPayload);
          return {
            reveal: revealPayload,
            alreadyRevealed: true,
          };
        }

        this.trackRoomRound(parsed.roomId, parsed.roundId);
        this.revealedRounds.set(parsed.roundId, revealPayload);

        if (deps.io) {
          deps.io
            .to(roomChannel(parsed.roomId))
            .emit(SOCKET_EVENTS.ROUND_REVEAL, revealPayload);
        }

        handoffToNotify = {
          roomId: parsed.roomId,
          matchId: validated.round.matchId,
          roundId: validated.round.id,
          roundNumber: validated.round.roundNumber,
          isSuddenDeath: validated.round.isSuddenDeath,
          targetWord: validated.round.targetWord,
          difficulty: validated.difficulty,
          revealedAt: now,
          submissions: [
            {
              submissionId: orderedSubs[0].id,
              guestId: orderedSubs[0].guestId,
              isBlank: orderedSubs[0].isBlank,
              imagePath: orderedSubs[0].imagePath,
              submittedAt: orderedSubs[0].submittedAt,
            },
            {
              submissionId: orderedSubs[1].id,
              guestId: orderedSubs[1].guestId,
              isBlank: orderedSubs[1].isBlank,
              imagePath: orderedSubs[1].imagePath,
              submittedAt: orderedSubs[1].submittedAt,
            },
          ],
          artifactStore,
        };

        return {
          reveal: revealPayload,
          alreadyRevealed: false,
        };
      },
    );

    if (handoffToNotify) {
      if (deps.onRevealCompleted) {
        await deps.onRevealCompleted(handoffToNotify);
      } else if (deps.drawingJudge) {
        await evaluateRevealedRoundWithJudge(handoffToNotify, {
          prisma: deps.prisma as MatchResultPrismaClient | undefined,
          io: deps.io,
          now: deps.now,
          matchTimerService: deps.matchTimerService,
          drawingJudge: deps.drawingJudge,
          evaluationService: deps.evaluationService,
          matchResultService: deps.matchResultService,
          onRoundResultApplied: deps.onRoundResultApplied,
          enableAutomaticRetries: deps.enableAutomaticRetries ?? true,
          sleep: deps.sleep,
        });
      }
    }

    return result;
  }

  /**
   * Returns the revealed state for an authorized room participant on reconnect,
   * or null if the round has not been revealed yet.
   */
  async getRevealedState(
    guest: GuestIdentity,
    rawRoomId: string,
    rawRoundId: string,
    deps: Pick<MatchRevealDeps, 'prisma'> = {},
  ): Promise<RoundRevealPayload | null> {
    const { roomId, roundId } = roundRevealParamsSchema.parse({
      roomId: rawRoomId,
      roundId: rawRoundId,
    });
    const prisma = deps.prisma ?? getPrismaClient();

    await authorizeRoomMember(prisma, guest, roomId);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        match: true,
        submissions: true,
      },
    });
    if (!round || round.match.roomId !== roomId) {
      throw new AppError(404, 'NOT_FOUND', 'Round not found for this room.');
    }

    const isParticipant =
      round.match.playerOneGuestId === guest.guestId ||
      round.match.playerTwoGuestId === guest.guestId;
    if (!isParticipant) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only match participants may access round reveal state.',
      );
    }

    if (
      round.status !== 'ENDED' ||
      !POST_REVEAL_ALLOWED_MATCH_STATUSES.has(round.match.status as MatchStatus)
    ) {
      return null;
    }

    const cached = this.getCachedRevealForRoom(roomId, roundId);
    if (cached) {
      return cached;
    }
    if (round.revealedAt == null) {
      return null;
    }

    const reconstructed = buildRevealPayloadFromRound({
      roomId,
      round,
      revealedAtFallback: round.revealedAt,
    });
    if (reconstructed) {
      this.trackRoomRound(roomId, roundId);
      this.revealedRounds.set(roundId, reconstructed);
    }
    return reconstructed;
  }

  /**
   * Retrieves a revealed drawing artifact for an authorized room participant.
   * Never trusts client-supplied storage paths or exposes artifacts before reveal.
   */
  async getRevealedArtifact(
    guest: GuestIdentity,
    rawRoomId: string,
    rawRoundId: string,
    rawSubmissionId: string,
    deps: Pick<MatchRevealDeps, 'prisma' | 'artifactStore'> = {},
  ): Promise<RevealedDrawingArtifactResponse> {
    const { roomId, roundId, submissionId } =
      revealedDrawingArtifactParamsSchema.parse({
        roomId: rawRoomId,
        roundId: rawRoundId,
        submissionId: rawSubmissionId,
      });
    const prisma = deps.prisma ?? getPrismaClient();
    const artifactStore = deps.artifactStore ?? defaultSubmissionArtifactStore;

    await authorizeRoomMember(prisma, guest, roomId);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        match: true,
        submissions: true,
      },
    });
    if (!round || round.match.roomId !== roomId) {
      throw new AppError(404, 'NOT_FOUND', 'Round not found for this room.');
    }

    const isParticipant =
      round.match.playerOneGuestId === guest.guestId ||
      round.match.playerTwoGuestId === guest.guestId;
    if (!isParticipant) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only match participants may retrieve revealed drawings.',
      );
    }

    if (
      round.status !== 'ENDED' ||
      !POST_REVEAL_ALLOWED_MATCH_STATUSES.has(
        round.match.status as MatchStatus,
      ) ||
      (round.revealedAt == null && !this.revealedRounds.has(roundId))
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Drawings cannot be retrieved before reveal.',
      );
    }

    const submission = round.submissions.find((s) => s.id === submissionId);
    if (!submission) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Submission not found for this round.',
      );
    }

    if (submission.isBlank) {
      return revealedDrawingArtifactResponseSchema.parse({
        roomId,
        roundId,
        submissionId: submission.id,
        guestId: submission.guestId,
        isBlank: true,
        operations: [],
      });
    }

    if (!submission.imagePath) {
      throw new AppError(409, 'CONFLICT', 'Drawing artifact is unavailable.');
    }

    const artifact = await artifactStore.getArtifact(submission.imagePath);
    if (
      !artifact ||
      artifact.roomId !== roomId ||
      artifact.roundId !== roundId ||
      artifact.guestId !== submission.guestId
    ) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Drawing artifact could not be found.',
      );
    }

    return revealedDrawingArtifactResponseSchema.parse({
      roomId,
      roundId,
      submissionId: submission.id,
      guestId: submission.guestId,
      isBlank: false,
      operations: artifact.operations,
    });
  }
}

export const defaultMatchRevealService = new MatchRevealService();
