import { randomUUID } from 'node:crypto';
import {
  pendingJoinRequestSchema,
  type GuestIdentity,
  type JoinRequestResolution,
  type PendingJoinRequest,
  type RoomCode,
} from '@draw-battle/shared';
import { AppError } from '../../middleware/errorHandler.js';

export const JOIN_REQUEST_TTL_MS = 30_000;
export const REJECTION_COOLDOWN_MS = 2 * 60 * 1000;
export const LOBBY_INACTIVITY_TTL_MS = 15 * 60 * 1000;

export interface CreateJoinRequestParams {
  roomId: string;
  roomCode: RoomCode;
  requester: GuestIdentity;
  onExpire?: (resolution: JoinRequestResolution) => void;
}

interface StoredJoinRequest {
  request: PendingJoinRequest;
  expiresAtMs: number;
  timer: ReturnType<typeof setTimeout>;
  inProgress: boolean;
  onExpire?: (resolution: JoinRequestResolution) => void;
}

export interface PendingResolutionHandle {
  request: PendingJoinRequest;
  commit: () => void;
  rollback: (rollbackNowMs?: number) => void;
}

function pairKey(roomId: string, guestId: string): string {
  return `${roomId}:${guestId}`;
}

/**
 * In-memory store for ephemeral 30-second join requests and 2-minute rejection cooldowns.
 * Independent of Express and Socket.IO.
 */
export class JoinRequestStore {
  private readonly requestsById = new Map<string, StoredJoinRequest>();
  private readonly pendingByRoomAndGuest = new Map<string, string>();
  private readonly cooldownsByRoomAndGuest = new Map<string, number>();

  getCooldownUntil(
    roomId: string,
    guestId: string,
    nowMs: number = Date.now(),
  ): number | null {
    const key = pairKey(roomId, guestId);
    const until = this.cooldownsByRoomAndGuest.get(key);
    if (until === undefined) {
      return null;
    }
    if (until <= nowMs) {
      this.cooldownsByRoomAndGuest.delete(key);
      return null;
    }
    return until;
  }

