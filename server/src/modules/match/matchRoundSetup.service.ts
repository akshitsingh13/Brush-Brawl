import { randomUUID } from 'node:crypto';
import {
  gameStartedPayloadSchema,
  roomUpdatedPayloadSchema,
  SOCKET_EVENTS,
  type GameStartedPayload,
  type RoomState,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type {
  Difficulty,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  lockRoomForUpdate,
  mapRoomToState,
} from '../rooms/room.helpers.js';
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
} from '../rooms/roomLifecycle.manager.js';
import type { CountdownCompletedContext } from './matchCountdown.service.js';
import { activateRound, type MatchMachineState } from './matchStateMachine.js';
import {
  defaultMatchTimerService,
  type MatchTimerPrismaClient,
  type MatchTimerService,
  type RoundExpiredContext,
} from './matchTimer.service.js';
import { selectWordForMatch } from './wordPool.js';

export type MatchRoundSetupPrismaClient = Pick<
  PrismaClient,
  'room' | 'match' | '$transaction'
> & {
  round: Pick<PrismaClient['round'], 'findMany' | 'findFirst' | 'create'>;
};

export interface MatchRoundSetupDeps {
  prisma?: MatchRoundSetupPrismaClient;
  lifecycleManager?: RoomLifecycleManager;
  matchTimerService?: MatchTimerService;
  onRoundExpired?: (context: RoundExpiredContext) => void | Promise<void>;
  io?: TypedSocketServer;
  now?: () => Date;
  random?: () => number;
  pools?: Readonly<Record<Difficulty, readonly string[]>>;
}

export interface SetupNextRoundResult {
  readonly room: RoomState;
  readonly gameStarted: GameStartedPayload;
}

/**
 * Sets up and activates the next regular or Sudden Death round after
 * MatchCountdownService completes a 5-second countdown.
 *
 * Expects to be invoked from within MatchCountdownService.completeCountdown()'s
 * per-room lock context (does not re-acquire runWithRoomLock recursively).
 */
export class MatchRoundSetupService {
  async setupNextRound(
    context: CountdownCompletedContext,
    deps: MatchRoundSetupDeps = {},
  ): Promise<SetupNextRoundResult> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const now = deps.now ? deps.now() : new Date();

    const { roomState, gameStartedPayload } = await prisma.$transaction(
      async (tx) => {
        await lockRoomForUpdate(tx, context.roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: context.roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (!txRoom || txRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }

        if (txRoom.status !== 'COUNTDOWN') {
          throw new AppError(
            409,
            'CONFLICT',
            `Cannot activate round when room is in ${txRoom.status}.`,
          );
        }

        if (txRoom.memberships.length !== 2) {
          throw new AppError(
            409,
            'CONFLICT',
            'Exactly two active players are required to start the round.',
          );
        }

        const [playerOne, playerTwo] = txRoom.memberships;
        if (!playerOne!.isReady || !playerTwo!.isReady) {
          throw new AppError(
            409,
            'CONFLICT',
            'Both players must remain Ready to activate the round.',
          );
        }

        const match = await tx.match.findFirst({
          where: { id: context.matchId, roomId: context.roomId },
        });
        if (!match || match.status !== 'COUNTDOWN') {
          throw new AppError(
            409,
            'CONFLICT',
            'Match is not in COUNTDOWN state.',
          );
        }

        const existingRounds = await tx.round.findMany({
          where: { matchId: match.id },
          orderBy: { roundNumber: 'asc' },
        });

        const totalRegularRounds: 3 | 5 = txRoom.rounds === 5 ? 5 : 3;
        const nextRoundNumber = match.currentRoundNumber + 1;
        if (existingRounds.some((r) => r.roundNumber === nextRoundNumber)) {
          throw new AppError(
            409,
            'CONFLICT',
            `Round ${nextRoundNumber} already exists for this match.`,
          );
        }

        const isSuddenDeath = nextRoundNumber > totalRegularRounds;
        const usedWords = existingRounds.map((r) => r.targetWord);
        const targetWord = selectWordForMatch({
          difficulty: txRoom.difficulty,
          usedWords,
          random: deps.random,
          pools: deps.pools,
        });

        const machineState: MatchMachineState = {
          matchId: match.id,
          roomId: context.roomId,
          status: 'COUNTDOWN',
          totalRegularRounds,
          currentRoundNumber: match.currentRoundNumber,
          playerOneGuestId: match.playerOneGuestId,
          playerTwoGuestId: match.playerTwoGuestId,
          playerOneReady: playerOne!.isReady,
          playerTwoReady: playerTwo!.isReady,
          playerOneScore: match.playerOneScore,
          playerTwoScore: match.playerTwoScore,
          winnerGuestId: match.winnerGuestId,
          forfeitedByGuestId: null,
          interruptedReason: null,
          activeRound: null,
        };

        const candidateRoundId = randomUUID();
        const nextState = activateRound(machineState, {
          roundId: candidateRoundId,
          targetWord,
          isSuddenDeath,
        });
        const activatedRound = nextState.activeRound!;
        const endsAt = new Date(
          now.getTime() + txRoom.roundDurationSeconds * 1000,
        );

        await tx.round.create({
          data: {
            id: activatedRound.roundId,
            matchId: match.id,
            roundNumber: activatedRound.roundNumber,
            isSuddenDeath: activatedRound.isSuddenDeath,
            targetWord: activatedRound.targetWord,
            status: activatedRound.status,
            startedAt: now,
            endsAt,
          },
        });

        await tx.match.update({
          where: { id: match.id },
          data: {
            status: nextState.status,
            currentRoundNumber: nextState.currentRoundNumber,
          },
        });

        const updatedRoom = await tx.room.update({
          where: { id: context.roomId },
          data: {
            status: nextState.status,
            joinOpen: false,
            lastActivityAt: now,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        const startedPayload = gameStartedPayloadSchema.parse({
          roomId: context.roomId,
          matchId: match.id,
          roundId: activatedRound.roundId,
          roundNumber: activatedRound.roundNumber,
          totalRegularRounds,
          isSuddenDeath: activatedRound.isSuddenDeath,
          targetWord: activatedRound.targetWord,
          startedAt: now.toISOString(),
          endsAt: endsAt.toISOString(),
        });

        return {
          roomState: mapRoomToState(updatedRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
          gameStartedPayload: startedPayload,
        };
      },
    );

    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;

    matchTimerService.scheduleRoundTimer(
      {
        roomId: context.roomId,
        matchId: gameStartedPayload.matchId,
        roundId: gameStartedPayload.roundId,
        roundNumber: gameStartedPayload.roundNumber,
        startedAt: new Date(gameStartedPayload.startedAt),
        endsAt: new Date(gameStartedPayload.endsAt),
      },
      {
        prisma: deps.prisma as MatchTimerPrismaClient | undefined,
        io: deps.io,
        now: deps.now,
        onRoundExpired: deps.onRoundExpired,
      },
    );

    if (deps.io) {
      deps.io
        .to(roomChannel(context.roomId))
        .emit(
          SOCKET_EVENTS.ROOM_UPDATED,
          roomUpdatedPayloadSchema.parse({ room: roomState }),
        );
      deps.io
        .to(roomChannel(context.roomId))
        .emit(SOCKET_EVENTS.GAME_STARTED, gameStartedPayload);
    }

    return {
      room: roomState,
      gameStarted: gameStartedPayload,
    };
  }
}

export const defaultMatchRoundSetupService = new MatchRoundSetupService();
