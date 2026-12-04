import type { Server as HttpServer } from 'node:http';
import {
  chatSendPayloadSchema,
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { Server as SocketIOServer, type DefaultEventsMap } from 'socket.io';
import type { GuestPrismaClient } from '../modules/guest/guest.service.js';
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
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
  type RoomLifecyclePrismaClient,
} from '../modules/rooms/roomLifecycle.manager.js';
import {
  sendLobbyChatMessage,
  type RoomsPrismaClient,
} from '../modules/rooms/rooms.service.js';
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
  prisma?: GuestPrismaClient & Partial<RoomLifecyclePrismaClient>;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  lobbyChatStore?: LobbyChatStore;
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
          io,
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

    socket.on(SOCKET_EVENTS.CHAT_SEND, async (payload, ack) => {
      try {
        const { guest, data } = await authorizeSocketRoomCommand(
          socket,
          chatSendPayloadSchema,
          payload,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
          },
        );
        const result = await sendLobbyChatMessage(
          guest,
          data.roomId,
          data.text,
          {
            prisma: lifecyclePrisma as RoomsPrismaClient | undefined,
            lobbyChatStore,
            io,
          },
        );
        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.(toSocketErrorResponse(error, 'Unable to send chat message.'));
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
