import { randomUUID } from 'node:crypto';
import {
  IN_ROUND_ALLOWED_STATUSES,
  PRESET_MESSAGES,
  presetMessagePayloadSchema,
  presetSendPayloadSchema,
  REACTION_ALLOWED_STATUSES,
  reactionReceivedPayloadSchema,
  reactionSendPayloadSchema,
  SOCIAL_EVENT_RATE_LIMIT_MS,
  SOCKET_EVENTS,
  type GuestIdentity,
  type PresetMessageId,
  type PresetMessagePayload,
  type ReactionEmoji,
  type ReactionReceivedPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  authorizeRoomMember,
  type RoomAuthorizationPrismaClient,
} from './room.authorization.js';

export type SocialEventKind = 'preset' | 'reaction';

const PRUNE_THRESHOLD = 250;

/**
 * Ephemeral per-room, per-player rate limiter for in-round presets and results reactions.
 */
export class SocialRateLimitStore {
  private readonly lastSentAt = new Map<string, number>();

  consume(
    roomId: string,
    guestId: string,
    kind: SocialEventKind,
    nowMs: number = Date.now(),
  ): void {
    const key = `${roomId}:${guestId}:${kind}`;
    const previous = this.lastSentAt.get(key);
    if (
      previous !== undefined &&
      nowMs - previous < SOCIAL_EVENT_RATE_LIMIT_MS
    ) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Please wait a moment before sending another social event.',
      );
    }

    if (this.lastSentAt.size >= PRUNE_THRESHOLD) {
      this.pruneExpired(nowMs);
    }

    this.lastSentAt.set(key, nowMs);
  }

  pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, sentAtMs] of this.lastSentAt.entries()) {
      if (nowMs - sentAtMs >= SOCIAL_EVENT_RATE_LIMIT_MS) {
        this.lastSentAt.delete(key);
        removed++;
      }
    }
    return removed;
  }

  hasRoomEntries(roomId: string): boolean {
    const prefix = `${roomId}:`;
    for (const key of this.lastSentAt.keys()) {
      if (key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  getEntryCount(): number {
    return this.lastSentAt.size;
  }

  clearRoom(roomId: string): void {
    const prefix = `${roomId}:`;
    for (const key of this.lastSentAt.keys()) {
      if (key.startsWith(prefix)) {
        this.lastSentAt.delete(key);
      }
    }
  }

  clearAll(): void {
    this.lastSentAt.clear();
  }
}

export const defaultSocialRateLimitStore = new SocialRateLimitStore();

export interface SocialServiceDeps {
  prisma?: RoomAuthorizationPrismaClient;
  socialRateLimitStore?: SocialRateLimitStore;
  assertActiveSocket?: () => void;
  io?: TypedSocketServer;
  now?: () => Date;
}

/**
 * Validates active room membership and active-round state, enforces per-player
 * rate limiting, resolves canonical preset text server-side, and broadcasts once.
 */
export async function sendInRoundPreset(
  sender: GuestIdentity,
  rawRoomId: string,
  rawPresetId: PresetMessageId,
  deps: SocialServiceDeps = {},
): Promise<PresetMessagePayload> {
  const { roomId, presetId } = presetSendPayloadSchema.parse({
    roomId: rawRoomId,
    presetId: rawPresetId,
  });
  const prisma = deps.prisma ?? getPrismaClient();
  const rateLimitStore =
    deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
  const now = deps.now ? deps.now() : new Date();

  await authorizeRoomMember(prisma, sender, roomId, {
    allowedStatuses: IN_ROUND_ALLOWED_STATUSES,
  });

  deps.assertActiveSocket?.();

  rateLimitStore.consume(roomId, sender.guestId, 'preset', now.getTime());

  const payload = presetMessagePayloadSchema.parse({
    id: randomUUID(),
    roomId,
    senderGuestId: sender.guestId,
    senderUsername: sender.username,
    presetId,
    text: PRESET_MESSAGES[presetId],
    sentAt: now.toISOString(),
  });

  if (deps.io) {
    deps.io.to(roomChannel(roomId)).emit(SOCKET_EVENTS.PRESET_MESSAGE, payload);
  }

  return payload;
}

/**
 * Validates active room membership and results/reveal state, enforces per-player
 * rate limiting, and broadcasts the room-wide reaction once to the room.
 */
export async function sendMatchReaction(
  sender: GuestIdentity,
  rawRoomId: string,
  rawEmoji: ReactionEmoji,
  deps: SocialServiceDeps = {},
): Promise<ReactionReceivedPayload> {
  const { roomId, emoji } = reactionSendPayloadSchema.parse({
    roomId: rawRoomId,
    emoji: rawEmoji,
  });
  const prisma = deps.prisma ?? getPrismaClient();
  const rateLimitStore =
    deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
  const now = deps.now ? deps.now() : new Date();

  await authorizeRoomMember(prisma, sender, roomId, {
    allowedStatuses: REACTION_ALLOWED_STATUSES,
  });

  deps.assertActiveSocket?.();

  rateLimitStore.consume(roomId, sender.guestId, 'reaction', now.getTime());

  const payload = reactionReceivedPayloadSchema.parse({
    id: randomUUID(),
    roomId,
    fromGuestId: sender.guestId,
    emoji,
    sentAt: now.toISOString(),
  });

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(SOCKET_EVENTS.REACTION_RECEIVED, payload);
  }

  return payload;
}
