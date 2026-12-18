import {
  acceptHostTransferResponseSchema,
  approveJoinRequestResponseSchema,
  chatHistoryResponseSchema,
  chatMessagePayloadSchema,
  chatMessageResponseSchema,
  declineHostTransferResponseSchema,
  hostTransferParamsSchema,
  hostTransferResolutionSchema,
  hostTransferResponseSchema,
  joinRequestParamsSchema,
  joinRequestResolutionSchema,
  kickPlayerRequestSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  matchResultPayloadSchema,
  MAX_PLAYERS_PER_ROOM,
  rejectJoinRequestResponseSchema,
  requestHostTransferBodySchema,
  roomClosedPayloadSchema,
  roomCodeSchema,
  roomHostTransferAcceptedPayloadSchema,
  roomHostTransferCancelledPayloadSchema,
  roomHostTransferDeclinedPayloadSchema,
  roomHostTransferExpiredPayloadSchema,
  roomHostTransferRequestedPayloadSchema,
  roomIdParamsSchema,
  roomJoinApprovedPayloadSchema,
  roomJoinExpiredPayloadSchema,
  roomJoinRejectedPayloadSchema,
  roomJoinRequestedPayloadSchema,
  roomKickedPayloadSchema,
  roomResponseSchema,
  roomSettingsSchema,
  roomStateSchema,
  sendChatMessageRequestSchema,
  setPlayerReadyRequestSchema,
  setRoomJoinOpenRequestSchema,
  SOCKET_EVENTS,
  TEXT_CHAT_ALLOWED_STATUSES,
  updateRoomSettingsRequestSchema,
  type AcceptHostTransferResponse,
  type ApproveJoinRequestResponse,
  type ChatHistoryResponse,
  type ChatMessageResponse,
  type DeclineHostTransferResponse,
  type GuestIdentity,
  type HostTransferParams,
  type JoinRequestParams,
  type KickPlayerResponse,
  type LeaveRoomResponse,
  type LobbyChatMessage,
  type MatchResultPayload,
  type PendingHostTransfer,
  type PendingJoinRequest,
  type RejectJoinRequestResponse,
  type RoomCode,
  type RoomSettings,
  type RoomState,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  guestChannel,
  roomChannel,
  type TypedSocketServer,
} from '../../sockets/channels.js';
import {
  defaultHostTransferStore,
  type HostTransferStore,
} from './hostTransfer.store.js';
import {
  defaultJoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
  type JoinRequestStore,
} from './joinRequests.store.js';
import {
  defaultDrawingStreamService,
  type DrawingStreamService,
} from '../drawing/drawingStream.service.js';
import {
  defaultLobbyChatStore,
  type LobbyChatStore,
} from './lobbyChat.store.js';
import {
  defaultSocialRateLimitStore,
  type SocialRateLimitStore,
} from './social.service.js';
import { generateRoomCode } from './room.code.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  emitRoomUpdated,
  lockRoomForUpdate,
  mapRoomToState,
  type RoomWithActiveMemberships,
} from './room.helpers.js';
import {
  forfeitMatch,
  type MatchMachineState,
} from '../match/matchStateMachine.js';
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
} from './roomLifecycle.manager.js';
import {
  defaultMatchCountdownService,
  type MatchCountdownService,
} from '../match/matchCountdown.service.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
} from '../match/matchTimer.service.js';
import {
  defaultMatchSubmissionService,
  type MatchSubmissionService,
} from '../match/matchSubmission.service.js';
import {
  defaultMatchProgressionService,
  type MatchProgressionService,
} from '../match/matchProgression.service.js';
import { defaultMatchRematchService } from '../match/matchRematch.service.js';
import { defaultMatchReturnService } from '../match/matchReturn.service.js';
import {
  defaultMatchRevealService,
  type MatchRevealService,
} from '../match/matchReveal.service.js';
import {
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from '../match/submissionArtifact.store.js';

export const MAX_ROOM_CODE_ATTEMPTS = 5;

export const DEFAULT_ROOM_SETTINGS: RoomSettings = roomSettingsSchema.parse({
  difficulty: 'medium',
  rounds: 3,
  roundDurationSeconds: 60,
});

export type RoomsCreatePrismaClient = Pick<PrismaClient, 'room'>;

export type RoomsPrismaClient = Pick<
  PrismaClient,
  'room' | 'roomMembership' | '$transaction'
>;

export interface CreateRoomDeps {
  prisma?: RoomsCreatePrismaClient;
  generateCode?: () => string;
  io?: TypedSocketServer;
}

export interface JoinRoomDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface ResolveJoinRequestDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  lifecycleManager?: RoomLifecycleManager;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface RoomMutationDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  lobbyChatStore?: LobbyChatStore;
  socialRateLimitStore?: SocialRateLimitStore;
  drawingStreamService?: DrawingStreamService;
  matchCountdownService?: MatchCountdownService;
  matchTimerService?: MatchTimerService;
  matchSubmissionService?: MatchSubmissionService;
  matchRevealService?: MatchRevealService;
  matchProgressionService?: MatchProgressionService;
  submissionArtifactStore?: SubmissionArtifactStore;
  lifecycleManager?: RoomLifecycleManager;
  assertActiveSocket?: () => void;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface HostTransferDeps {
  prisma?: RoomsPrismaClient;
  hostTransferStore?: HostTransferStore;
  lifecycleManager?: RoomLifecycleManager;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface RegenerateRoomCodeDeps extends RoomMutationDeps {
  generateCode?: () => string;
}

function isRoomCodeUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    meta?: {
      target?: unknown;
      driverAdapterError?: {
        cause?: {
          constraint?: {
            fields?: unknown;
            index?: unknown;
          };
        };
      };
    };
  };

  if (candidate.code !== 'P2002') {
    return false;
  }

  const target = candidate.meta?.target;
  if (Array.isArray(target) && target.includes('code')) {
    return true;
  }
  if (
    typeof target === 'string' &&
    (target.includes('code') || target.includes('Room_active_code_key'))
  ) {
    return true;
  }

  const constraint = candidate.meta?.driverAdapterError?.cause?.constraint;
  if (Array.isArray(constraint?.fields) && constraint.fields.includes('code')) {
    return true;
  }
  if (
    typeof constraint?.index === 'string' &&
    constraint.index.includes('Room_active_code_key')
  ) {
    return true;
  }

  return false;
}

