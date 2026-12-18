import type { Server as HttpServer } from 'node:http';
import {
  chatSendPayloadSchema,
  gameStartPayloadSchema,
  IN_ROUND_ALLOWED_STATUSES,
  playerReadyPayloadSchema,
  playerUpdatedPayloadSchema,
  presetSendPayloadSchema,
  REACTION_ALLOWED_STATUSES,
  reactionSendPayloadSchema,
  rematchRequestPayloadSchema,
  resultsReturnRequestPayloadSchema,
  SOCKET_EVENTS,
  SOCKET_MAX_HTTP_BUFFER_SIZE,
  TEXT_CHAT_ALLOWED_STATUSES,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { Server as SocketIOServer, type DefaultEventsMap } from 'socket.io';
import { AppError } from '../middleware/errorHandler.js';
import type { GuestPrismaClient } from '../modules/guest/guest.service.js';
import {
  defaultDrawingStreamService,
  type DrawingStreamService,
  type RoundAuthorizationContext,
  type RoundAuthorizationPrismaClient,
} from '../modules/drawing/drawingStream.service.js';
import {
  defaultMatchCountdownService,
  type CountdownCompletedContext,
  type MatchCountdownPrismaClient,
  type MatchCountdownService,
} from '../modules/match/matchCountdown.service.js';
import {
  defaultMatchRecoveryService,
  type MatchRecoveryPrismaClient,
  type MatchRecoveryService,
} from '../modules/match/matchRecovery.service.js';
import {
  defaultMatchRematchService,
  type MatchRematchService,
  type RematchPrismaClient,
} from '../modules/match/matchRematch.service.js';
import {
  defaultMatchReturnService,
  type MatchReturnPrismaClient,
  type MatchReturnService,
} from '../modules/match/matchReturn.service.js';
import {
  defaultMatchSubmissionService,
  type MatchSubmissionPrismaClient,
  type MatchSubmissionService,
  type RoundFinalizedContext,
} from '../modules/match/matchSubmission.service.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
} from '../modules/match/matchTimer.service.js';
import {
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from '../modules/match/submissionArtifact.store.js';
import {
  defaultHostTransferStore,
  type HostTransferStore,
} from '../modules/rooms/hostTransfer.store.js';
import {
  defaultJoinRequestStore,
  type JoinRequestStore,
} from '../modules/rooms/joinRequests.store.js';
import {
  defaultLobbyChatStore,
  type LobbyChatStore,
} from '../modules/rooms/lobbyChat.store.js';
import { authorizeRoomMember } from '../modules/rooms/room.authorization.js';
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
  type RoomLifecyclePrismaClient,
} from '../modules/rooms/roomLifecycle.manager.js';
import {
  getCurrentRoom,
  leaveRoom,
  sendLobbyChatMessage,
  setPlayerReady,
  type RoomsPrismaClient,
} from '../modules/rooms/rooms.service.js';
import {
  defaultSocialRateLimitStore,
  sendInRoundPreset,
  sendMatchReaction,
  type SocialRateLimitStore,
} from '../modules/rooms/social.service.js';
import {
  authorizeSocketRoomCommand,
  getAuthenticatedSocketGuest,
  toSocketErrorResponse,
} from './authorization.js';
import {
  guestChannel,
  roomChannel,
  type TypedSocketServer,
} from './channels.js';
import { createSocketAuthMiddleware, type SocketData } from './middleware.js';

export { guestChannel, roomChannel, type TypedSocketServer };

const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export interface CreateSocketServerOptions {
  clientOrigin?: string;
  prisma?: GuestPrismaClient &
    Partial<
      RoomLifecyclePrismaClient &
        RoundAuthorizationPrismaClient &
        MatchCountdownPrismaClient &
        MatchSubmissionPrismaClient &
        RematchPrismaClient &
        MatchReturnPrismaClient
    >;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  lobbyChatStore?: LobbyChatStore;
  socialRateLimitStore?: SocialRateLimitStore;
  drawingStreamService?: DrawingStreamService;
  matchCountdownService?: MatchCountdownService;
  matchTimerService?: MatchTimerService;
  matchSubmissionService?: MatchSubmissionService;
  matchRecoveryService?: MatchRecoveryService;
  matchRematchService?: MatchRematchService;
  matchReturnService?: MatchReturnService;
  submissionArtifactStore?: SubmissionArtifactStore;
  onCountdownCompleted?: (
    context: CountdownCompletedContext,
  ) => void | Promise<void>;
  onRoundFinalized?: (context: RoundFinalizedContext) => void | Promise<void>;
  roundAuth?: RoundAuthorizationContext;
  lifecycleManager?: RoomLifecycleManager;
}

