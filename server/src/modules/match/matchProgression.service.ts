import { randomUUID } from 'node:crypto';
import {
  matchResultParamsSchema,
  matchResultPayloadSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type MatchResultPayload,
  type MatchStatus,
  type RoomState,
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
  defaultMatchCountdownService,
  type CountdownCompletedContext,
  type MatchCountdownPrismaClient,
  type MatchCountdownService,
} from './matchCountdown.service.js';
import type { RoundResultAppliedContext } from './matchResult.service.js';
import {
  advanceAfterRoundResult,
  type MatchMachineState,
} from './matchStateMachine.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
} from './matchTimer.service.js';

export const RESULT_DISPLAY_SECONDS = 5;
export const RESULT_DISPLAY_MS = RESULT_DISPLAY_SECONDS * 1000;

export type MatchProgressionPrismaClient = MatchCountdownPrismaClient &
  Pick<PrismaClient, 'round'>;

export type ResultTransitionScheduleContext = Pick<
  RoundResultAppliedContext,
  'roomId' | 'matchId' | 'roundId' | 'appliedAt'
>;

export interface MatchProgressionDeps {
  prisma?: MatchProgressionPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  lifecycleManager?: RoomLifecycleManager;
  matchTimerService?: MatchTimerService;
  matchCountdownService?: MatchCountdownService;
  onCountdownCompleted?: (
    context: CountdownCompletedContext,
  ) => void | Promise<void>;
  onMatchCompleted?: (payload: MatchResultPayload) => void | Promise<void>;
}

