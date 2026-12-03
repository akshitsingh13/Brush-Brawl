import { randomUUID } from 'node:crypto';
import {
  CHAT_RATE_LIMIT_MS,
  lobbyChatMessageSchema,
  type GuestIdentity,
  type LobbyChatMessage,
} from '@draw-battle/shared';
import { AppError } from '../../middleware/errorHandler.js';

export const MAX_CHAT_MESSAGES_PER_ROOM = 200;

function pairKey(roomId: string, guestId: string): string {
  return `${roomId}:${guestId}`;
}

/**
 * Ephemeral in-memory store for lobby chat messages (retained for the room session)
 * and per-player 3-second chat rate limits.
 */
export class LobbyChatStore {
  private readonly messagesByRoom = new Map<string, LobbyChatMessage[]>();
  private readonly lastSentAtByRoomAndGuest = new Map<string, number>();

  addMessage(
    roomId: string,
    sender: GuestIdentity,
    text: string,
    nowMs: number = Date.now(),
  ): LobbyChatMessage {
    const key = pairKey(roomId, sender.guestId);
    const lastSentAt = this.lastSentAtByRoomAndGuest.get(key);
    if (lastSentAt !== undefined && nowMs - lastSentAt < CHAT_RATE_LIMIT_MS) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'You can send one chat message every 3 seconds.',
      );
    }

    const message = lobbyChatMessageSchema.parse({
      id: randomUUID(),
      roomId,
      senderGuestId: sender.guestId,
      senderUsername: sender.username,
      senderAvatar: sender.avatar,
      text,
      createdAt: new Date(nowMs).toISOString(),
    });

    let list = this.messagesByRoom.get(roomId);
    if (!list) {
      list = [];
      this.messagesByRoom.set(roomId, list);
    }
    list.push(message);
    if (list.length > MAX_CHAT_MESSAGES_PER_ROOM) {
      list.splice(0, list.length - MAX_CHAT_MESSAGES_PER_ROOM);
    }

    this.lastSentAtByRoomAndGuest.set(key, nowMs);
    return message;
  }

  getMessages(roomId: string): LobbyChatMessage[] {
    return [...(this.messagesByRoom.get(roomId) ?? [])];
  }

  clearRoom(roomId: string): void {
    this.messagesByRoom.delete(roomId);
    const prefix = `${roomId}:`;
    for (const key of this.lastSentAtByRoomAndGuest.keys()) {
      if (key.startsWith(prefix)) {
        this.lastSentAtByRoomAndGuest.delete(key);
      }
    }
  }

  clearAll(): void {
    this.messagesByRoom.clear();
    this.lastSentAtByRoomAndGuest.clear();
  }
}

export const defaultLobbyChatStore = new LobbyChatStore();