/**
 * Creates a private room and the host's RoomMembership atomically,
 * retrying up to MAX_ROOM_CODE_ATTEMPTS on active room-code P2002 collisions.
 */
export async function createRoom(
  host: GuestIdentity,
  settings?: RoomSettings,
  deps: CreateRoomDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const generateCode = deps.generateCode ?? generateRoomCode;
  const resolvedSettings = roomSettingsSchema.parse(
    settings ?? DEFAULT_ROOM_SETTINGS,
  );

  for (let attempt = 1; attempt <= MAX_ROOM_CODE_ATTEMPTS; attempt++) {
    const code = generateCode();

    try {
      const created = await prisma.room.create({
        data: {
          code,
          hostId: host.guestId,
          status: 'LOBBY',
          joinOpen: true,
          difficulty: resolvedSettings.difficulty,
          rounds: resolvedSettings.rounds,
          roundDurationSeconds: resolvedSettings.roundDurationSeconds,
          memberships: {
            create: {
              guestId: host.guestId,
              isReady: false,
            },
          },
        },
        include: {
          memberships: true,
        },
      });

      const hostMembership = created.memberships.find(
        (m) => m.guestId === host.guestId,
      );

      const roomState = roomStateSchema.parse({
        id: created.id,
        code: created.code,
        status: created.status,
        settings: {
          difficulty: created.difficulty,
          rounds: created.rounds,
          roundDurationSeconds: created.roundDurationSeconds,
        },
        players: [
          {
            guestId: host.guestId,
            username: host.username,
            avatar: host.avatar,
            isHost: true,
            isReady: hostMembership?.isReady ?? false,
            connectionStatus: 'connected',
            score: 0,
          },
        ],
        hostId: created.hostId,
        joinOpen: created.joinOpen,
        createdAt: created.createdAt.toISOString(),
      });

      const parsedRoom = roomResponseSchema.parse({ room: roomState }).room;
      if (deps.io) {
        await deps.io
          .in(guestChannel(host.guestId))
          .socketsJoin(roomChannel(parsedRoom.id));
      }

      return parsedRoom;
    } catch (error) {
      if (isRoomCodeUniqueViolation(error)) {
        if (attempt < MAX_ROOM_CODE_ATTEMPTS) {
          continue;
        }
        throw new AppError(
          503,
          'INTERNAL_ERROR',
          'Unable to allocate a unique room code. Please try again.',
        );
      }
      throw error;
    }
  }

  throw new AppError(
    503,
    'INTERNAL_ERROR',
    'Unable to allocate a unique room code. Please try again.',
  );
}

function assertRoomAcceptingJoin(
  room: RoomWithActiveMemberships | null,
  requester: Pick<GuestIdentity, 'guestId' | 'username'>,
  nowMs: number,
): asserts room is RoomWithActiveMemberships {
  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (nowMs - room.lastActivityAt.getTime() > LOBBY_INACTIVITY_TTL_MS) {
    throw new AppError(
      409,
      'CONFLICT',
      'This room has expired due to inactivity.',
    );
  }

  if (room.status !== 'LOBBY' || !room.joinOpen) {
    throw new AppError(
      409,
      'CONFLICT',
      'This room is not currently accepting join requests.',
    );
  }

  if (room.memberships.some((m) => m.guestId === requester.guestId)) {
    throw new AppError(409, 'CONFLICT', 'You are already in this room.');
  }

  if (room.memberships.length >= MAX_PLAYERS_PER_ROOM) {
    throw new AppError(409, 'CONFLICT', 'This room is full.');
  }

  const requesterUsernameLower = requester.username.toLowerCase();
  const hasUsernameCollision = room.memberships.some(
    (m) => m.guest.username.toLowerCase() === requesterUsernameLower,
  );
  if (hasUsernameCollision) {
    throw new AppError(
      409,
      'CONFLICT',
      'A player with this username is already in the room.',
    );
  }
}

/**
 * Validates room eligibility and creates a 30-second pending join request.
 * Does not create a RoomMembership; membership is created only on host approval.
 */
export async function requestJoinRoom(
  requester: GuestIdentity,
  code: string,
  deps: JoinRoomDeps = {},
): Promise<PendingJoinRequest> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const normalizedCode = roomCodeSchema.parse(code);

  const room = await prisma.room.findFirst({
    where: {
      code: normalizedCode,
      closedAt: null,
    },
    include: {
      memberships: {
        where: { leftAt: null },
        include: {
          guest: {
            select: {
              id: true,
              username: true,
              avatar: true,
            },
          },
        },
        orderBy: { joinedAt: 'asc' },
      },
    },
  });

  assertRoomAcceptingJoin(room, requester, nowMs);

  const pending = joinRequestStore.createRequest(
    {
      roomId: room.id,
      roomCode: room.code as RoomCode,
      requester,
      onExpire: deps.io
        ? (resolution) => {
            deps.io
              ?.to(guestChannel(resolution.requesterGuestId))
              .emit(
                SOCKET_EVENTS.ROOM_JOIN_EXPIRED,
                roomJoinExpiredPayloadSchema.parse({ joinRequest: resolution }),
              );
          }
        : undefined,
    },
    nowMs,
  );

  if (deps.io) {
    deps.io
      .to(guestChannel(room.hostId))
      .emit(
        SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
        roomJoinRequestedPayloadSchema.parse({ joinRequest: pending }),
      );
  }

  return pending;
}

