import {
  gameCountdownPayloadSchema,
  matchRecoveryResponseSchema,
  matchResultPayloadSchema,
  roomIdParamsSchema,
  roundResultPayloadSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type MatchRecoveryResponse,
  type MatchResultPayload,
  type MatchStatus,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import { authorizeRoomMember } from '../rooms/room.authorization.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  emitRoomUpdated,
  lockRoomForUpdate,
  mapRoomToState,
} from '../rooms/room.helpers.js';
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
} from '../rooms/roomLifecycle.manager.js';
import {
  COUNTDOWN_DURATION_MS,
  defaultMatchCountdownService,
  type CountdownCompletedContext,
  type MatchCountdownService,
} from './matchCountdown.service.js';
import {
  defaultMatchProgressionService,
  type MatchProgressionService,
} from './matchProgression.service.js';
import {
  defaultMatchRematchService,
  type MatchRematchService,
  type RematchPrismaClient,
} from './matchRematch.service.js';
import {
  defaultMatchReturnService,
  type MatchReturnPrismaClient,
  type MatchReturnService,
} from './matchReturn.service.js';
import {
  defaultEvaluationService,
  type EvaluationPrismaClient,
  type EvaluationService,
} from '../ai-judge/evaluation.service.js';
import type { DrawingJudge } from '../ai-judge/judge.contract.js';
import {
  defaultMatchResultService,
  type MatchResultDeps,
  type MatchResultPrismaClient,
  type MatchResultService,
} from './matchResult.service.js';
import {
  defaultMatchRevealService,
  evaluateRevealedRoundWithJudge,
  type EvaluationHandoffContext,
  type MatchRevealPrismaClient,
  type MatchRevealService,
} from './matchReveal.service.js';
import {
  forfeitMatch,
  interruptMatch,
  type MatchMachineState,
} from './matchStateMachine.js';
import {
  defaultMatchSubmissionService,
  type MatchSubmissionService,
} from './matchSubmission.service.js';
import {
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from './submissionArtifact.store.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
  type RoundExpiredContext,
} from './matchTimer.service.js';

const ACTIVE_MATCH_STATUSES: ReadonlyArray<MatchStatus> = [
  'COUNTDOWN',
  'ROUND_ACTIVE',
  'EVALUATING',
  'ROUND_RESULT',
  'SUDDEN_DEATH',
];

const ACTIVE_MATCH_STATUS_SET = new Set<string>(ACTIVE_MATCH_STATUSES);

export type MatchRecoveryPrismaClient = Pick<
  PrismaClient,
  'room' | 'roomMembership' | 'match' | 'round' | '$transaction'
>;

export interface MatchRecoveryDeps {
  prisma?: MatchRecoveryPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  lifecycleManager?: RoomLifecycleManager;
  matchCountdownService?: MatchCountdownService;
  matchTimerService?: MatchTimerService;
  matchSubmissionService?: MatchSubmissionService;
  matchRevealService?: MatchRevealService;
  matchProgressionService?: MatchProgressionService;
  matchRematchService?: MatchRematchService;
  matchReturnService?: MatchReturnService;
  artifactStore?: SubmissionArtifactStore;
  drawingJudge?: DrawingJudge;
  evaluationService?: EvaluationService;
  matchResultService?: MatchResultService;
  enableAutomaticRetries?: boolean;
  sleep?: (ms: number) => Promise<void>;
  onCountdownCompleted?: (
    context: CountdownCompletedContext,
  ) => void | Promise<void>;
  onRoundExpired?: (context: RoundExpiredContext) => void | Promise<void>;
  onRoundResultApplied?: MatchResultDeps['onRoundResultApplied'];
  onMatchCompleted?: (payload: MatchResultPayload) => void | Promise<void>;
}

function buildMachineStateForTerminal(params: {
  roomId: string;
  totalRegularRounds: number;
  match: {
    id: string;
    status: string;
    currentRoundNumber: number;
    playerOneGuestId: string;
    playerTwoGuestId: string;
    playerOneScore: number;
    playerTwoScore: number;
    winnerGuestId: string | null;
  };
}): MatchMachineState {
  const totalRegularRounds = params.totalRegularRounds === 5 ? 5 : 3;
  return {
    matchId: params.match.id,
    roomId: params.roomId,
    status: params.match.status as MatchStatus,
    totalRegularRounds,
    currentRoundNumber: params.match.currentRoundNumber,
    playerOneGuestId: params.match.playerOneGuestId,
    playerTwoGuestId: params.match.playerTwoGuestId,
    playerOneReady: true,
    playerTwoReady: true,
    playerOneScore: params.match.playerOneScore,
    playerTwoScore: params.match.playerTwoScore,
    winnerGuestId: params.match.winnerGuestId,
    forfeitedByGuestId: null,
    interruptedReason: null,
    activeRound: null,
  };
}

function computeRoundCounts(
  currentRoundNumber: number,
  totalRegularRounds: number,
) {
  const regular = totalRegularRounds === 5 ? 5 : 3;
  return {
    regularRoundsCompleted: Math.min(currentRoundNumber, regular),
    suddenDeathRoundsPlayed: Math.max(0, currentRoundNumber - regular),
  };
}

/**
 * Handles active-match disconnect forfeits, unrecoverable interrupted matches,
 * reconnect restoration snapshots, and single-instance startup timer recovery.
 */
export class MatchRecoveryService {
  private readonly recoveredStartupMatches = new Set<string>();
  private readonly inFlightEvaluationRecoveries = new Map<
    string,
    Promise<void>
  >();