  createRequest(
    params: CreateJoinRequestParams,
    nowMs: number = Date.now(),
  ): PendingJoinRequest {
    const key = pairKey(params.roomId, params.requester.guestId);
    const cooldownUntil = this.getCooldownUntil(
      params.roomId,
      params.requester.guestId,
      nowMs,
    );
    if (cooldownUntil !== null) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'You must wait before requesting to join this room again.',
      );
    }

    const existingId = this.pendingByRoomAndGuest.get(key);
    if (existingId) {
      const existing = this.getPendingRequest(existingId, nowMs);
      if (existing) {
        throw new AppError(
          409,
          'CONFLICT',
          'A join request is already pending for this room.',
        );
      }
    }

    const requestId = randomUUID();
    const expiresAtMs = nowMs + JOIN_REQUEST_TTL_MS;
    const request = pendingJoinRequestSchema.parse({
      requestId,
      roomId: params.roomId,
      roomCode: params.roomCode,
      requester: params.requester,
      status: 'PENDING',
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });

    const timer = setTimeout(() => {
      this.expireRequest(requestId);
    }, JOIN_REQUEST_TTL_MS);
    timer.unref?.();

    this.requestsById.set(requestId, {
      request,
      expiresAtMs,
      timer,
      inProgress: false,
      onExpire: params.onExpire,
    });
    this.pendingByRoomAndGuest.set(key, requestId);

    return request;
  }

  getPendingRequest(
    requestId: string,
    nowMs: number = Date.now(),
  ): PendingJoinRequest | null {
    const entry = this.requestsById.get(requestId);
    if (!entry) {
      return null;
    }

    if (entry.expiresAtMs <= nowMs) {
      if (!entry.inProgress) {
        this.expireRequest(requestId);
      }
      return null;
    }

    return entry.request;
  }

  /**
   * Acquires an exclusive in-memory lock on a pending request so concurrent
   * approve/reject/expiry attempts cannot double-resolve it.
   */
  beginResolution(
    requestId: string,
    nowMs: number = Date.now(),
  ): PendingResolutionHandle | null {
    const entry = this.requestsById.get(requestId);
    if (!entry) {
      return null;
    }

    if (entry.expiresAtMs <= nowMs) {
      if (!entry.inProgress) {
        this.expireRequest(requestId);
      }
      return null;
    }

    if (entry.inProgress) {
      throw new AppError(
        409,
        'CONFLICT',
        'This join request is already being processed.',
      );
    }

    entry.inProgress = true;
    const key = pairKey(entry.request.roomId, entry.request.requester.guestId);

    return {
      request: entry.request,
      commit: () => {
        clearTimeout(entry.timer);
        this.requestsById.delete(requestId);
        if (this.pendingByRoomAndGuest.get(key) === requestId) {
          this.pendingByRoomAndGuest.delete(key);
        }
      },
      rollback: (rollbackNowMs: number = nowMs) => {
        const current = this.requestsById.get(requestId);
        if (!current) {
          return;
        }
        current.inProgress = false;
        if (current.expiresAtMs <= rollbackNowMs) {
          this.expireRequest(requestId);
        }
      },
    };
  }

  rejectRequest(
    requestId: string,
    nowMs: number = Date.now(),
  ): { resolution: JoinRequestResolution; cooldownUntil: string } | null {
    const handle = this.beginResolution(requestId, nowMs);
    if (!handle) {
      return null;
    }

    handle.commit();

    const cooldownUntilMs = nowMs + REJECTION_COOLDOWN_MS;
    const key = pairKey(
      handle.request.roomId,
      handle.request.requester.guestId,
    );
    this.cooldownsByRoomAndGuest.set(key, cooldownUntilMs);

    return {
      resolution: {
        requestId: handle.request.requestId,
        roomId: handle.request.roomId,
        requesterGuestId: handle.request.requester.guestId,
        status: 'REJECTED',
      },
      cooldownUntil: new Date(cooldownUntilMs).toISOString(),
    };
  }

  expireRequest(requestId: string): JoinRequestResolution | null {
    const entry = this.requestsById.get(requestId);
    if (!entry || entry.inProgress) {
      return null;
    }

    clearTimeout(entry.timer);
    this.requestsById.delete(requestId);

    const key = pairKey(entry.request.roomId, entry.request.requester.guestId);
    if (this.pendingByRoomAndGuest.get(key) === requestId) {
      this.pendingByRoomAndGuest.delete(key);
    }

    const resolution: JoinRequestResolution = {
      requestId: entry.request.requestId,
      roomId: entry.request.roomId,
      requesterGuestId: entry.request.requester.guestId,
      status: 'EXPIRED',
    };

    entry.onExpire?.(resolution);
    return resolution;
  }

  cancelRequest(requestId: string): boolean {
    const entry = this.requestsById.get(requestId);
    if (!entry || entry.inProgress) {
      return false;
    }

    clearTimeout(entry.timer);
    this.requestsById.delete(requestId);

    const key = pairKey(entry.request.roomId, entry.request.requester.guestId);
    if (this.pendingByRoomAndGuest.get(key) === requestId) {
      this.pendingByRoomAndGuest.delete(key);
    }

    return true;
  }

  cancelRequestsByRequester(guestId: string): string[] {
    const cancelledIds: string[] = [];
    for (const [requestId, entry] of this.requestsById.entries()) {
      if (entry.request.requester.guestId !== guestId) {
        continue;
      }
      if (this.cancelRequest(requestId)) {
        cancelledIds.push(requestId);
      }
    }
    return cancelledIds;
  }

  cancelRequestsByRoom(roomId: string): string[] {
    const cancelledIds: string[] = [];
    for (const [requestId, entry] of this.requestsById.entries()) {
      if (entry.request.roomId !== roomId) {
        continue;
      }
      if (this.cancelRequest(requestId)) {
        cancelledIds.push(requestId);
      }
    }
    return cancelledIds;
  }

  getPendingCount(): number {
    return this.requestsById.size;
  }

  clearAll(): void {
    for (const entry of this.requestsById.values()) {
      clearTimeout(entry.timer);
    }
    this.requestsById.clear();
    this.pendingByRoomAndGuest.clear();
    this.cooldownsByRoomAndGuest.clear();
  }
}

export const defaultJoinRequestStore = new JoinRequestStore();