/**
 * Authorizes the room host, atomically revalidates room state and capacity inside a transaction,
 * creates or reactivates the requester's RoomMembership, and resolves the pending join request.
 */
export async function approveJoinRequest(
  host: GuestIdentity,
  params: JoinRequestParams,
  deps: ResolveJoinRequestDeps = {},
): Promise<ApproveJoinRequestResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, requestId } = joinRequestParamsSchema.parse(params);

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, hostId: true, closedAt: true },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can approve join requests.',
    );
  }

  const handle = joinRequestStore.beginResolution(requestId, nowMs);
  if (!handle) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  if (handle.request.roomId !== roomId) {
    handle.rollback();
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found for this room.',
    );
  }

  try {
    const updatedRoom = await prisma.$transaction(async (tx) => {
      const rawTx = tx as { $queryRaw?: PrismaClient['$queryRaw'] };
      if (typeof rawTx.$queryRaw === 'function') {
        await rawTx.$queryRaw`SELECT id FROM "Room" WHERE id = ${roomId} FOR UPDATE`;
      }

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: {
          memberships: {
            where: { leftAt: null },
            include: {
              guest: {
                select: {
                  id: true,
                  username: true,
                  avatar: true,
                },
              },
            },
            orderBy: { joinedAt: 'asc' },
          },
        },
      });

      if (txRoom && txRoom.hostId !== host.guestId) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Only the room host can approve join requests.',
        );
      }

      assertRoomAcceptingJoin(txRoom, handle.request.requester, nowMs);

      await tx.roomMembership.upsert({
        where: {
          roomId_guestId: {
            roomId,
            guestId: handle.request.requester.guestId,
          },
        },
        create: {
          roomId,
          guestId: handle.request.requester.guestId,
          isReady: false,
          joinedAt: now,
          leftAt: null,
        },
        update: {
          isReady: false,
          joinedAt: now,
          leftAt: null,
        },
      });

      return tx.room.update({
        where: { id: roomId },
        data: { lastActivityAt: now },
        include: {
          memberships: {
            where: { leftAt: null },
            include: {
              guest: {
                select: {
                  id: true,
                  username: true,
                  avatar: true,
                },
              },
            },
            orderBy: { joinedAt: 'asc' },
          },
        },
      });
    });

    handle.commit();

    const resolution = joinRequestResolutionSchema.parse({
      requestId: handle.request.requestId,
      roomId: handle.request.roomId,
      requesterGuestId: handle.request.requester.guestId,
      status: 'APPROVED',
    });

    const response = approveJoinRequestResponseSchema.parse({
      joinRequest: resolution,
      room: mapRoomToState(updatedRoom, (id) =>
        lifecycleManager.getConnectionStatus(id),
      ),
    });

    if (deps.io) {
      await deps.io
        .in(guestChannel(host.guestId))
        .socketsJoin(roomChannel(roomId));
      await deps.io
        .in(guestChannel(resolution.requesterGuestId))
        .socketsJoin(roomChannel(roomId));

      deps.io
        .to(guestChannel(resolution.requesterGuestId))
        .emit(
          SOCKET_EVENTS.ROOM_JOIN_APPROVED,
          roomJoinApprovedPayloadSchema.parse(response),
        );
      emitRoomUpdated(deps.io, roomId, response.room);
    }

    return response;
  } catch (error) {
    handle.rollback(deps.now ? deps.now().getTime() : Date.now());
    throw error;
  }
}

/**
 * Authorizes the room host and rejects a pending join request,
 * imposing a 2-minute cooldown for that (roomId, guestId) pair.
 */
export async function rejectJoinRequest(
  host: GuestIdentity,
  params: JoinRequestParams,
  deps: ResolveJoinRequestDeps = {},
): Promise<RejectJoinRequestResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, requestId } = joinRequestParamsSchema.parse(params);

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, hostId: true, closedAt: true },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can reject join requests.',
    );
  }

  const pending = joinRequestStore.getPendingRequest(requestId, nowMs);
  if (!pending) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  if (pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found for this room.',
    );
  }

  const rejected = joinRequestStore.rejectRequest(requestId, nowMs);
  if (!rejected) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  const response = rejectJoinRequestResponseSchema.parse({
    joinRequest: rejected.resolution,
    cooldownUntil: rejected.cooldownUntil,
  });

  if (deps.io) {
    deps.io
      .to(guestChannel(response.joinRequest.requesterGuestId))
      .emit(
        SOCKET_EVENTS.ROOM_JOIN_REJECTED,
        roomJoinRejectedPayloadSchema.parse(response),
      );
  }

  return response;
}

/**
 * Leaves a room idempotently. Transfers host ownership if the host leaves with
 * one remaining member, or closes the room if no active members remain.
 */
