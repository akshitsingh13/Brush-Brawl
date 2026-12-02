import {
  roomResponseSchema,
  roomSettingsSchema,
  roomStateSchema,
  type GuestIdentity,
  type RoomSettings,
  type RoomState,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { generateRoomCode } from './room.code.js';

export const MAX_ROOM_CODE_ATTEMPTS = 5;

export const DEFAULT_ROOM_SETTINGS: RoomSettings = roomSettingsSchema.parse({
  difficulty: 'medium',
  rounds: 3,
  roundDurationSeconds: 60,
});

export type RoomsPrismaClient = Pick<PrismaClient, 'room'>;

export interface CreateRoomDeps {
  prisma?: RoomsPrismaClient;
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

      return roomResponseSchema.parse({ room: roomState }).room;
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