/**
 * Attaches an authenticated, typed Socket.IO server to the shared HTTP server.
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketServer {
  const clientOrigin = options.clientOrigin ?? DEFAULT_CLIENT_ORIGIN;
  const joinRequestStore = options.joinRequestStore ?? defaultJoinRequestStore;
  const hostTransferStore =
    options.hostTransferStore ?? defaultHostTransferStore;
  const lobbyChatStore = options.lobbyChatStore ?? defaultLobbyChatStore;
  const socialRateLimitStore =
    options.socialRateLimitStore ?? defaultSocialRateLimitStore;
  const drawingStreamService =
    options.drawingStreamService ?? defaultDrawingStreamService;
  const matchCountdownService =
    options.matchCountdownService ?? defaultMatchCountdownService;
  const matchTimerService =
    options.matchTimerService ?? defaultMatchTimerService;
  const matchSubmissionService =
    options.matchSubmissionService ?? defaultMatchSubmissionService;
  const matchRecoveryService =
    options.matchRecoveryService ?? defaultMatchRecoveryService;
  const matchRematchService =
    options.matchRematchService ?? defaultMatchRematchService;
  const matchReturnService =
    options.matchReturnService ?? defaultMatchReturnService;
  const submissionArtifactStore =
    options.submissionArtifactStore ?? defaultSubmissionArtifactStore;
  const roundAuth = options.roundAuth;
  const lifecycleManager =
    options.lifecycleManager ?? defaultRoomLifecycleManager;
  const lifecyclePrisma =
    options.prisma !== undefined
      ? 'room' in options.prisma &&
        options.prisma.room &&
        'roomMembership' in options.prisma &&
        options.prisma.roomMembership &&
        '$transaction' in options.prisma &&
        options.prisma.$transaction
        ? (options.prisma as RoomLifecyclePrismaClient)
        : ({
            room: undefined,
            roomMembership:
              'roomMembership' in options.prisma
                ? options.prisma.roomMembership
                : undefined,
            $transaction: undefined,
          } as unknown as RoomLifecyclePrismaClient)
      : undefined;

  const io: TypedSocketServer = new SocketIOServer<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
  >(httpServer, {
    cors: {
      origin: clientOrigin,
      credentials: true,
    },
    maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_SIZE,
  });

  io.use(createSocketAuthMiddleware({ prisma: options.prisma }));

  io.on('connection', async (socket) => {
    let guestId: string;
    try {
      guestId = getAuthenticatedSocketGuest(socket).guestId;
    } catch {
      socket.disconnect(true);
      return;
    }

    socket.on('disconnect', (reason) => {
      void lifecycleManager
        .handleSocketDisconnected(guestId, socket.id, {
          prisma: lifecyclePrisma,
          joinRequestStore,
          hostTransferStore,
          lobbyChatStore,
          socialRateLimitStore,
          drawingStreamService,
          io,
          onMatchGraceExpired: async (roomId, disconnectedGuestId) => {
            await matchRecoveryService.forfeitOnGraceExpiry(
              roomId,
              disconnectedGuestId,
              {
                prisma: options.prisma as MatchRecoveryPrismaClient | undefined,
                io,
                lifecycleManager,
                matchCountdownService,
                matchTimerService,
                matchSubmissionService,
              },
            );
          },
        })
        .catch((error) => {
          console.error(
            `[socket] error handling disconnect for guest ${guestId}:`,
            error,
          );
        });

      console.info(
        `[socket] disconnected: ${socket.id} (guest: ${guestId}, ${reason})`,
      );
    });

    socket.on(SOCKET_EVENTS.PLAYER_READY, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const parsed = playerReadyPayloadSchema.parse(payload);
        const roomsPrisma = lifecyclePrisma as RoomsPrismaClient | undefined;

        const updatedPlayer = await lifecycleManager.runWithGuestLock(
          guest.guestId,
          async () => {
            const assertActiveSocket = () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
            assertActiveSocket();

            let targetRoomId = parsed.roomId;
            if (!targetRoomId) {
              const currentRoom = await getCurrentRoom(guest, {
                prisma: roomsPrisma,
                lifecycleManager,
              });
              if (!currentRoom) {
                throw new AppError(
                  404,
                  'NOT_FOUND',
                  'You are not currently in an active room.',
                );
              }
              targetRoomId = currentRoom.id;
            }

            await authorizeRoomMember(roomsPrisma, guest, targetRoomId, {
              allowedStatuses: ['LOBBY', 'COUNTDOWN'],
            });
            assertActiveSocket();

            const updatedRoom = await setPlayerReady(
              guest,
              targetRoomId,
              parsed.isReady,
              {
                prisma: roomsPrisma,
                lifecycleManager,
                matchCountdownService,
                assertActiveSocket,
                io,
              },
            );
            const player = updatedRoom.players.find(
              (entry) => entry.guestId === guest.guestId,
            );
            if (!player) {
              throw new AppError(
                403,
                'FORBIDDEN',
                'Only active room members can change readiness.',
              );
            }
            return player;
          },
        );

        ack?.({
          ok: true,
          data: playerUpdatedPayloadSchema.parse({ player: updatedPlayer }),
        });
      } catch (error) {
        ack?.(
          toSocketErrorResponse(error, 'Unable to update readiness status.'),
        );
      }
    });

    socket.on(SOCKET_EVENTS.ROOM_LEAVE, async (ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const roomsPrisma = lifecyclePrisma as RoomsPrismaClient | undefined;

        await lifecycleManager.runWithGuestLock(guest.guestId, async () => {
          const assertActiveSocket = () =>
            lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
          assertActiveSocket();

          const currentRoom = await getCurrentRoom(guest, {
            prisma: roomsPrisma,
            lifecycleManager,
          });
          if (!currentRoom) {
            throw new AppError(
              404,
              'NOT_FOUND',
              'You are not currently in an active room.',
            );
          }

          await authorizeRoomMember(roomsPrisma, guest, currentRoom.id);
          assertActiveSocket();

          await leaveRoom(guest, currentRoom.id, {
            prisma: roomsPrisma,
            joinRequestStore,
            hostTransferStore,
            lobbyChatStore,
            socialRateLimitStore,
            drawingStreamService,
            matchCountdownService,
            lifecycleManager,
            assertActiveSocket,
            io,
          });
        });
        ack?.({ ok: true });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to leave room.'));
      }
    });

    socket.on(SOCKET_EVENTS.GAME_START, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const parsed = gameStartPayloadSchema.parse(payload);
        const countdownPrisma = options.prisma as
          MatchCountdownPrismaClient | undefined;
        const roomsPrisma = lifecyclePrisma as RoomsPrismaClient | undefined;

        await lifecycleManager.runWithGuestLock(guest.guestId, async () => {
          const assertActiveSocket = () =>
            lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
          assertActiveSocket();

          await authorizeRoomMember(roomsPrisma, guest, parsed.roomId, {
            allowedStatuses: ['LOBBY'],
          });
          assertActiveSocket();

          await matchCountdownService.startInitialCountdown(
            guest,
            parsed.roomId,
            {
              prisma: countdownPrisma,
              lifecycleManager,
              assertActiveSocket,
              io,
              onCountdownCompleted: options.onCountdownCompleted,
            },
          );
        });

        ack?.({ ok: true });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to start match countdown.'));
      }
    });

    socket.on(SOCKET_EVENTS.CHAT_SEND, async (payload, ack) => {
      try {
        const initialGuest = getAuthenticatedSocketGuest(socket);
        lifecycleManager.assertActiveSocket(initialGuest.guestId, socket.id);
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          chatSendPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            allowedStatuses: TEXT_CHAT_ALLOWED_STATUSES,
          },
        );
        lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        const result = await sendLobbyChatMessage(
          guest,
          data.roomId,
          data.text,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            lobbyChatStore,
            assertActiveSocket: () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id),
            io,
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to send chat message.'));
      }
    });

    socket.on(SOCKET_EVENTS.PRESET_SEND, async (payload, ack) => {
      try {
        const initialGuest = getAuthenticatedSocketGuest(socket);
        lifecycleManager.assertActiveSocket(initialGuest.guestId, socket.id);
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          presetSendPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            allowedStatuses: IN_ROUND_ALLOWED_STATUSES,
          },
        );
        lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        const result = await sendInRoundPreset(
          guest,
          data.roomId,
          data.presetId,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            socialRateLimitStore,
            assertActiveSocket: () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id),
            io,
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to send preset message.'));
      }
    });

    socket.on(SOCKET_EVENTS.REACTION_SEND, async (payload, ack) => {
      try {
        const initialGuest = getAuthenticatedSocketGuest(socket);
        lifecycleManager.assertActiveSocket(initialGuest.guestId, socket.id);
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          reactionSendPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            allowedStatuses: REACTION_ALLOWED_STATUSES,
          },
        );
        lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        const result = await sendMatchReaction(guest, data.roomId, data.emoji, {
          prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
          socialRateLimitStore,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(guest.guestId, socket.id),
          io,
        });
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to send reaction.'));
      }
    });

    socket.on(SOCKET_EVENTS.REMATCH_REQUEST, async (payload, ack) => {
      try {
        const initialGuest = getAuthenticatedSocketGuest(socket);
        lifecycleManager.assertActiveSocket(initialGuest.guestId, socket.id);
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          rematchRequestPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            allowedStatuses: ['MATCH_COMPLETED'],
          },
        );
        lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        const result = await matchRematchService.handleRematchAction(
          guest,
          data,
          {
            prisma: options.prisma as RematchPrismaClient | undefined,
            io,
            lifecycleManager,
            matchCountdownService,
            onCountdownCompleted: options.onCountdownCompleted,
            assertActiveSocket: () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id),
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(
          toSocketErrorResponse(error, 'Unable to process rematch action.'),
        );
      }
    });

    socket.on(SOCKET_EVENTS.RESULTS_RETURN_LOBBY, async (payload, ack) => {
      try {
        const initialGuest = getAuthenticatedSocketGuest(socket);
        lifecycleManager.assertActiveSocket(initialGuest.guestId, socket.id);
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          resultsReturnRequestPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            allowedStatuses: ['MATCH_COMPLETED', 'INTERRUPTED'],
          },
        );
        lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        const result = await matchReturnService.requestReturnToLobby(
          guest,
          data,
          {
            prisma: options.prisma as MatchReturnPrismaClient | undefined,
            io,
            lifecycleManager,
            matchCountdownService,
            matchRematchService,
            assertActiveSocket: () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id),
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(
          toSocketErrorResponse(error, 'Unable to return to lobby right now.'),
        );
      }
    });

    socket.on(SOCKET_EVENTS.DRAWING_OPERATION, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const assertActiveSocket = () =>
          lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        assertActiveSocket();
        const result = await drawingStreamService.acceptOperation(
          guest,
          payload,
          {
            prisma: options.prisma,
            roundAuth,
            assertActiveSocket,
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(
          toSocketErrorResponse(error, 'Unable to accept drawing operation.'),
        );
      }
    });

    socket.on(SOCKET_EVENTS.DRAWING_BATCH, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const assertActiveSocket = () =>
          lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        assertActiveSocket();
        const result = await drawingStreamService.acceptBatch(guest, payload, {
          prisma: options.prisma,
          roundAuth,
          assertActiveSocket,
        });
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to accept drawing batch.'));
      }
    });

    socket.on(SOCKET_EVENTS.DRAWING_SYNC, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const assertActiveSocket = () =>
          lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
        assertActiveSocket();
        const result = await drawingStreamService.recoverStream(
          guest,
          payload,
          {
            prisma: options.prisma,
            roundAuth,
            assertActiveSocket,
          },
        );
        if (result.mode === 'delta') {
          ack?.({ ok: true, data: result });
        } else {
          ack?.({ ok: true, data: result });
        }
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to recover drawing state.'));
      }
    });

    socket.on(SOCKET_EVENTS.ROUND_SUBMIT, async (payload, ack) => {
      try {
        const guest = getAuthenticatedSocketGuest(socket);
        const submissionPrisma = options.prisma as
          MatchSubmissionPrismaClient | undefined;

        const result = await lifecycleManager.runWithGuestLock(
          guest.guestId,
          async () => {
            const assertActiveSocket = () =>
              lifecycleManager.assertActiveSocket(guest.guestId, socket.id);
            assertActiveSocket();
            return matchSubmissionService.submitDrawing(guest, payload, {
              prisma: submissionPrisma,
              io,
              assertActiveSocket,
              drawingStreamService,
              matchTimerService,
              artifactStore: submissionArtifactStore,
              onRoundFinalized: options.onRoundFinalized
                ? (context) => {
                    void Promise.resolve(
                      options.onRoundFinalized?.(context),
                    ).catch((error) => {
                      console.error(
                        `[socket] failed to finalize round ${context.roundId}:`,
                        error,
                      );
                    });
                  }
                : undefined,
            });
          },
        );
        ack?.({ ok: true, data: result.submission });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to submit drawing.'));
      }
    });

    await socket.join(guestChannel(guestId));

    try {
      await lifecycleManager.handleSocketConnected(
        guestId,
        socket.id,
        (channel) => socket.join(channel),
        {
          prisma: lifecyclePrisma,
          joinRequestStore,
          hostTransferStore,
          io,
        },
      );
    } catch (error) {
      console.error(
        `[socket] failed to restore room channels for guest ${guestId}:`,
        error,
      );
    }

    console.info(`[socket] connected: ${socket.id} (guest: ${guestId})`);
  });

  return io;
}