export async function leaveRoom(
  guest: GuestIdentity,
  rawRoomId: string,
  deps: RoomMutationDeps = {},
): Promise<LeaveRoomResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
  const socialRateLimitStore =
    deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
  const drawingStreamService =
    deps.drawingStreamService ?? defaultDrawingStreamService;
  const matchCountdownService =
    deps.matchCountdownService ?? defaultMatchCountdownService;
  const matchTimerService = deps.matchTimerService ?? defaultMatchTimerService;
  const matchSubmissionService =
    deps.matchSubmissionService ?? defaultMatchSubmissionService;
  const matchRevealService =
    deps.matchRevealService ?? defaultMatchRevealService;
  const matchProgressionService =
    deps.matchProgressionService ?? defaultMatchProgressionService;
  const submissionArtifactStore =
    deps.submissionArtifactStore ?? defaultSubmissionArtifactStore;
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });

  const txResult = await matchCountdownService.runWithRoomLock(roomId, () =>
    prisma.$transaction(async (tx) => {
      deps.assertActiveSocket?.();
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom) {
        throw new AppError(404, 'NOT_FOUND', 'Room not found.');
      }

      if (txRoom.closedAt !== null) {
        return {
          closed: true,
          room: null,
          wasActiveMember: false,
          cancelledCountdown: false,
          cancelledMatchId: null as string | null,
          forfeitMatchResult: null as MatchResultPayload | null,
        };
      }

      const activeMembership = txRoom.memberships.find(
        (m) => m.guestId === guest.guestId,
      );
      if (!activeMembership) {
        const priorMembership = await tx.roomMembership.findUnique({
          where: {
            roomId_guestId: {
              roomId,
              guestId: guest.guestId,
            },
          },
        });
        if (!priorMembership) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'You are not a member of this room.',
          );
        }
        return {
          closed: false,
          room: mapRoomToState(txRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
          wasActiveMember: false,
          cancelledCountdown: false,
          cancelledMatchId: null as string | null,
          forfeitMatchResult: null as MatchResultPayload | null,
        };
      }

      deps.assertActiveSocket?.();

      const wasInitialCountdown =
        txRoom.status === 'COUNTDOWN' && !('match' in tx && tx.match);
      let cancelledCountdown = wasInitialCountdown;
      let cancelledMatchId: string | null = null;
      let forfeitMatchResult: MatchResultPayload | null = null;
      let forfeitedRoundNumber: number | undefined;

      if ('match' in tx && tx.match) {
        const latestMatch = await (tx.match as PrismaClient['match']).findFirst(
          {
            where: { roomId },
            orderBy: { createdAt: 'desc' },
          },
        );
        if (latestMatch) {
          if (
            latestMatch.status === 'COUNTDOWN' &&
            latestMatch.currentRoundNumber === 0
          ) {
            cancelledCountdown = true;
            cancelledMatchId = latestMatch.id;
            await (tx.match as PrismaClient['match']).update({
              where: { id: latestMatch.id },
              data: { status: 'INTERRUPTED' },
            });
          } else if (
            (latestMatch.status === 'COUNTDOWN' &&
              latestMatch.currentRoundNumber > 0) ||
            latestMatch.status === 'ROUND_ACTIVE' ||
            latestMatch.status === 'EVALUATING' ||
            latestMatch.status === 'ROUND_RESULT' ||
            latestMatch.status === 'SUDDEN_DEATH'
          ) {
            const totalRegularRounds = txRoom.rounds === 5 ? 5 : 3;
            const machineState: MatchMachineState = {
              matchId: latestMatch.id,
              roomId,
              status: latestMatch.status as MatchMachineState['status'],
              totalRegularRounds,
              currentRoundNumber: latestMatch.currentRoundNumber,
              playerOneGuestId: latestMatch.playerOneGuestId,
              playerTwoGuestId: latestMatch.playerTwoGuestId,
              playerOneScore: latestMatch.playerOneScore,
              playerTwoScore: latestMatch.playerTwoScore,
              playerOneReady: true,
              playerTwoReady: true,
              winnerGuestId: latestMatch.winnerGuestId,
              forfeitedByGuestId: null,
              interruptedReason: null,
              activeRound: null,
            };
            const nextState = forfeitMatch(machineState, {
              disconnectedGuestId: guest.guestId,
            });
            await (tx.match as PrismaClient['match']).update({
              where: { id: latestMatch.id },
              data: {
                status: nextState.status,
                winnerGuestId: nextState.winnerGuestId,
                completedAt: now,
              },
            });
            const regularRoundsCompleted = Math.min(
              latestMatch.currentRoundNumber,
              totalRegularRounds,
            );
            const suddenDeathRoundsPlayed = Math.max(
              0,
              latestMatch.currentRoundNumber - totalRegularRounds,
            );
            forfeitMatchResult = matchResultPayloadSchema.parse({
              roomId,
              matchId: latestMatch.id,
              status: nextState.status,
              winnerGuestId: nextState.winnerGuestId,
              players: [
                {
                  guestId: latestMatch.playerOneGuestId,
                  totalScore: latestMatch.playerOneScore,
                },
                {
                  guestId: latestMatch.playerTwoGuestId,
                  totalScore: latestMatch.playerTwoScore,
                },
              ],
              regularRoundsCompleted,
              suddenDeathRoundsPlayed,
              completedAt: now.toISOString(),
            });
            forfeitedRoundNumber = latestMatch.currentRoundNumber;
          }
        }
      }

      await tx.roomMembership.update({
        where: {
          roomId_guestId: {
            roomId,
            guestId: guest.guestId,
          },
        },
        data: {
          leftAt: now,
          isReady: false,
        },
      });

      const remainingMembers = txRoom.memberships.filter(
        (m) => m.guestId !== guest.guestId,
      );

      if (remainingMembers.length === 0) {
        await tx.room.update({
          where: { id: roomId },
          data: {
            closedAt: now,
            lastActivityAt: now,
          },
        });
        deps.assertActiveSocket?.();
        return {
          closed: true,
          room: null,
          wasActiveMember: true,
          cancelledCountdown,
          cancelledMatchId,
          forfeitMatchResult,
        };
      }

      if (cancelledCountdown) {
        await tx.roomMembership.updateMany({
          where: { roomId, leftAt: null },
          data: { isReady: false },
        });
      }

      const nextHostId =
        txRoom.hostId === guest.guestId
          ? remainingMembers[0]!.guestId
          : txRoom.hostId;

      const updatedRoom = await tx.room.update({
        where: { id: roomId },
        data: {
          hostId: nextHostId,
          ...(cancelledCountdown
            ? { status: 'LOBBY' }
            : forfeitMatchResult
              ? { status: forfeitMatchResult.status }
              : {}),
          lastActivityAt: now,
        },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      deps.assertActiveSocket?.();

      return {
        closed: false,
        room: mapRoomToState(
          updatedRoom,
          (id) => lifecycleManager.getConnectionStatus(id),
          forfeitedRoundNumber !== undefined
            ? { currentRoundNumber: forfeitedRoundNumber }
            : undefined,
        ),
        wasActiveMember: true,
        cancelledCountdown,
        cancelledMatchId,
        forfeitMatchResult,
      };
    }),
  );

  if (txResult.wasActiveMember) {
    lifecycleManager.clearRoomState(
      roomId,
      txResult.closed ? undefined : guest.guestId,
    );
    const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);
    if (cancelledTransfer && deps.io) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }
  }

  if (txResult.wasActiveMember) {
    const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);
    if (cancelledTransfer && deps.io) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }
  }

  if (txResult.closed) {
    matchCountdownService.clearRoom(roomId);
    matchTimerService.clearRoom(roomId);
    matchSubmissionService.clearRoom(roomId);
    matchRevealService.clearRoom(roomId);
    matchProgressionService.clearRoom(roomId);
    defaultMatchRematchService.clearRoom(roomId);
    defaultMatchReturnService.clearRoom(roomId);
    submissionArtifactStore.clearRoom?.(roomId);
    joinRequestStore.cancelRequestsByRoom(roomId);
    lobbyChatStore.clearRoom(roomId);
    socialRateLimitStore.clearRoom(roomId);
    drawingStreamService.clearRoom(roomId);
    if (deps.io && txResult.wasActiveMember) {
      deps.io
        .to(roomChannel(roomId))
        .emit(
          SOCKET_EVENTS.ROOM_CLOSED,
          roomClosedPayloadSchema.parse({ roomId, reason: 'empty' }),
        );
      await deps.io.in(roomChannel(roomId)).socketsLeave(roomChannel(roomId));
    }
  } else if (txResult.room && txResult.wasActiveMember) {
    defaultMatchRematchService.clearRoom(roomId);
    defaultMatchReturnService.clearRoom(roomId);
    if (txResult.forfeitMatchResult) {
      matchCountdownService.clearRoom(roomId);
      matchTimerService.clearRoom(roomId);
    }
    if (txResult.cancelledCountdown) {
      matchCountdownService.emitCancelledCountdown(
        roomId,
        txResult.cancelledMatchId,
        { io: deps.io, now: deps.now },
      );
    }
    if (deps.io) {
      await deps.io
        .in(guestChannel(guest.guestId))
        .socketsLeave(roomChannel(roomId));
      emitRoomUpdated(deps.io, roomId, txResult.room);
      if (txResult.forfeitMatchResult) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.MATCH_RESULT, txResult.forfeitMatchResult);
      }
    }
  }

  return leaveRoomResponseSchema.parse({
    roomId,
    closed: txResult.closed,
    room: txResult.room,
  });
}

