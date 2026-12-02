import { randomUUID } from 'node:crypto';
import {
  pendingHostTransferSchema,
  type HostTransferResolution,
  type PendingHostTransfer,
} from '@draw-battle/shared';
import { AppError } from '../../middleware/errorHandler.js';

export const HOST_TRANSFER_TTL_MS = 30_000;

export interface CreateHostTransferParams {
  roomId: string;
  fromHostGuestId: string;
  toGuestId: string;
  onExpire?: (resolution: HostTransferResolution) => void;
}

interface StoredHostTransfer {
  transfer: PendingHostTransfer;
  expiresAtMs: number;
  timer: ReturnType<typeof setTimeout>;
  inProgress: boolean;
  cancelled: boolean;
  onExpire?: (resolution: HostTransferResolution) => void;
}

export interface HostTransferResolutionHandle {
  transfer: PendingHostTransfer;
  commit: () => void;
  rollback: (rollbackNowMs?: number) => void;
}

/**
 * In-memory store for ephemeral confirmed manual host-transfer requests.
 * Enforces at most one pending transfer per room and exclusive resolution locking.
 */
export class HostTransferStore {
  private readonly transfersById = new Map<string, StoredHostTransfer>();
  private readonly pendingByRoomId = new Map<string, string>();

  createTransfer(
    params: CreateHostTransferParams,
    nowMs: number = Date.now(),
  ): PendingHostTransfer {
    const existingId = this.pendingByRoomId.get(params.roomId);
    if (existingId) {
      const existing = this.getPendingTransfer(existingId, nowMs);
      if (existing) {
        throw new AppError(
          409,
          'CONFLICT',
          'A host transfer request is already pending for this room.',
        );
      }
    }

    const transferId = randomUUID();
    const expiresAtMs = nowMs + HOST_TRANSFER_TTL_MS;
    const transfer = pendingHostTransferSchema.parse({
      transferId,
      roomId: params.roomId,
      fromHostGuestId: params.fromHostGuestId,
      toGuestId: params.toGuestId,
      status: 'PENDING',
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });

    const timer = setTimeout(() => {
      this.expireTransfer(transferId);
    }, HOST_TRANSFER_TTL_MS);
    timer.unref?.();

    this.transfersById.set(transferId, {
      transfer,
      expiresAtMs,
      timer,
      inProgress: false,
      cancelled: false,
      onExpire: params.onExpire,
    });
    this.pendingByRoomId.set(params.roomId, transferId);

    return transfer;
  }

  getPendingTransfer(
    transferId: string,
    nowMs: number = Date.now(),
  ): PendingHostTransfer | null {
    const entry = this.transfersById.get(transferId);
    if (!entry) {
      return null;
    }

    if (entry.expiresAtMs <= nowMs) {
      if (!entry.inProgress) {
        this.expireTransfer(transferId);
      }
      return null;
    }

    return entry.transfer;
  }

  beginResolution(
    transferId: string,
    nowMs: number = Date.now(),
  ): HostTransferResolutionHandle | null {
    const entry = this.transfersById.get(transferId);
    if (!entry) {
      return null;
    }

    if (entry.expiresAtMs <= nowMs) {
      if (!entry.inProgress) {
        this.expireTransfer(transferId);
      }
      return null;
    }

    if (entry.inProgress) {
      throw new AppError(
        409,
        'CONFLICT',
        'This host transfer request is already being processed.',
      );
    }

    entry.inProgress = true;

    return {
      transfer: entry.transfer,
      commit: () => {
        clearTimeout(entry.timer);
        this.transfersById.delete(transferId);
        if (this.pendingByRoomId.get(entry.transfer.roomId) === transferId) {
          this.pendingByRoomId.delete(entry.transfer.roomId);
        }
      },
      rollback: (rollbackNowMs: number = nowMs) => {
        const current = this.transfersById.get(transferId);
        if (!current) {
          return;
        }
        current.inProgress = false;
        if (current.cancelled) {
          this.transfersById.delete(transferId);
          return;
        }
        if (current.expiresAtMs <= rollbackNowMs) {
          this.expireTransfer(transferId);
        }
      },
    };
  }

  declineTransfer(
    transferId: string,
    nowMs: number = Date.now(),
  ): HostTransferResolution | null {
    const handle = this.beginResolution(transferId, nowMs);
    if (!handle) {
      return null;
    }

    handle.commit();

    return {
      transferId: handle.transfer.transferId,
      roomId: handle.transfer.roomId,
      fromHostGuestId: handle.transfer.fromHostGuestId,
      toGuestId: handle.transfer.toGuestId,
      status: 'DECLINED',
    };
  }

  expireTransfer(transferId: string): HostTransferResolution | null {
    const entry = this.transfersById.get(transferId);
    if (!entry || entry.inProgress) {
      return null;
    }

    clearTimeout(entry.timer);
    this.transfersById.delete(transferId);

    if (this.pendingByRoomId.get(entry.transfer.roomId) === transferId) {
      this.pendingByRoomId.delete(entry.transfer.roomId);
    }

    const resolution: HostTransferResolution = {
      transferId: entry.transfer.transferId,
      roomId: entry.transfer.roomId,
      fromHostGuestId: entry.transfer.fromHostGuestId,
      toGuestId: entry.transfer.toGuestId,
      status: 'EXPIRED',
    };

    entry.onExpire?.(resolution);
    return resolution;
  }

  cancelTransferByRoom(roomId: string): HostTransferResolution | null {
    const transferId = this.pendingByRoomId.get(roomId);
    if (!transferId) {
      return null;
    }

    const entry = this.transfersById.get(transferId);
    if (!entry) {
      this.pendingByRoomId.delete(roomId);
      return null;
    }

    clearTimeout(entry.timer);
    this.pendingByRoomId.delete(roomId);

    if (entry.inProgress) {
      entry.cancelled = true;
    } else {
      this.transfersById.delete(transferId);
    }

    return {
      transferId: entry.transfer.transferId,
      roomId: entry.transfer.roomId,
      fromHostGuestId: entry.transfer.fromHostGuestId,
      toGuestId: entry.transfer.toGuestId,
      status: 'CANCELLED',
    };
  }

  getPendingCount(): number {
    return this.transfersById.size;
  }

  clearAll(): void {
    for (const entry of this.transfersById.values()) {
      clearTimeout(entry.timer);
    }
    this.transfersById.clear();
    this.pendingByRoomId.clear();
  }
}

export const defaultHostTransferStore = new HostTransferStore();
