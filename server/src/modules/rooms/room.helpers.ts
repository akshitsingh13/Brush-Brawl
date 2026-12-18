import {
  roomResponseSchema,
  roomStateSchema,
  roomUpdatedPayloadSchema,
  SOCKET_EVENTS,
  type PlayerConnectionStatus,
  type RoomState,
} from '@draw-battle/shared';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';

export interface ActiveRoomMembershipRecord {
  guestId: string;
  isReady: boolean;
  guest: {
    id: string;
    username: string;
    avatar: string;
  };
}

export interface RoomWithActiveMemberships {
  id: string;
  code: string;
  hostId: string;
  status: string;
  joinOpen: boolean;
  difficulty: string;
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  memberships: ActiveRoomMembershipRecord[];
}

export const ACTIVE_MEMBERSHIPS_INCLUDE = {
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
    orderBy: { joinedAt: 'asc' as const },
  },
};

export async function lockRoomForUpdate(
  tx: unknown,
  roomId: string,
): Promise<void> {
  const rawTx = tx as { $queryRaw?: PrismaClient['$queryRaw'] };
  if (typeof rawTx.$queryRaw === 'function') {
    await rawTx.$queryRaw`SELECT id FROM "Room" WHERE id = ${roomId} FOR UPDATE`;
  }
}

export interface MapRoomToStateOptions {
  readonly currentRoundNumber?: number;
}

export function mapRoomToState(
  room: RoomWithActiveMemberships,
  getConnectionStatus: (guestId: string) => PlayerConnectionStatus = () =>
    'connected',
  options?: MapRoomToStateOptions,
): RoomState {
  const roomState = roomStateSchema.parse({
    id: room.id,
    code: room.code,
    status: room.status,
    settings: {
      difficulty: room.difficulty,
      rounds: room.rounds,
      roundDurationSeconds: room.roundDurationSeconds,
    },
    players: room.memberships.map((membership) => ({
      guestId: membership.guest.id,
      username: membership.guest.username,
      avatar: membership.guest.avatar,
      isHost: membership.guest.id === room.hostId,
      isReady: membership.isReady,
      connectionStatus: getConnectionStatus(membership.guest.id),
      score: 0,
    })),
    hostId: room.hostId,
    joinOpen: room.joinOpen,
    ...(options?.currentRoundNumber !== undefined
      ? { currentRoundNumber: options.currentRoundNumber }
      : {}),
    createdAt: room.createdAt.toISOString(),
  });

  return roomResponseSchema.parse({ room: roomState }).room;
}

/**
 * Broadcasts a validated `room:updated` event to all sockets in the room channel.
 */
export function emitRoomUpdated(
  io: TypedSocketServer | undefined,
  roomId: string,
  room: RoomState,
): void {
  if (!io) {
    return;
  }
  io.to(roomChannel(roomId)).emit(
    SOCKET_EVENTS.ROOM_UPDATED,
    roomUpdatedPayloadSchema.parse({ room }),
  );
}