/**
 * Allows the room host to kick another active member while in LOBBY.
 * Resets remaining player's readiness if the kicked player was ready.
 */
export async function kickPlayer(
  host: GuestIdentity,
  rawRoomId: string,
  rawTargetGuestId: string,
  deps: RoomMutationDeps = {},
): Promise<KickPlayerResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { guestId: targetGuestId } = kickPlayerRequestSchema.parse({
    guestId: rawTargetGuestId,
  });

  if (targetGuestId === host.guestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'You cannot kick yourself from the room.',
    );
  }

  const roomState = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom || txRoom.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.hostId !== host.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can kick players.',
      );
    }

    if (txRoom.status !== 'LOBBY') {
      throw new AppError(
        409,
        'CONFLICT',
        'Players can only be kicked while in the lobby.',
      );
    }

    const targetMembership = txRoom.memberships.find(
      (m) => m.guestId === targetGuestId,
    );
    if (!targetMembership) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Player is not an active member of this room.',
      );
    }

    await tx.roomMembership.update({
      where: {
        roomId_guestId: {
          roomId,
          guestId: targetGuestId,
        },
      },
      data: {
        leftAt: now,
        isReady: false,
      },
    });

    if (targetMembership.isReady) {
      const remainingMembers = txRoom.memberships.filter(
        (m) => m.guestId !== targetGuestId,
      );
      for (const member of remainingMembers) {
        if (member.isReady) {
          await tx.roomMembership.update({
            where: {
              roomId_guestId: {
                roomId,
                guestId: member.guestId,
              },
            },
            data: {
              isReady: false,
            },
          });
        }
      }
    }

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom, (id) =>
      lifecycleManager.getConnectionStatus(id),
    );
  });

  lifecycleManager.clearRoomState(roomId, targetGuestId);
  const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);

  if (deps.io) {
    if (cancelledTransfer) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }

    if (cancelledTransfer) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }

    await deps.io
      .in(guestChannel(targetGuestId))
      .socketsLeave(roomChannel(roomId));
    deps.io
      .to(guestChannel(targetGuestId))
      .emit(
        SOCKET_EVENTS.ROOM_KICKED,
        roomKickedPayloadSchema.parse({ roomId }),
      );
    emitRoomUpdated(deps.io, roomId, roomState);
  }

  return kickPlayerResponseSchema.parse({
    kickedGuestId: targetGuestId,
    room: roomState,
  });
}