  waitForInFlightEvaluationRecovery(roundId: string): Promise<void> {
    return this.inFlightEvaluationRecoveries.get(roundId) ?? Promise.resolve();
  }

  private scheduleBackgroundEvaluationRecovery(
    handoffContext: EvaluationHandoffContext,
    deps: MatchRecoveryDeps,
  ): void {
    const drawingJudge = deps.drawingJudge;
    if (!drawingJudge) {
      return;
    }
    if (this.inFlightEvaluationRecoveries.has(handoffContext.roundId)) {
      return;
    }

    const prisma = deps.prisma ?? getPrismaClient();
    const promise = evaluateRevealedRoundWithJudge(handoffContext, {
      prisma: prisma as unknown as MatchResultPrismaClient,
      io: deps.io,
      matchTimerService: deps.matchTimerService,
      now: deps.now,
      drawingJudge,
      evaluationService: deps.evaluationService,
      matchResultService: deps.matchResultService ?? defaultMatchResultService,
      onRoundResultApplied: deps.onRoundResultApplied,
      enableAutomaticRetries: deps.enableAutomaticRetries ?? true,
      sleep: deps.sleep,
    })
      .then(() => undefined)
      .catch((error) => {
        console.error(
          `[matchRecovery] failed background evaluation recovery for round ${handoffContext.roundId}:`,
          error,
        );
      })
      .finally(() => {
        if (
          this.inFlightEvaluationRecoveries.get(handoffContext.roundId) ===
          promise
        ) {
          this.inFlightEvaluationRecoveries.delete(handoffContext.roundId);
        }
      });

    this.inFlightEvaluationRecoveries.set(handoffContext.roundId, promise);
  }

  private clearAllMatchTimers(roomId: string, deps: MatchRecoveryDeps): void {
    (deps.matchCountdownService ?? defaultMatchCountdownService).clearRoom(
      roomId,
    );
    (deps.matchTimerService ?? defaultMatchTimerService).clearRoom(roomId);
    (deps.matchSubmissionService ?? defaultMatchSubmissionService).clearRoom(
      roomId,
    );
    (deps.matchProgressionService ?? defaultMatchProgressionService).clearRoom(
      roomId,
    );
  }

  /**
   * Forfeits an active match when a disconnected player's 30-second grace
   * period expires, or marks it `INTERRUPTED` if both players are disconnected.
   */
  async forfeitOnGraceExpiry(
    roomId: string,
    disconnectedGuestId: string,
    deps: MatchRecoveryDeps = {},
  ): Promise<MatchResultPayload | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const now = deps.now ? deps.now() : new Date();

    const outcome = await matchTimerService.runWithRoomLock(
      roomId,
      async () => {
        if (lifecycleManager.isGuestConnected(disconnectedGuestId)) {
          return null;
        }

        const txResult = await prisma.$transaction(async (tx) => {
          await lockRoomForUpdate(tx, roomId);

          const txRoom = await tx.room.findUnique({
            where: { id: roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (!txRoom || txRoom.closedAt !== null) {
            return null;
          }

          if (lifecycleManager.isGuestConnected(disconnectedGuestId)) {
            return null;
          }

          const txMatch = await tx.match.findFirst({
            where: { roomId },
            orderBy: { createdAt: 'desc' },
          });
          if (
            !txMatch ||
            !ACTIVE_MATCH_STATUS_SET.has(txMatch.status) ||
            txMatch.status === 'LOBBY'
          ) {
            return null;
          }

          if (
            txMatch.playerOneGuestId !== disconnectedGuestId &&
            txMatch.playerTwoGuestId !== disconnectedGuestId
          ) {
            return null;
          }

          const otherGuestId =
            disconnectedGuestId === txMatch.playerOneGuestId
              ? txMatch.playerTwoGuestId
              : txMatch.playerOneGuestId;
          const isOtherDisconnected =
            !lifecycleManager.isGuestConnected(otherGuestId) &&
            lifecycleManager.getConnectionStatus(otherGuestId) ===
              'disconnected';

          const machineState = buildMachineStateForTerminal({
            roomId,
            totalRegularRounds: txRoom.rounds,
            match: txMatch,
          });

          const nextState = isOtherDisconnected
            ? interruptMatch(machineState, {
                reason: 'Both players disconnected during the match.',
              })
            : forfeitMatch(machineState, { disconnectedGuestId });

          await tx.match.update({
            where: { id: txMatch.id },
            data: {
              status: nextState.status,
              winnerGuestId: nextState.winnerGuestId,
              completedAt: now,
            },
          });

          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: {
              status: nextState.status,
              lastActivityAt: now,
            },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });

          const counts = computeRoundCounts(
            txMatch.currentRoundNumber,
            txRoom.rounds,
          );

          const matchResult = matchResultPayloadSchema.parse({
            roomId,
            matchId: txMatch.id,
            status: nextState.status,
            winnerGuestId: nextState.winnerGuestId,
            players: [
              {
                guestId: txMatch.playerOneGuestId,
                totalScore: txMatch.playerOneScore,
              },
              {
                guestId: txMatch.playerTwoGuestId,
                totalScore: txMatch.playerTwoScore,
              },
            ],
            ...counts,
            completedAt: now.toISOString(),
          });

          return {
            matchResult,
            room: mapRoomToState(updatedRoom, (id) =>
              lifecycleManager.getConnectionStatus(id),
            ),
          };
        });

        if (!txResult) {
          return null;
        }

        this.clearAllMatchTimers(roomId, deps);

        if (deps.io) {
          emitRoomUpdated(deps.io, roomId, txResult.room);
          deps.io
            .to(roomChannel(roomId))
            .emit(SOCKET_EVENTS.MATCH_RESULT, txResult.matchResult);
        }

        return txResult.matchResult;
      },
    );

    if (outcome) {
      await deps.onMatchCompleted?.(outcome);
    }

    return outcome;
  }

