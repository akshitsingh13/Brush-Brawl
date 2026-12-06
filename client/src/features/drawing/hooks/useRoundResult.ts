import {
  roundResultPayloadSchema,
  SOCKET_EVENTS,
  type RoundResultPayload,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchRoundResult } from '../../../services/api';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';

export type RoundResultStatus = 'idle' | 'ready';

export interface RoundResultState {
  readonly status: RoundResultStatus;
  readonly result: RoundResultPayload | null;
}

export const INITIAL_ROUND_RESULT_STATE: RoundResultState = {
  status: 'idle',
  result: null,
};

export interface RoundResultTransport {
  fetchRoundResult: (
    roomId: string,
    roundId: string,
  ) => Promise<RoundResultPayload | null>;
}

const defaultRoundResultTransport: RoundResultTransport = {
  fetchRoundResult,
};

/**
 * Framework-independent coordinator for authoritative round results.
 * Ignores stale events, deduplicates repeated deliveries, and supports
 * reconnect restoration without client-side score calculation.
 */
export class RoundResultCoordinator {
  private readonly transport: RoundResultTransport;
  private readonly listeners = new Set<(state: RoundResultState) => void>();
  private roomId: string | null = null;
  private roundId: string | null = null;
  private epoch = 0;
  private state: RoundResultState = INITIAL_ROUND_RESULT_STATE;

  constructor(transport: RoundResultTransport = defaultRoundResultTransport) {
    this.transport = transport;
  }

  getState(): RoundResultState {
    return this.state;
  }

  subscribe(listener: (state: RoundResultState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: RoundResultState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setScope(roomId: string | null, roundId: string | null): void {
    if (this.roomId === roomId && this.roundId === roundId) {
      return;
    }
    this.epoch++;
    this.roomId = roomId;
    this.roundId = roundId;
    this.setState(INITIAL_ROUND_RESULT_STATE);
  }

  handleResultEvent(rawPayload: unknown): void {
    const parsed = roundResultPayloadSchema.safeParse(rawPayload);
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

    // Deduplicate repeated round result deliveries for the same round
    if (
      this.state.status === 'ready' &&
      this.state.result?.roundId === payload.roundId
    ) {
      return;
    }

    this.setState({
      status: 'ready',
      result: payload,
    });
  }

  async restoreResult(): Promise<boolean> {
    if (!this.roomId || !this.roundId) {
      return false;
    }
    const activeEpoch = this.epoch;
    const result = await this.transport.fetchRoundResult(
      this.roomId,
      this.roundId,
    );
    if (this.epoch !== activeEpoch || !result) {
      return false;
    }
    this.handleResultEvent(result);
    return true;
  }

  destroy(): void {
    this.epoch++;
    this.listeners.clear();
  }
}

export function bindRoundResultListener(params: {
  socket: DrawingSyncSocket;
  coordinator: RoundResultCoordinator;
}): () => void {
  const { socket, coordinator } = params;
  if (!socket.on || !socket.off) {
    return () => {};
  }

  const onResult = (payload: RoundResultPayload) => {
    coordinator.handleResultEvent(payload);
  };

  socket.on(SOCKET_EVENTS.ROUND_RESULT, onResult);
  return () => {
    socket.off?.(SOCKET_EVENTS.ROUND_RESULT, onResult);
  };
}

export interface UseRoundResultOptions {
  socket: DrawingSyncSocket | null;
  roomId: string | null;
  roundId: string | null;
  transport?: RoundResultTransport;
}

export function useRoundResult({
  socket,
  roomId,
  roundId,
  transport,
}: UseRoundResultOptions) {
  const coordinatorRef = useRef<RoundResultCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new RoundResultCoordinator(transport);
  }
  const coordinator = coordinatorRef.current;

  const [state, setState] = useState<RoundResultState>(() =>
    coordinator.getState(),
  );

  useEffect(() => {
    setState(coordinator.getState());
    return coordinator.subscribe(setState);
  }, [coordinator]);

  useEffect(() => {
    coordinator.setScope(roomId, roundId);
  }, [coordinator, roomId, roundId]);

  useEffect(() => {
    if (!socket) {
      return;
    }
    return bindRoundResultListener({ socket, coordinator });
  }, [coordinator, socket]);

  useEffect(() => {
    return () => {
      coordinator.destroy();
    };
  }, [coordinator]);

  const restoreResult = useCallback(
    () => coordinator.restoreResult(),
    [coordinator],
  );

  return {
    ...state,
    restoreResult,
    coordinator,
  };
}