/**
 * Allows the room host to regenerate the room code in LOBBY,
 * invalidating the old code and cancelling pending join requests for the room.
 */
export async function regenerateRoomCode(
  host: GuestIdentity,
  rawRoomId: string,
  deps: RegenerateRoomCodeDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const generateCode = deps.generateCode ?? generateRoomCode;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });

  let roomState: RoomState | null = null;

  for (let attempt = 1; attempt <= MAX_ROOM_CODE_ATTEMPTS; attempt++) {
    const code = generateCode();

    try {
      roomState = await prisma.$transaction(async (tx) => {
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (!txRoom || txRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }

        if (txRoom.hostId !== host.guestId) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Only the room host can regenerate the room code.',
          );
        }

        if (txRoom.status !== 'LOBBY') {
          throw new AppError(
            409,
            'CONFLICT',
            'Room code can only be regenerated while in the lobby.',
          );
        }

        const updatedRoom = await tx.room.update({
          where: { id: roomId },
          data: {
            code,
            lastActivityAt: now,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        return mapRoomToState(updatedRoom, (id) =>
          lifecycleManager.getConnectionStatus(id),
        );
      });
      break;
    } catch (error) {
      if (isRoomCodeUniqueViolation(error)) {
        if (attempt < MAX_ROOM_CODE_ATTEMPTS) {
          continue;
        }
        throw new AppError(
          503,
          'INTERNAL_ERROR',
          'Unable to allocate a unique room code. Please try again.',
        );
      }
      throw error;
    }
  }

  if (!roomState) {
    throw new AppError(
      503,
      'INTERNAL_ERROR',
      'Unable to allocate a unique room code. Please try again.',
    );
  }

  joinRequestStore.cancelRequestsByRoom(roomId);

  if (deps.io) {
    emitRoomUpdated(deps.io, roomId, roomState);
  }

  return roomState;
}

/**
 * Allows the room host to enable or disable joining while in LOBBY.
 */
export async function setRoomJoinOpen(
  host: GuestIdentity,
  rawRoomId: string,
  rawJoinOpen: boolean,
  deps: RoomMutationDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { joinOpen } = setRoomJoinOpenRequestSchema.parse({
    joinOpen: rawJoinOpen,
  });

  const roomState = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom || txRoom.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.hostId !== host.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can update room access.',
      );
    }

    if (txRoom.status !== 'LOBBY') {
      throw new AppError(
        409,
        'CONFLICT',
        'Room access can only be changed while in the lobby.',
      );
    }

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        joinOpen,
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom, (id) =>
      lifecycleManager.getConnectionStatus(id),
    );
  });

  if (deps.io) {
    emitRoomUpdated(deps.io, roomId, roomState);
  }

  return roomState;
}

/**
 * Initiates a confirmed manual host transfer in LOBBY to the other active room member.
 * Only one pending transfer may exist per room.
 */
export async function requestHostTransfer(
  host: GuestIdentity,
  rawRoomId: string,
  rawTargetGuestId: string,
  deps: HostTransferDeps = {},
): Promise<PendingHostTransfer> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { targetGuestId } = requestHostTransferBodySchema.parse({
    targetGuestId: rawTargetGuestId,
  });

  if (targetGuestId === host.guestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'You cannot transfer host ownership to yourself.',
    );
  }

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: ACTIVE_MEMBERSHIPS_INCLUDE,
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can initiate a host transfer.',
    );
  }

  if (room.status !== 'LOBBY') {
    throw new AppError(
      409,
      'CONFLICT',
      'Host transfer is only permitted while in the lobby.',
    );
  }

  const targetActive = room.memberships.some(
    (m) => m.guestId === targetGuestId,
  );
  if (!targetActive) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Target player is not an active member of this room.',
    );
  }

  const pending = hostTransferStore.createTransfer(
    {
      roomId,
      fromHostGuestId: host.guestId,
      toGuestId: targetGuestId,
      onExpire: deps.io
        ? (resolution) => {
            deps.io?.to(roomChannel(roomId)).emit(
              SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
              roomHostTransferExpiredPayloadSchema.parse({
                hostTransfer: resolution,
              }),
            );
          }
        : undefined,
    },
    nowMs,
  );

  if (deps.io) {
    deps.io.to(guestChannel(targetGuestId)).emit(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
      roomHostTransferRequestedPayloadSchema.parse({
        hostTransfer: pending,
      }),
    );
  }

  return hostTransferResponseSchema.parse({ hostTransfer: pending })
    .hostTransfer;
}

/**
 * Allows the intended target member to accept a pending host transfer,
 * atomically updating Room.hostId inside a locked transaction.
 */
