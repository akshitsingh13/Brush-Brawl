import {
  roundEvaluationStatusPayloadSchema,
  SOCKET_EVENTS,
  type RoundEvaluationStatusPayload,
} from '@draw-battle/shared';
import { useEffect, useRef, useState } from 'react';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';

export class EvaluationStatusCoordinator {
  private readonly listeners = new Set<
    (status: RoundEvaluationStatusPayload | null) => void
  >();
  private roomId: string | null = null;
  private roundId: string | null = null;
  private status: RoundEvaluationStatusPayload | null = null;

  getStatus(): RoundEvaluationStatusPayload | null {
    return this.status;
  }

  subscribe(
    listener: (status: RoundEvaluationStatusPayload | null) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setStatus(next: RoundEvaluationStatusPayload | null): void {
    this.status = next;
    for (const listener of this.listeners) {
      listener(this.status);
    }
  }

  setScope(roomId: string | null, roundId: string | null): void {
    if (this.roomId === roomId && this.roundId === roundId) {
      return;
    }
    this.roomId = roomId;
    this.roundId = roundId;
    this.setStatus(null);
  }

  handleStatusEvent(rawPayload: unknown): void {
    const parsed = roundEvaluationStatusPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return;
    }
    const payload = parsed.data;
    if (
      !this.roomId ||
      !this.roundId ||
      payload.roomId !== this.roomId ||
      payload.roundId !== this.roundId
    ) {
      return;
    }
    this.setStatus(payload);
  }

  clear(): void {
    this.setStatus(null);
  }

  destroy(): void {
    this.listeners.clear();
  }
}

export interface UseEvaluationStatusOptions {
  readonly socket: DrawingSyncSocket | null;
  readonly roomId: string | null;
  readonly roundId: string | null;
}

/**
 * Tracks live and recovered public evaluation status (loading, temporary failure,
 * quota cooldown, and manual retry eligibility) for the active round.
 */
export function useEvaluationStatus({
  socket,
  roomId,
  roundId,
}: UseEvaluationStatusOptions) {
  const coordinatorRef = useRef<EvaluationStatusCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new EvaluationStatusCoordinator();
  }
  const coordinator = coordinatorRef.current;

  const [status, setStatus] = useState<RoundEvaluationStatusPayload | null>(
    () => coordinator.getStatus(),
  );

  useEffect(() => {
    setStatus(coordinator.getStatus());
    return coordinator.subscribe(setStatus);
  }, [coordinator]);

  useEffect(() => {
    coordinator.setScope(roomId, roundId);
  }, [coordinator, roomId, roundId]);

  useEffect(() => {
    if (!socket) {
      return;
    }
    const handleEvent = (payload: unknown) => {
      coordinator.handleStatusEvent(payload);
    };
    socket.on?.(SOCKET_EVENTS.EVALUATION_STATUS, handleEvent);
    return () => {
      socket.off?.(SOCKET_EVENTS.EVALUATION_STATUS, handleEvent);
    };
  }, [coordinator, socket]);

  useEffect(() => {
    return () => {
      coordinator.destroy();
    };
  }, [coordinator]);

  return {
    status,
    coordinator,
  };
}