interface ActiveResultTimerEntry {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly token: string;
  readonly generation: number;
  readonly triggerAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export type RoundProgressionOutcome =
  | {
      readonly kind: 'advanced_to_countdown';
      readonly roomId: string;
      readonly matchId: string;
    }
  | {
      readonly kind: 'match_completed';
      readonly matchResult: MatchResultPayload;
      readonly room: RoomState;
    };

function buildRoundResultMachineState(params: {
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
  round: {
    id: string;
    roundNumber: number;
    isSuddenDeath: boolean;
    targetWord: string;
    status: 'PENDING' | 'ACTIVE' | 'ENDED';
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
    activeRound: {
      roundId: params.round.id,
      roundNumber: params.round.roundNumber,
      isSuddenDeath: params.round.isSuddenDeath,
      targetWord: params.round.targetWord,
      status: params.round.status,
      playerOneSubmitted: true,
      playerTwoSubmitted: true,
      evaluationStatus: 'SUCCEEDED',
      resultApplied: true,
    },
  };
}

/**
 * Coordinates the server-authoritative 5-second `ROUND_RESULT` display timer,
 * next regular round countdowns, Sudden Death progression, and `MATCH_COMPLETED`
 * winner declaration.
 */
export class MatchProgressionService {
  private readonly activeTimers = new Map<string, ActiveResultTimerEntry>();
  private readonly generationByRoom = new Map<string, number>();
  private readonly progressedRoundIds = new Set<string>();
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

  hasActiveResultTimer(roomId: string, roundId?: string): boolean {
    const entry = this.activeTimers.get(roomId);
    if (!entry) {
      return false;
    }
    return roundId === undefined || entry.roundId === roundId;
  }

  clearResultTimer(roomId: string, roundId?: string): boolean {
    const existing = this.activeTimers.get(roomId);
    if (!existing) {
      return false;
    }
    if (roundId !== undefined && existing.roundId !== roundId) {
      return false;
    }
    clearTimeout(existing.timer);
    this.activeTimers.delete(roomId);
    this.generationByRoom.set(
      roomId,
      (this.generationByRoom.get(roomId) ?? 0) + 1,
    );
    return true;
  }

  clearRoom(roomId: string): boolean {
    const cleared = this.clearResultTimer(roomId);
    const rounds = this.roundIdsByRoom.get(roomId);
    if (rounds) {
      for (const rid of rounds) {
        this.progressedRoundIds.delete(rid);
      }
      this.roundIdsByRoom.delete(roomId);
    }
    return cleared;
  }

  shutdown(): void {
    this.isShuttingDown = true;
    for (const [roomId, entry] of this.activeTimers.entries()) {
      clearTimeout(entry.timer);
      this.activeTimers.delete(roomId);
      this.generationByRoom.set(
        roomId,
        (this.generationByRoom.get(roomId) ?? 0) + 1,
      );
    }
    this.progressedRoundIds.clear();
    this.roundIdsByRoom.clear();
  }

  /**
   * Starts the authoritative 5-second `ROUND_RESULT` display timer after M4.7
   * has persisted the round's scores.
   */
  scheduleResultTransition(
    context: ResultTransitionScheduleContext,
    deps: MatchProgressionDeps = {},
  ): boolean {
    if (this.isShuttingDown || this.progressedRoundIds.has(context.roundId)) {
      return false;
    }

    const existing = this.activeTimers.get(context.roomId);
    if (existing && existing.roundId === context.roundId) {
      return false;
    }
    if (existing) {
      clearTimeout(existing.timer);
      this.activeTimers.delete(context.roomId);
    }

    this.trackRoomRound(context.roomId, context.roundId);
    const now = deps.now ? deps.now() : new Date();
    const triggerAtMs = context.appliedAt.getTime() + RESULT_DISPLAY_MS;
    const delayMs = Math.max(0, triggerAtMs - now.getTime());
    const generation = (this.generationByRoom.get(context.roomId) ?? 0) + 1;
    this.generationByRoom.set(context.roomId, generation);
    const token = randomUUID();

    const timer = setTimeout(() => {
      void this.advanceFromRoundResult(
        context.roomId,
        context.matchId,
        context.roundId,
        token,
        deps,
      ).catch((error) => {
        console.error(
          `[matchProgression] error advancing from round result ${context.roundId} in room ${context.roomId}:`,
          error,
        );
      });
    }, delayMs);
    timer.unref?.();

    this.activeTimers.set(context.roomId, {
      roomId: context.roomId,
      matchId: context.matchId,
      roundId: context.roundId,
      token,
      generation,
      triggerAtMs,
      timer,
    });

    return true;
  }

  /**
   * Advances the match after the 5-second `ROUND_RESULT` display period:
   * - More regular rounds -> synchronized 5-second `COUNTDOWN`
   * - Tied after final regular or Sudden Death round -> Sudden Death `COUNTDOWN`
   * - Decisive score -> `MATCH_COMPLETED` with persisted winner & `match:result`
   */
  async advanceFromRoundResult(
    roomId: string,
    matchId: string,
    roundId: string,
    token: string,
    deps: MatchProgressionDeps = {},
  ): Promise<RoundProgressionOutcome | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const matchCountdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;
    const now = deps.now ? deps.now() : new Date();

    const lockOutcome = await matchTimerService.runWithRoomLock(
      roomId,
      async () => {
        if (this.isShuttingDown) {
          return null;
        }

        const active = this.activeTimers.get(roomId);
        if (!active || active.token !== token || active.roundId !== roundId) {
          return null;
        }

        clearTimeout(active.timer);
        this.activeTimers.delete(roomId);

        if (this.progressedRoundIds.has(roundId)) {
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

          const txRound = await tx.round.findUnique({
            where: { id: roundId },
            include: {
              match: true,
              submissions: {
                include: {
                  evaluation: true,
                },
              },
            },
          });
          if (
            !txRound ||
            txRound.matchId !== matchId ||
            txRound.match.roomId !== roomId
          ) {
            return null;
          }

          // Durable idempotency: already completed or already advanced past this round
          if (
            txRound.match.status === 'MATCH_COMPLETED' ||
            txRound.roundNumber < txRound.match.currentRoundNumber
          ) {
            return null;
          }

          if (
            txRoom.status !== 'ROUND_RESULT' ||
            txRound.match.status !== 'ROUND_RESULT' ||
            txRound.status !== 'ENDED'
          ) {
            return null;
          }

          const p1Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerOneGuestId,
          );
          const p2Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerTwoGuestId,
          );
          if (
            p1Sub?.evaluation?.status !== 'SUCCEEDED' ||
            p2Sub?.evaluation?.status !== 'SUCCEEDED'
          ) {
            return null;
          }

          const machineState = buildRoundResultMachineState({
            roomId,
            totalRegularRounds: txRoom.rounds,
            match: txRound.match,
            round: txRound,
          });
          const nextState = advanceAfterRoundResult(machineState);

          if (nextState.status === 'MATCH_COMPLETED') {
            await tx.match.update({
              where: { id: txRound.matchId },
              data: {
                status: 'MATCH_COMPLETED',
                winnerGuestId: nextState.winnerGuestId,
                completedAt: now,
              },
            });
            const updatedRoom = await tx.room.update({
              where: { id: roomId },
              data: {
                status: 'MATCH_COMPLETED',
                lastActivityAt: now,
              },
              include: ACTIVE_MEMBERSHIPS_INCLUDE,
            });

            const totalRegularRounds = txRoom.rounds === 5 ? 5 : 3;
            const regularRoundsCompleted = Math.min(
              txRound.roundNumber,
              totalRegularRounds,
            );
            const suddenDeathRoundsPlayed = Math.max(
              0,
              txRound.roundNumber - totalRegularRounds,
            );

            const matchResult = matchResultPayloadSchema.parse({
              roomId,
              matchId: txRound.matchId,
              status: 'MATCH_COMPLETED',
              winnerGuestId: nextState.winnerGuestId,
              players: [
                {
                  guestId: txRound.match.playerOneGuestId,
                  totalScore: txRound.match.playerOneScore,
                },
                {
                  guestId: txRound.match.playerTwoGuestId,
                  totalScore: txRound.match.playerTwoScore,
                },
              ],
              regularRoundsCompleted,
              suddenDeathRoundsPlayed,
              completedAt: now.toISOString(),
            });

            return {
              kind: 'match_completed' as const,
              matchResult,
              room: mapRoomToState(updatedRoom, (id) =>
                lifecycleManager.getConnectionStatus(id),
              ),
            };
          }

          return {
            kind: 'advanced_to_countdown' as const,
            roomId,
            matchId: txRound.matchId,
          };
        });

        if (!txResult) {
          return null;
        }

        this.progressedRoundIds.add(roundId);

        if (txResult.kind === 'match_completed' && deps.io) {
          emitRoomUpdated(deps.io, roomId, txResult.room);
          deps.io
            .to(roomChannel(roomId))
            .emit(SOCKET_EVENTS.MATCH_RESULT, txResult.matchResult);
        }

        return txResult;
      },
    );

    if (!lockOutcome) {
      return null;
    }

    if (lockOutcome.kind === 'match_completed') {
      await deps.onMatchCompleted?.(lockOutcome.matchResult);
      return lockOutcome;
    }

    await matchCountdownService.startRoundCountdown(
      { roomId: lockOutcome.roomId, matchId: lockOutcome.matchId },
      {
        prisma,
        io: deps.io,
        lifecycleManager,
        onCountdownCompleted: deps.onCountdownCompleted,
        now: deps.now,
      },
    );

    return lockOutcome;
  }

  /**
   * Restores the persisted `MATCH_COMPLETED` result for an authorized room
   * participant on reconnect, or returns null if the match is not completed.
   */
  async getMatchResult(
    guest: GuestIdentity,
    rawRoomId: string,
    rawMatchId: string,
    deps: Pick<MatchProgressionDeps, 'prisma'> = {},
  ): Promise<MatchResultPayload | null> {
    const { roomId, matchId } = matchResultParamsSchema.parse({
      roomId: rawRoomId,
      matchId: rawMatchId,
    });
    const prisma = deps.prisma ?? getPrismaClient();

    await authorizeRoomMember(prisma, guest, roomId);

    const room = await prisma.room.findUnique({
      where: { id: roomId },
    });
    if (!room || room.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    const match = await prisma.match.findFirst({
      where: { id: matchId, roomId },
    });
    if (!match) {
      throw new AppError(404, 'NOT_FOUND', 'Match not found for this room.');
    }

    const isParticipant =
      match.playerOneGuestId === guest.guestId ||
      match.playerTwoGuestId === guest.guestId;
    if (!isParticipant) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only match participants may access match results.',
      );
    }

    if (match.status !== 'MATCH_COMPLETED' && match.status !== 'INTERRUPTED') {
      return null;
    }

    const totalRegularRounds = room.rounds === 5 ? 5 : 3;
    const regularRoundsCompleted = Math.min(
      match.currentRoundNumber,
      totalRegularRounds,
    );
    const suddenDeathRoundsPlayed = Math.max(
      0,
      match.currentRoundNumber - totalRegularRounds,
    );

    return matchResultPayloadSchema.parse({
      roomId,
      matchId: match.id,
      status: match.status,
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
      regularRoundsCompleted,
      suddenDeathRoundsPlayed,
      completedAt: (match.completedAt ?? new Date()).toISOString(),
    });
  }
}

export const defaultMatchProgressionService = new MatchProgressionService();