export async function acceptHostTransfer(
  guest: GuestIdentity,
  params: HostTransferParams,
  deps: HostTransferDeps = {},
): Promise<AcceptHostTransferResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, transferId } = hostTransferParamsSchema.parse(params);

  const pending = hostTransferStore.getPendingTransfer(transferId, nowMs);
  if (!pending || pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (pending.toGuestId !== guest.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the invited player can respond to this host transfer.',
    );
  }

  const handle = hostTransferStore.beginResolution(transferId, nowMs);
  if (!handle) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (handle.transfer.roomId !== roomId) {
    handle.rollback(deps.now ? deps.now().getTime() : Date.now());
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found for this room.',
    );
  }

  try {
    const updatedRoom = await prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null) {
        throw new AppError(404, 'NOT_FOUND', 'Room not found.');
      }

      if (txRoom.status !== 'LOBBY') {
        throw new AppError(
          409,
          'CONFLICT',
          'Host transfer is only permitted while in the lobby.',
        );
      }

      if (txRoom.hostId !== handle.transfer.fromHostGuestId) {
        throw new AppError(409, 'CONFLICT', 'Room host has already changed.');
      }

      const targetStillActive = txRoom.memberships.some(
        (m) => m.guestId === guest.guestId,
      );
      if (!targetStillActive) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You are no longer an active member of this room.',
        );
      }

      const hostStillActive = txRoom.memberships.some(
        (m) => m.guestId === handle.transfer.fromHostGuestId,
      );
      if (!hostStillActive) {
        throw new AppError(
          409,
          'CONFLICT',
          'Original host is no longer in this room.',
        );
      }

      return tx.room.update({
        where: { id: roomId },
        data: {
          hostId: guest.guestId,
          lastActivityAt: now,
        },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
    });

    handle.commit();
    lifecycleManager.clearTempHost(roomId);

    const resolution = hostTransferResolutionSchema.parse({
      transferId: handle.transfer.transferId,
      roomId: handle.transfer.roomId,
      fromHostGuestId: handle.transfer.fromHostGuestId,
      toGuestId: handle.transfer.toGuestId,
      status: 'ACCEPTED',
    });

    const response = acceptHostTransferResponseSchema.parse({
      hostTransfer: resolution,
      room: mapRoomToState(updatedRoom, (id) =>
        lifecycleManager.getConnectionStatus(id),
      ),
    });

    if (deps.io) {
      deps.io
        .to(roomChannel(roomId))
        .emit(
          SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
          roomHostTransferAcceptedPayloadSchema.parse(response),
        );
      emitRoomUpdated(deps.io, roomId, response.room);
    }

    return response;
  } catch (error) {
    handle.rollback(deps.now ? deps.now().getTime() : Date.now());
    throw error;
  }
}

/**
 * Allows the intended target member to decline a pending host transfer,
 * leaving the current host unchanged.
 */
export async function declineHostTransfer(
  guest: GuestIdentity,
  params: HostTransferParams,
  deps: HostTransferDeps = {},
): Promise<DeclineHostTransferResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, transferId } = hostTransferParamsSchema.parse(params);

  const pending = hostTransferStore.getPendingTransfer(transferId, nowMs);
  if (!pending || pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (pending.toGuestId !== guest.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the invited player can respond to this host transfer.',
    );
  }

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, closedAt: true },
  });
  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  const declined = hostTransferStore.declineTransfer(transferId, nowMs);
  if (!declined) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  const response = declineHostTransferResponseSchema.parse({
    hostTransfer: declined,
  });

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
        roomHostTransferDeclinedPayloadSchema.parse(response),
      );
  }

  return response;
}

/**
 * Returns the authenticated guest's active, non-closed room, or null if not in any room.
 */
export async function getCurrentRoom(
  guest: GuestIdentity,
  deps: RoomMutationDeps = {},
): Promise<RoomState | null> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;

  const memberships = await prisma.roomMembership.findMany({
    where: {
      guestId: guest.guestId,
      leftAt: null,
      room: { closedAt: null },
    },
    orderBy: { joinedAt: 'desc' },
    select: { roomId: true },
  });

  const activeMembership = memberships[0];
  if (!activeMembership) {
    return null;
  }

  const room = await prisma.room.findUnique({
    where: { id: activeMembership.roomId },
    include: ACTIVE_MEMBERSHIPS_INCLUDE,
  });

  if (!room || room.closedAt !== null) {
    return null;
  }

  let currentRoundNumber: number | undefined;
  if (room.status !== 'LOBBY' && 'match' in prisma && prisma.match) {
    const latestMatch = await (prisma.match as PrismaClient['match']).findFirst(
      {
        where: { roomId: room.id },
        orderBy: { createdAt: 'desc' },
        select: { currentRoundNumber: true },
      },
    );
    if (latestMatch) {
      currentRoundNumber = latestMatch.currentRoundNumber;
    }
  }

  return mapRoomToState(
    room,
    (id) => lifecycleManager.getConnectionStatus(id),
    currentRoundNumber !== undefined ? { currentRoundNumber } : undefined,
  );
}

/**
 * Allows the room host to update room settings in LOBBY.
 * Resets both players' readiness if both were ready when settings change.
 */
export async function updateRoomSettings(
  host: GuestIdentity,
  rawRoomId: string,
  rawSettings: RoomSettings,
  deps: RoomMutationDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { settings } = updateRoomSettingsRequestSchema.parse({
    settings: rawSettings,
  });

  const roomState = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom || txRoom.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.hostId !== host.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can update room settings.',
      );
    }

    if (txRoom.status !== 'LOBBY') {
      throw new AppError(
        409,
        'CONFLICT',
        'Room settings can only be changed while in the lobby.',
      );
    }

    const settingsChanged =
      txRoom.difficulty !== settings.difficulty ||
      txRoom.rounds !== settings.rounds ||
      txRoom.roundDurationSeconds !== settings.roundDurationSeconds;

    if (
      settingsChanged &&
      txRoom.memberships.length === MAX_PLAYERS_PER_ROOM &&
      txRoom.memberships.every((m) => m.isReady)
    ) {
      for (const member of txRoom.memberships) {
        await tx.roomMembership.update({
          where: {
            roomId_guestId: {
              roomId,
              guestId: member.guestId,
            },
          },
          data: {
            isReady: false,
          },
        });
      }
    }

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        difficulty: settings.difficulty,
        rounds: settings.rounds,
        roundDurationSeconds: settings.roundDurationSeconds,
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom, (id) =>
      lifecycleManager.getConnectionStatus(id),
    );
  });

  if (deps.io) {
    emitRoomUpdated(deps.io, roomId, roomState);
  }

  return roomState;
}