  /**
   * Transitions an unrecoverable non-terminal match to `INTERRUPTED` without
   * inventing a winner, preserving already-persisted scores and submissions.
   */
  async interruptMatchOnFailure(
    roomId: string,
    matchId: string,
    reason: string,
    deps: MatchRecoveryDeps = {},
  ): Promise<MatchResultPayload | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const now = deps.now ? deps.now() : new Date();

    return matchTimerService.runWithRoomLock(roomId, async () => {
      const txResult = await prisma.$transaction(async (tx) => {
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });
        if (!txRoom || txRoom.closedAt !== null) {
          return null;
        }

        const txMatch = await tx.match.findFirst({
          where: { id: matchId, roomId },
        });
        if (
          !txMatch ||
          txMatch.status === 'MATCH_COMPLETED' ||
          txMatch.status === 'INTERRUPTED' ||
          txMatch.status === 'LOBBY'
        ) {
          return null;
        }

        const machineState = buildMachineStateForTerminal({
          roomId,
          totalRegularRounds: txRoom.rounds,
          match: txMatch,
        });
        const nextState = interruptMatch(machineState, { reason });

        await tx.match.update({
          where: { id: txMatch.id },
          data: {
            status: nextState.status,
            winnerGuestId: nextState.winnerGuestId,
            completedAt: now,
          },
        });

        const updatedRoom = await tx.room.update({
          where: { id: roomId },
          data: {
            status: nextState.status,
            lastActivityAt: now,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        const counts = computeRoundCounts(
          txMatch.currentRoundNumber,
          txRoom.rounds,
        );

        const matchResult = matchResultPayloadSchema.parse({
          roomId,
          matchId: txMatch.id,
          status: 'INTERRUPTED',
          winnerGuestId: null,
          players: [
            {
              guestId: txMatch.playerOneGuestId,
              totalScore: txMatch.playerOneScore,
            },
            {
              guestId: txMatch.playerTwoGuestId,
              totalScore: txMatch.playerTwoScore,
            },
          ],
          ...counts,
          completedAt: now.toISOString(),
        });

        return {
          matchResult,
          room: mapRoomToState(updatedRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
        };
      });

      if (!txResult) {
        return null;
      }

      this.clearAllMatchTimers(roomId, deps);

      if (deps.io) {
        emitRoomUpdated(deps.io, roomId, txResult.room);
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.MATCH_RESULT, txResult.matchResult);
      }

      return txResult.matchResult;
    });
  }

  /**
   * Builds the full authoritative match recovery snapshot for a reconnecting or
   * refreshing participant without resetting any server deadline.
   */
  async getRecoveryState(
    guest: GuestIdentity,
    rawRoomId: string,
    deps: MatchRecoveryDeps = {},
  ): Promise<MatchRecoveryResponse> {
    const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const matchCountdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;
    const matchRevealService =
      deps.matchRevealService ?? defaultMatchRevealService;
    const now = deps.now ? deps.now() : new Date();

    await authorizeRoomMember(prisma, guest, roomId);

    const room = await prisma.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });
    if (!room || room.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    let roomState = mapRoomToState(room, (id) =>
      lifecycleManager.getConnectionStatus(id),
    );

    const match = await prisma.match.findFirst({
      where: { roomId },
      orderBy: { createdAt: 'desc' },
    });
    if (!match) {
      return matchRecoveryResponseSchema.parse({
        room: roomState,
        match: null,
        countdown: null,
        activeRound: null,
        reveal: null,
        roundResult: null,
        matchResult: null,
        rematch: null,
        resultsReturn: null,
      });
    }

    if (
      match.playerOneGuestId !== guest.guestId &&
      match.playerTwoGuestId !== guest.guestId
    ) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only match participants may recover match state.',
      );
    }

    let matchStatus = match.status as MatchStatus;
    let completedAtIso = match.completedAt
      ? match.completedAt.toISOString()
      : null;

    if (
      ACTIVE_MATCH_STATUS_SET.has(matchStatus) &&
      roomState.status !== matchStatus
    ) {
      await prisma.room.update({
        where: { id: roomId },
        data: { status: matchStatus, lastActivityAt: now },
      });
      roomState = {
        ...roomState,
        status: matchStatus,
      };
    }

    if (roomState.currentRoundNumber === undefined) {
      roomState = {
        ...roomState,
        currentRoundNumber: match.currentRoundNumber,
      };
    }

    let countdown = null;
    if (match.status === 'COUNTDOWN') {
      const activeCd = matchCountdownService.getActiveCountdown(roomId);
      const endsAtMs = activeCd
        ? activeCd.endsAtMs
        : (match.currentRoundNumber === 0 && match.startedAt
            ? match.startedAt.getTime()
            : match.updatedAt.getTime()) + COUNTDOWN_DURATION_MS;
      const secondsRemaining = Math.max(
        0,
        Math.min(5, Math.ceil((endsAtMs - now.getTime()) / 1000)),
      );
      const totalRegularRounds = room.rounds === 5 ? 5 : 3;
      const nextRoundNumber = match.currentRoundNumber + 1;
      countdown = gameCountdownPayloadSchema.parse({
        roomId,
        matchId: match.id,
        secondsRemaining,
        endsAt: new Date(endsAtMs).toISOString(),
        cancelled: false,
        nextRoundNumber,
        totalRegularRounds,
        isSuddenDeath: nextRoundNumber > totalRegularRounds,
      });
    }

    let activeRound = null;
    let reveal = null;
    let evaluationStatus = null;
    let roundResult = null;
    let matchResult = null;

    if (match.currentRoundNumber > 0) {
      const currentRound = await prisma.round.findFirst({
        where: {
          matchId: match.id,
          roundNumber: match.currentRoundNumber,
        },
        include: {
          submissions: {
            include: { evaluation: true },
          },
        },
      });

      if (currentRound) {
        if (
          (matchStatus === 'ROUND_ACTIVE' || matchStatus === 'SUDDEN_DEATH') &&
          currentRound.startedAt &&
          currentRound.endsAt
        ) {
          const hasSubmitted = currentRound.submissions.some(
            (s) => s.guestId === guest.guestId,
          );
          activeRound = {
            roundId: currentRound.id,
            roundNumber: currentRound.roundNumber,
            isSuddenDeath: currentRound.isSuddenDeath,
            targetWord: currentRound.targetWord,
            startedAt: currentRound.startedAt.toISOString(),
            endsAt: currentRound.endsAt.toISOString(),
            hasSubmitted,
          };
        }

        if (matchStatus === 'EVALUATING') {
          reveal = matchRevealService.getCachedRevealForRoom(
            roomId,
            currentRound.id,
          );
          if (!reveal) {
            const artifactStore =
              deps.artifactStore ?? defaultSubmissionArtifactStore;
            const hasBothEndedSubmissions =
              currentRound.status === 'ENDED' &&
              currentRound.submissions.length === 2;
            const artifactsAvailable =
              hasBothEndedSubmissions &&
              (await this.areRoundArtifactsAvailable(
                currentRound.submissions,
                artifactStore,
              ));

            if (artifactsAvailable) {
              const revealed = await matchRevealService.revealRound(
                {
                  roomId,
                  matchId: match.id,
                  roundId: currentRound.id,
                },
                {
                  prisma: prisma as unknown as MatchRevealPrismaClient,
                  io: deps.io,
                  matchTimerService: deps.matchTimerService,
                  artifactStore,
                  now: deps.now,
                  drawingJudge: deps.drawingJudge,
                  evaluationService: deps.evaluationService,
                  matchResultService: deps.matchResultService,
                  onRoundResultApplied: deps.onRoundResultApplied,
                  enableAutomaticRetries: deps.enableAutomaticRetries,
                  sleep: deps.sleep,
                },
              );
              if (revealed) {
                reveal = revealed.reveal;
              }
            } else {
              const matchTimerService =
                deps.matchTimerService ?? defaultMatchTimerService;
              const interrupted = await matchTimerService.runWithRoomLock(
                roomId,
                () =>
                  this.interruptWithoutLock(
                    roomId,
                    match.id,
                    hasBothEndedSubmissions
                      ? 'Drawing artifacts unavailable during match recovery.'
                      : 'Incomplete evaluation submissions during match recovery.',
                    deps,
                  ),
              );
              if (interrupted) {
                roomState = interrupted.room;
                matchStatus = 'INTERRUPTED';
                matchResult = interrupted.matchResult;
                completedAtIso = interrupted.matchResult.completedAt;
              }
            }
          }

          if (
            matchStatus === 'EVALUATING' &&
            reveal &&
            deps.drawingJudge &&
            currentRound.status === 'ENDED'
          ) {
            const p1Sub = currentRound.submissions.find(
              (s) => s.guestId === match.playerOneGuestId,
            );
            const p2Sub = currentRound.submissions.find(
              (s) => s.guestId === match.playerTwoGuestId,
            );
            if (p1Sub && p2Sub && currentRound.submissions.length === 2) {
              const bothSucceeded =
                p1Sub.evaluation?.status === 'SUCCEEDED' &&
                p2Sub.evaluation?.status === 'SUCCEEDED';
              if (bothSucceeded) {
                const evaluationService =
                  deps.evaluationService ?? defaultEvaluationService;
                const readyInput =
                  await evaluationService.readRoundResultInputIfReady(
                    {
                      roomId,
                      matchId: match.id,
                      roundId: currentRound.id,
                    },
                    {
                      prisma: prisma as unknown as EvaluationPrismaClient,
                    },
                  );
                if (readyInput) {
                  const applied = await (
                    deps.matchResultService ?? defaultMatchResultService
                  ).applyEvaluatedResult(readyInput, {
                    prisma: prisma as unknown as MatchResultPrismaClient,
                    io: deps.io,
                    now: deps.now,
                    matchTimerService: deps.matchTimerService,
                    onRoundResultApplied: deps.onRoundResultApplied,
                  });
                  roundResult = applied.result;
                  matchStatus = applied.result.nextMatchStatus;
                  roomState = {
                    ...roomState,
                    status: matchStatus,
                  };
                }
              } else {
                const artifactStore =
                  deps.artifactStore ?? defaultSubmissionArtifactStore;
                this.scheduleBackgroundEvaluationRecovery(
                  {
                    roomId,
                    matchId: match.id,
                    roundId: currentRound.id,
                    roundNumber: currentRound.roundNumber,
                    isSuddenDeath: currentRound.isSuddenDeath,
                    targetWord: currentRound.targetWord,
                    difficulty: room.difficulty,
                    revealedAt: currentRound.revealedAt ?? now,
                    submissions: [
                      {
                        submissionId: p1Sub.id,
                        guestId: p1Sub.guestId,
                        isBlank: p1Sub.isBlank,
                        imagePath: p1Sub.imagePath,
                        submittedAt: p1Sub.submittedAt,
                      },
                      {
                        submissionId: p2Sub.id,
                        guestId: p2Sub.guestId,
                        isBlank: p2Sub.isBlank,
                        imagePath: p2Sub.imagePath,
                        submittedAt: p2Sub.submittedAt,
                      },
                    ],
                    artifactStore,
                  },
                  deps,
                );
              }
            }
          }

          if (matchStatus === 'EVALUATING' && currentRound.status === 'ENDED') {
            evaluationStatus = await (
              deps.evaluationService ?? defaultEvaluationService
            ).getPublicRoundEvaluationStatus(
              {
                roomId,
                matchId: match.id,
                roundId: currentRound.id,
              },
              {
                prisma: prisma as unknown as EvaluationPrismaClient,
                now: deps.now,
              },
            );
          }
        } else if (matchStatus === 'ROUND_RESULT') {
          reveal = matchRevealService.getCachedRevealForRoom(
            roomId,
            currentRound.id,
          );
        }

        if (matchStatus === 'ROUND_RESULT') {
          const p1Sub = currentRound.submissions.find(
            (s) => s.guestId === match.playerOneGuestId,
          );
          const p2Sub = currentRound.submissions.find(
            (s) => s.guestId === match.playerTwoGuestId,
          );
          const p1Eval = p1Sub?.evaluation;
          const p2Eval = p2Sub?.evaluation;
          if (
            p1Sub &&
            p2Sub &&
            p1Eval?.status === 'SUCCEEDED' &&
            p2Eval?.status === 'SUCCEEDED' &&
            p1Eval.totalScore !== null &&
            p2Eval.totalScore !== null
          ) {
            roundResult = roundResultPayloadSchema.parse({
              roomId,
              matchId: match.id,
              roundId: currentRound.id,
              roundNumber: currentRound.roundNumber,
              isSuddenDeath: currentRound.isSuddenDeath,
              targetWord: currentRound.targetWord,
              nextMatchStatus: match.status as MatchStatus,
              evaluatedAt: (
                p1Eval.evaluatedAt ??
                currentRound.endedAt ??
                now
              ).toISOString(),
              results: [
                {
                  guestId: p1Sub.guestId,
                  roundScore: p1Eval.totalScore,
                  cumulativeScore: match.playerOneScore,
                  isBlank: p1Sub.isBlank,
                  imageUrl: null,
                },
                {
                  guestId: p2Sub.guestId,
                  roundScore: p2Eval.totalScore,
                  cumulativeScore: match.playerTwoScore,
                  isBlank: p2Sub.isBlank,
                  imageUrl: null,
                },
              ],
            });
          }
        }
      }
    }

    if (
      !matchResult &&
      (matchStatus === 'MATCH_COMPLETED' || matchStatus === 'INTERRUPTED')
    ) {
      const counts = computeRoundCounts(match.currentRoundNumber, room.rounds);
      matchResult = matchResultPayloadSchema.parse({
        roomId,
        matchId: match.id,
        status: matchStatus,
        winnerGuestId: match.winnerGuestId,
        players: [
          {
            guestId: match.playerOneGuestId,
            totalScore: match.playerOneScore,
          },
          {
            guestId: match.playerTwoGuestId,
            totalScore: match.playerTwoScore,
          },
        ],
        ...counts,
        completedAt: (match.completedAt ?? now).toISOString(),
      });
    }

    let rematchState = null as ReturnType<
      typeof matchRecoveryResponseSchema.parse
    >['rematch'];
    const rematchService =
      deps.matchRematchService ?? defaultMatchRematchService;
    if (
      matchStatus === 'MATCH_COMPLETED' &&
      match.rematchRequestedByGuestId &&
      match.rematchExpiresAt
    ) {
      if (now.getTime() >= match.rematchExpiresAt.getTime()) {
        const expiredOutcome = await rematchService.expireIfDue(roomId, {
          prisma: prisma as unknown as RematchPrismaClient,
          io: deps.io,
          lifecycleManager,
          matchCountdownService:
            deps.matchCountdownService ?? defaultMatchCountdownService,
          now: deps.now,
        });
        if (expiredOutcome.expired && expiredOutcome.lobbyRoom) {
          roomState = expiredOutcome.lobbyRoom;
        }
        rematchState = null;
      } else {
        rematchService.ensureExpiryTimer(
          roomId,
          match.rematchExpiresAt.getTime(),
          {
            prisma: prisma as unknown as RematchPrismaClient,
            io: deps.io,
            lifecycleManager,
            matchCountdownService:
              deps.matchCountdownService ?? defaultMatchCountdownService,
            onCountdownCompleted: deps.onCountdownCompleted,
            now: deps.now,
          },
        );
        rematchState = {
          roomId,
          status: 'pending',
          requestedByGuestId: match.rematchRequestedByGuestId,
          acceptedGuestIds: match.rematchAcceptedGuestIds ?? [],
          expiresAt: match.rematchExpiresAt.toISOString(),
        };
      }
    }

    let resultsReturnState = null as ReturnType<
      typeof matchRecoveryResponseSchema.parse
    >['resultsReturn'];
    const matchReturnService =
      deps.matchReturnService ?? defaultMatchReturnService;
    if (
      (matchStatus === 'MATCH_COMPLETED' || matchStatus === 'INTERRUPTED') &&
      match.returnDeadlineAt
    ) {
      if (now.getTime() >= match.returnDeadlineAt.getTime()) {
        const expiredReturn = await matchReturnService.expireIfDue(roomId, {
          prisma: prisma as unknown as MatchReturnPrismaClient,
          io: deps.io,
          lifecycleManager,
          matchCountdownService:
            deps.matchCountdownService ?? defaultMatchCountdownService,
          matchRematchService: rematchService,
          now: deps.now,
        });
        if (expiredReturn.expired && expiredReturn.lobbyRoom) {
          roomState = expiredReturn.lobbyRoom;
        }
        resultsReturnState = null;
      } else {
        matchReturnService.ensureExpiryTimer(
          roomId,
          match.returnDeadlineAt.getTime(),
          {
            prisma: prisma as unknown as MatchReturnPrismaClient,
            io: deps.io,
            lifecycleManager,
            matchCountdownService:
              deps.matchCountdownService ?? defaultMatchCountdownService,
            matchRematchService: rematchService,
            now: deps.now,
          },
        );
        resultsReturnState = {
          roomId,
          status: 'pending',
          returnedGuestIds: match.returnRequestedByGuestIds ?? [],
          expiresAt: match.returnDeadlineAt.toISOString(),
        };
      }
    }

    return matchRecoveryResponseSchema.parse({
      room: roomState,
      match: {
        matchId: match.id,
        status: matchStatus,
        currentRoundNumber: match.currentRoundNumber,
        totalRegularRounds: room.rounds,
        playerOneGuestId: match.playerOneGuestId,
        playerTwoGuestId: match.playerTwoGuestId,
        playerOneScore: match.playerOneScore,
        playerTwoScore: match.playerTwoScore,
        winnerGuestId: match.winnerGuestId,
        completedAt: completedAtIso,
      },
      countdown,
      activeRound,
      reveal,
      evaluationStatus,
      roundResult,
      matchResult,
      rematch: rematchState,
      resultsReturn: resultsReturnState,
    });
  }

  /**
   * Reconstructs active match timers from persisted PostgreSQL state on server
   * startup. Idempotent across repeated calls; marks unrecoverable matches
   * `INTERRUPTED` without inventing winners.
   */
  async recoverActiveMatchesOnStartup(
    deps: MatchRecoveryDeps = {},
  ): Promise<{ recoveredMatchIds: string[]; interruptedMatchIds: string[] }> {
    const prisma = deps.prisma ?? getPrismaClient();
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const matchCountdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;
    const matchProgressionService =
      deps.matchProgressionService ?? defaultMatchProgressionService;
    const now = deps.now ? deps.now() : new Date();

    const activeRooms = await prisma.room.findMany({
      where: {
        closedAt: null,
        OR: [
          { status: { in: [...ACTIVE_MATCH_STATUSES] } },
          {
            matches: {
              some: { status: { in: [...ACTIVE_MATCH_STATUSES] } },
            },
          },
        ],
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    const matchRevealService =
      deps.matchRevealService ?? defaultMatchRevealService;
    const artifactStore = deps.artifactStore ?? defaultSubmissionArtifactStore;
    const recoveredMatchIds: string[] = [];
    const interruptedMatchIds: string[] = [];

    for (const room of activeRooms) {
      let pendingReveal: {
        roomId: string;
        matchId: string;
        roundId: string;
      } | null = null;
      let pendingEvaluationRecovery: EvaluationHandoffContext | null = null;

      await matchTimerService.runWithRoomLock(room.id, async () => {
        const match = await prisma.match.findFirst({
          where: { roomId: room.id },
          orderBy: { createdAt: 'desc' },
        });
        if (!match || !ACTIVE_MATCH_STATUS_SET.has(match.status)) {
          return;
        }
        if (this.recoveredStartupMatches.has(match.id)) {
          return;
        }
        this.recoveredStartupMatches.add(match.id);

        if (room.status !== match.status) {
          await prisma.room.update({
            where: { id: room.id },
            data: { status: match.status, lastActivityAt: now },
          });
        }

        if (match.status === 'COUNTDOWN') {
          const startMs =
            match.currentRoundNumber === 0 && match.startedAt
              ? match.startedAt.getTime()
              : match.updatedAt.getTime();
          const endsAtMs = startMs + COUNTDOWN_DURATION_MS;
          matchCountdownService.resumeCountdown(
            { roomId: room.id, matchId: match.id, endsAtMs },
            {
              prisma,
              io: deps.io,
              lifecycleManager: deps.lifecycleManager,
              onCountdownCompleted: deps.onCountdownCompleted,
              now: deps.now,
            },
          );
          recoveredMatchIds.push(match.id);
          return;
        }

        if (
          match.status === 'ROUND_ACTIVE' ||
          match.status === 'SUDDEN_DEATH'
        ) {
          const round = await prisma.round.findFirst({
            where: {
              matchId: match.id,
              roundNumber: match.currentRoundNumber,
            },
          });
          if (!round || !round.startedAt || !round.endsAt) {
            await this.interruptWithoutLock(
              room.id,
              match.id,
              'Missing active round timestamps during startup recovery.',
              deps,
            );
            interruptedMatchIds.push(match.id);
            return;
          }

          matchTimerService.scheduleRoundTimer(
            {
              roomId: room.id,
              matchId: match.id,
              roundId: round.id,
              roundNumber: round.roundNumber,
              startedAt: round.startedAt,
              endsAt: round.endsAt,
            },
            {
              prisma,
              io: deps.io,
              now: deps.now,
              onRoundExpired: deps.onRoundExpired,
            },
          );
          recoveredMatchIds.push(match.id);
          return;
        }

        if (match.status === 'EVALUATING') {
          const round = await prisma.round.findFirst({
            where: {
              matchId: match.id,
              roundNumber: match.currentRoundNumber,
            },
            include: { submissions: true },
          });
          if (
            !round ||
            round.status !== 'ENDED' ||
            round.submissions.length !== 2
          ) {
            await this.interruptWithoutLock(
              room.id,
              match.id,
              'Incomplete evaluation submissions during startup recovery.',
              deps,
            );
            interruptedMatchIds.push(match.id);
            return;
          }

          const artifactsAvailable = await this.areRoundArtifactsAvailable(
            round.submissions,
            artifactStore,
          );
          if (!artifactsAvailable) {
            await this.interruptWithoutLock(
              room.id,
              match.id,
              'Drawing artifacts unavailable after server interruption.',
              deps,
            );
            interruptedMatchIds.push(match.id);
            return;
          }

          if (
            round.revealedAt == null &&
            !matchRevealService.getCachedRevealForRoom(room.id, round.id)
          ) {
            pendingReveal = {
              roomId: room.id,
              matchId: match.id,
              roundId: round.id,
            };
          } else if (deps.drawingJudge) {
            const p1Sub = round.submissions.find(
              (s) => s.guestId === match.playerOneGuestId,
            );
            const p2Sub = round.submissions.find(
              (s) => s.guestId === match.playerTwoGuestId,
            );
            if (p1Sub && p2Sub) {
              pendingEvaluationRecovery = {
                roomId: room.id,
                matchId: match.id,
                roundId: round.id,
                roundNumber: round.roundNumber,
                isSuddenDeath: round.isSuddenDeath,
                targetWord: round.targetWord,
                difficulty: room.difficulty,
                revealedAt: round.revealedAt ?? now,
                submissions: [
                  {
                    submissionId: p1Sub.id,
                    guestId: p1Sub.guestId,
                    isBlank: p1Sub.isBlank,
                    imagePath: p1Sub.imagePath,
                    submittedAt: p1Sub.submittedAt,
                  },
                  {
                    submissionId: p2Sub.id,
                    guestId: p2Sub.guestId,
                    isBlank: p2Sub.isBlank,
                    imagePath: p2Sub.imagePath,
                    submittedAt: p2Sub.submittedAt,
                  },
                ],
                artifactStore,
              };
            }
          }
          recoveredMatchIds.push(match.id);
          return;
        }

        if (match.status === 'ROUND_RESULT') {
          const round = await prisma.round.findFirst({
            where: {
              matchId: match.id,
              roundNumber: match.currentRoundNumber,
            },
            include: {
              submissions: {
                include: { evaluation: true },
              },
            },
          });
          const evals = round?.submissions
            .map((s) => s.evaluation)
            .filter((e) => e?.status === 'SUCCEEDED');
          if (!round || !evals || evals.length !== 2) {
            await this.interruptWithoutLock(
              room.id,
              match.id,
              'Missing round evaluations during startup recovery.',
              deps,
            );
            interruptedMatchIds.push(match.id);
            return;
          }

          const appliedAt =
            evals[0]?.evaluatedAt ?? round.endedAt ?? match.updatedAt ?? now;
          matchProgressionService.scheduleResultTransition(
            {
              roomId: room.id,
              matchId: match.id,
              roundId: round.id,
              appliedAt,
            },
            {
              prisma,
              io: deps.io,
              now: deps.now,
              lifecycleManager: deps.lifecycleManager,
              matchTimerService,
              matchCountdownService,
              onCountdownCompleted: deps.onCountdownCompleted,
              onMatchCompleted: deps.onMatchCompleted,
            },
          );
          recoveredMatchIds.push(match.id);
        }
      });

      if (pendingReveal) {
        await matchRevealService.revealRound(pendingReveal, {
          prisma: prisma as unknown as MatchRevealPrismaClient,
          io: deps.io,
          matchTimerService,
          artifactStore,
          now: deps.now,
          drawingJudge: deps.drawingJudge,
          evaluationService: deps.evaluationService,
          matchResultService: deps.matchResultService,
          onRoundResultApplied: deps.onRoundResultApplied,
          enableAutomaticRetries: deps.enableAutomaticRetries,
          sleep: deps.sleep,
        });
      } else if (pendingEvaluationRecovery && deps.drawingJudge) {
        await evaluateRevealedRoundWithJudge(pendingEvaluationRecovery, {
          prisma: prisma as unknown as MatchResultPrismaClient,
          io: deps.io,
          matchTimerService,
          now: deps.now,
          drawingJudge: deps.drawingJudge,
          evaluationService: deps.evaluationService,
          matchResultService:
            deps.matchResultService ?? defaultMatchResultService,
          onRoundResultApplied: deps.onRoundResultApplied,
          enableAutomaticRetries: deps.enableAutomaticRetries ?? true,
          sleep: deps.sleep,
        });
      }
    }

    const rematchService =
      deps.matchRematchService ?? defaultMatchRematchService;
    const completedRoomsWithRematch = await prisma.room.findMany({
      where: {
        closedAt: null,
        status: 'MATCH_COMPLETED',
        matches: {
          some: {
            status: 'MATCH_COMPLETED',
            rematchRequestedByGuestId: { not: null },
          },
        },
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    for (const room of completedRoomsWithRematch) {
      const latestMatch = await prisma.match.findFirst({
        where: { roomId: room.id },
        orderBy: { createdAt: 'desc' },
      });
      if (
        !latestMatch ||
        latestMatch.status !== 'MATCH_COMPLETED' ||
        !latestMatch.rematchRequestedByGuestId ||
        !latestMatch.rematchExpiresAt
      ) {
        continue;
      }
      if (now.getTime() >= latestMatch.rematchExpiresAt.getTime()) {
        await rematchService.expireIfDue(room.id, {
          prisma: prisma as unknown as RematchPrismaClient,
          io: deps.io,
          lifecycleManager:
            deps.lifecycleManager ?? defaultRoomLifecycleManager,
          matchCountdownService,
          now: deps.now,
        });
      } else {
        rematchService.ensureExpiryTimer(
          room.id,
          latestMatch.rematchExpiresAt.getTime(),
          {
            prisma: prisma as unknown as RematchPrismaClient,
            io: deps.io,
            lifecycleManager:
              deps.lifecycleManager ?? defaultRoomLifecycleManager,
            matchCountdownService,
            onCountdownCompleted: deps.onCountdownCompleted,
            now: deps.now,
          },
        );
      }
    }

    const matchReturnService =
      deps.matchReturnService ?? defaultMatchReturnService;
    const completedRoomsWithReturn = await prisma.room.findMany({
      where: {
        closedAt: null,
        status: { in: ['MATCH_COMPLETED', 'INTERRUPTED'] },
        matches: {
          some: {
            status: { in: ['MATCH_COMPLETED', 'INTERRUPTED'] },
            returnDeadlineAt: { not: null },
          },
        },
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    for (const room of completedRoomsWithReturn) {
      const latestMatch = await prisma.match.findFirst({
        where: { roomId: room.id },
        orderBy: { createdAt: 'desc' },
      });
      if (
        !latestMatch ||
        (latestMatch.status !== 'MATCH_COMPLETED' &&
          latestMatch.status !== 'INTERRUPTED') ||
        !latestMatch.returnDeadlineAt
      ) {
        continue;
      }
      if (now.getTime() >= latestMatch.returnDeadlineAt.getTime()) {
        await matchReturnService.expireIfDue(room.id, {
          prisma: prisma as unknown as MatchReturnPrismaClient,
          io: deps.io,
          lifecycleManager:
            deps.lifecycleManager ?? defaultRoomLifecycleManager,
          matchCountdownService,
          matchRematchService: rematchService,
          now: deps.now,
        });
      } else {
        matchReturnService.ensureExpiryTimer(
          room.id,
          latestMatch.returnDeadlineAt.getTime(),
          {
            prisma: prisma as unknown as MatchReturnPrismaClient,
            io: deps.io,
            lifecycleManager:
              deps.lifecycleManager ?? defaultRoomLifecycleManager,
            matchCountdownService,
            matchRematchService: rematchService,
            now: deps.now,
          },
        );
      }
    }

    return { recoveredMatchIds, interruptedMatchIds };
  }

  private async areRoundArtifactsAvailable(
    submissions: ReadonlyArray<{
      readonly isBlank: boolean;
      readonly imagePath: string | null;
    }>,
    artifactStore: SubmissionArtifactStore,
  ): Promise<boolean> {
    for (const sub of submissions) {
      if (!sub.isBlank) {
        if (!sub.imagePath) {
          return false;
        }
        const artifact = await artifactStore.getArtifact(sub.imagePath);
        if (!artifact) {
          return false;
        }
      }
    }
    return true;
  }

  private async interruptWithoutLock(
    roomId: string,
    matchId: string,
    reason: string,
    deps: MatchRecoveryDeps,
  ) {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const now = deps.now ? deps.now() : new Date();

    const txResult = await prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);
      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
      if (!txRoom || txRoom.closedAt !== null) return null;
      const txMatch = await tx.match.findFirst({
        where: { id: matchId, roomId },
      });
      if (
        !txMatch ||
        txMatch.status === 'MATCH_COMPLETED' ||
        txMatch.status === 'INTERRUPTED'
      ) {
        return null;
      }

      const nextState = interruptMatch(
        buildMachineStateForTerminal({
          roomId,
          totalRegularRounds: txRoom.rounds,
          match: txMatch,
        }),
        { reason },
      );

      await tx.match.update({
        where: { id: txMatch.id },
        data: {
          status: nextState.status,
          winnerGuestId: nextState.winnerGuestId,
          completedAt: now,
        },
      });
      const updatedRoom = await tx.room.update({
        where: { id: roomId },
        data: { status: nextState.status, lastActivityAt: now },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
      const counts = computeRoundCounts(
        txMatch.currentRoundNumber,
        txRoom.rounds,
      );
      return {
        room: mapRoomToState(updatedRoom, (id) =>
          lifecycleManager.getConnectionStatus(id),
        ),
        matchResult: matchResultPayloadSchema.parse({
          roomId,
          matchId: txMatch.id,
          status: 'INTERRUPTED',
          winnerGuestId: null,
          players: [
            {
              guestId: txMatch.playerOneGuestId,
              totalScore: txMatch.playerOneScore,
            },
            {
              guestId: txMatch.playerTwoGuestId,
              totalScore: txMatch.playerTwoScore,
            },
          ],
          ...counts,
          completedAt: now.toISOString(),
        }),
      };
    });

    if (txResult && deps.io) {
      emitRoomUpdated(deps.io, roomId, txResult.room);
      deps.io
        .to(roomChannel(roomId))
        .emit(SOCKET_EVENTS.MATCH_RESULT, txResult.matchResult);
    }

    return txResult;
  }
}

export const defaultMatchRecoveryService = new MatchRecoveryService();