/**
 * Sets the authenticated active member's readiness in LOBBY under room-level lock.
 */
export async function setPlayerReady(
  guest: GuestIdentity,
  rawRoomId: string,
  rawIsReady: boolean,
  deps: RoomMutationDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;
  const matchCountdownService =
    deps.matchCountdownService ?? defaultMatchCountdownService;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { isReady } = setPlayerReadyRequestSchema.parse({
    isReady: rawIsReady,
  });

  const { roomState, changed, cancelledCountdown, cancelledMatchId } =
    await matchCountdownService.runWithRoomLock(roomId, () =>
      prisma.$transaction(async (tx) => {
        deps.assertActiveSocket?.();
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (!txRoom || txRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }

        if (txRoom.status !== 'LOBBY' && txRoom.status !== 'COUNTDOWN') {
          throw new AppError(
            409,
            'CONFLICT',
            'Readiness can only be changed while in the lobby.',
          );
        }

        const activeMembership = txRoom.memberships.find(
          (m) => m.guestId === guest.guestId,
        );
        if (!activeMembership) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Only active room members can change readiness.',
          );
        }

        if (txRoom.status === 'COUNTDOWN') {
          if (isReady) {
            throw new AppError(
              409,
              'CONFLICT',
              'Match countdown is already in progress.',
            );
          }

          deps.assertActiveSocket?.();

          let matchIdToCancel: string | null = null;
          if ('match' in tx && tx.match) {
            const activeMatch = await (
              tx.match as PrismaClient['match']
            ).findFirst({
              where: { roomId, status: 'COUNTDOWN' },
              orderBy: { createdAt: 'desc' },
            });
            if (activeMatch) {
              matchIdToCancel = activeMatch.id;
              await (tx.match as PrismaClient['match']).update({
                where: { id: activeMatch.id },
                data: { status: 'INTERRUPTED' },
              });
            }
          }

          await tx.roomMembership.updateMany({
            where: { roomId, leftAt: null },
            data: { isReady: false },
          });

          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: {
              status: 'LOBBY',
              lastActivityAt: now,
            },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });

          deps.assertActiveSocket?.();

          return {
            roomState: mapRoomToState(updatedRoom, (id) =>
              lifecycleManager.getConnectionStatus(id),
            ),
            changed: true,
            cancelledCountdown: true,
            cancelledMatchId: matchIdToCancel,
          };
        }

        if (activeMembership.isReady === isReady) {
          return {
            roomState: mapRoomToState(txRoom, (id) =>
              lifecycleManager.getConnectionStatus(id),
            ),
            changed: false,
            cancelledCountdown: false,
            cancelledMatchId: null as string | null,
          };
        }

        deps.assertActiveSocket?.();

        await tx.roomMembership.update({
          where: {
            roomId_guestId: {
              roomId,
              guestId: guest.guestId,
            },
          },
          data: {
            isReady,
          },
        });

        const updatedRoom = await tx.room.update({
          where: { id: roomId },
          data: {
            lastActivityAt: now,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        deps.assertActiveSocket?.();

        return {
          roomState: mapRoomToState(updatedRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
          changed: true,
          cancelledCountdown: false,
          cancelledMatchId: null as string | null,
        };
      }),
    );

  if (cancelledCountdown) {
    matchCountdownService.emitCancelledCountdown(roomId, cancelledMatchId, {
      io: deps.io,
      now: deps.now,
    });
  }

  if (changed) {
    emitRoomUpdated(deps.io, roomId, roomState);
  }

  return roomState;
}

/**
 * Returns ephemeral lobby chat history for an active room member.
 */
export async function getLobbyChatHistory(
  guest: GuestIdentity,
  rawRoomId: string,
  deps: RoomMutationDeps = {},
): Promise<ChatHistoryResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: ACTIVE_MEMBERSHIPS_INCLUDE,
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  const isActiveMember = room.memberships.some(
    (m) => m.guestId === guest.guestId,
  );
  if (!isActiveMember) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only active room members can view lobby chat.',
    );
  }

  return chatHistoryResponseSchema.parse({
    messages: lobbyChatStore.getMessages(roomId),
  });
}

/**
 * Validates room membership, message text, and 3-second rate limit,
 * stores the ephemeral lobby message, and broadcasts chat:message to the room.
 */
export async function sendLobbyChatMessage(
  sender: GuestIdentity,
  rawRoomId: string,
  rawText: string,
  deps: RoomMutationDeps = {},
): Promise<ChatMessageResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
  const nowMs = (deps.now ? deps.now() : new Date()).getTime();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { text } = sendChatMessageRequestSchema.parse({ text: rawText });

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: ACTIVE_MEMBERSHIPS_INCLUDE,
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (
    !TEXT_CHAT_ALLOWED_STATUSES.includes(
      room.status as (typeof TEXT_CHAT_ALLOWED_STATUSES)[number],
    )
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      'Free-text chat is only available in the lobby and results screens.',
    );
  }

  const isActiveMember = room.memberships.some(
    (m) => m.guestId === sender.guestId,
  );
  if (!isActiveMember) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only active room members can send chat messages.',
    );
  }

  deps.assertActiveSocket?.();

  const message: LobbyChatMessage = lobbyChatStore.addMessage(
    roomId,
    sender,
    text,
    nowMs,
  );

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.CHAT_MESSAGE,
        chatMessagePayloadSchema.parse({ message }),
      );
  }

  return chatMessageResponseSchema.parse({ message });
}
