import {
  gameCountdownPayloadSchema,
  gameStartedPayloadSchema,
  matchResultPayloadSchema,
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GameStartedPayload,
  type MatchResultPayload,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMatchResult } from '../../../services/api';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';

export type MatchProgressionPhase =
  'idle' | 'countdown' | 'round_active' | 'match_completed';

export interface MatchProgressionState {
  readonly phase: MatchProgressionPhase;
  readonly countdown: GameCountdownPayload | null;
  readonly currentRound: GameStartedPayload | null;
  readonly matchResult: MatchResultPayload | null;
}

export const INITIAL_MATCH_PROGRESSION_STATE: MatchProgressionState = {
  phase: 'idle',
  countdown: null,
  currentRound: null,
  matchResult: null,
};

export interface MatchProgressionTransport {
  fetchMatchResult: (
    roomId: string,
    matchId: string,
  ) => Promise<MatchResultPayload | null>;
}

const defaultMatchProgressionTransport: MatchProgressionTransport = {
  fetchMatchResult,
};

/**
 * Framework-independent coordinator for server-authoritative match
 * progression (next-round countdowns, Sudden Death rounds, and match completion).
 */
export class MatchProgressionCoordinator {
  private readonly transport: MatchProgressionTransport;
  private readonly listeners = new Set<
    (state: MatchProgressionState) => void
  >();
  private roomId: string | null = null;
  private matchId: string | null = null;
  private epoch = 0;
  private state: MatchProgressionState = INITIAL_MATCH_PROGRESSION_STATE;

  constructor(
    transport: MatchProgressionTransport = defaultMatchProgressionTransport,
  ) {
    this.transport = transport;
  }

  getState(): MatchProgressionState {
    return this.state;
  }

  subscribe(listener: (state: MatchProgressionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: MatchProgressionState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setScope(roomId: string | null, matchId: string | null): void {
    if (this.roomId === roomId && this.matchId === matchId) {
      return;
    }
    this.epoch++;
    this.roomId = roomId;
    this.matchId = matchId;
    this.setState(INITIAL_MATCH_PROGRESSION_STATE);
  }

  handleCountdownEvent(rawPayload: unknown): void {
    const parsed = gameCountdownPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return;
    }
    const payload = parsed.data;
    if (
      !this.roomId ||
      payload.roomId !== this.roomId ||
      (this.matchId && payload.matchId !== this.matchId) ||
      this.state.phase === 'match_completed'
    ) {
      return;
    }
    if (payload.cancelled) {
      if (
        this.state.phase === 'idle' &&
        this.state.countdown?.matchId === payload.matchId &&
        this.state.countdown?.cancelled
      ) {
        return;
      }
      this.setState({
        ...this.state,
        phase: 'idle',
        countdown: payload,
      });
      return;
    }
    if (
      this.state.phase === 'countdown' &&
      this.state.countdown?.matchId === payload.matchId &&
      this.state.countdown?.endsAt === payload.endsAt &&
      !this.state.countdown?.cancelled
    ) {
      return;
    }
    this.setState({
      ...this.state,
      phase: 'countdown',
      countdown: payload,
    });
  }

  handleGameStartedEvent(rawPayload: unknown): void {
    const parsed = gameStartedPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return;
    }
    const payload = parsed.data;
    if (
      !this.roomId ||
      payload.roomId !== this.roomId ||
      (this.matchId && payload.matchId !== this.matchId) ||
      this.state.phase === 'match_completed'
    ) {
      return;
    }
    // Ignore stale round numbers behind the current round
    if (
      this.state.currentRound &&
      payload.roundNumber <= this.state.currentRound.roundNumber
    ) {
      return;
    }
    this.setState({
      phase: 'round_active',
      countdown: null,
      currentRound: payload,
      matchResult: null,
    });
  }

  handleMatchResultEvent(rawPayload: unknown): void {
    const parsed = matchResultPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return;
    }
    const payload = parsed.data;
    if (
      !this.roomId ||
      payload.roomId !== this.roomId ||
      (this.matchId && payload.matchId !== this.matchId)
    ) {
      return;
    }
    // Deduplicate identical match result deliveries
    if (
      this.state.phase === 'match_completed' &&
      this.state.matchResult?.matchId === payload.matchId
    ) {
      return;
    }
    this.setState({
      ...this.state,
      phase: 'match_completed',
      countdown: null,
      matchResult: payload,
    });
  }

  async restoreMatchResult(): Promise<boolean> {
    if (!this.roomId || !this.matchId) {
      return false;
    }
    const activeEpoch = this.epoch;
    const result = await this.transport.fetchMatchResult(
      this.roomId,
      this.matchId,
    );
    if (this.epoch !== activeEpoch || !result) {
      return false;
    }
    this.handleMatchResultEvent(result);
    return true;
  }

  destroy(): void {
    this.epoch++;
    this.listeners.clear();
  }
}

export function bindMatchProgressionListeners(params: {
  socket: DrawingSyncSocket;
  coordinator: MatchProgressionCoordinator;
}): () => void {
  const { socket, coordinator } = params;
  if (!socket.on || !socket.off) {
    return () => {};
  }

  const onCountdown = (payload: GameCountdownPayload) => {
    coordinator.handleCountdownEvent(payload);
  };
  const onGameStarted = (payload: GameStartedPayload) => {
    coordinator.handleGameStartedEvent(payload);
  };
  const onMatchResult = (payload: MatchResultPayload) => {
    coordinator.handleMatchResultEvent(payload);
  };

  socket.on(SOCKET_EVENTS.GAME_COUNTDOWN, onCountdown);
  socket.on(SOCKET_EVENTS.GAME_STARTED, onGameStarted);
  socket.on(SOCKET_EVENTS.MATCH_RESULT, onMatchResult);

  return () => {
    socket.off?.(SOCKET_EVENTS.GAME_COUNTDOWN, onCountdown);
    socket.off?.(SOCKET_EVENTS.GAME_STARTED, onGameStarted);
    socket.off?.(SOCKET_EVENTS.MATCH_RESULT, onMatchResult);
  };
}

export interface UseMatchProgressionOptions {
  socket: DrawingSyncSocket | null;
  roomId: string | null;
  matchId: string | null;
  transport?: MatchProgressionTransport;
}

export function useMatchProgression({
  socket,
  roomId,
  matchId,
  transport,
}: UseMatchProgressionOptions) {
  const coordinatorRef = useRef<MatchProgressionCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new MatchProgressionCoordinator(transport);
  }
  const coordinator = coordinatorRef.current;

  const [state, setState] = useState<MatchProgressionState>(() =>
    coordinator.getState(),
  );

  useEffect(() => {
    setState(coordinator.getState());
    return coordinator.subscribe(setState);
  }, [coordinator]);

  useEffect(() => {
    coordinator.setScope(roomId, matchId);
  }, [coordinator, roomId, matchId]);

  useEffect(() => {
    if (!socket) {
      return;
    }
    return bindMatchProgressionListeners({ socket, coordinator });
  }, [coordinator, socket]);

  useEffect(() => {
    return () => {
      coordinator.destroy();
    };
  }, [coordinator]);

  const restoreMatchResult = useCallback(
    () => coordinator.restoreMatchResult(),
    [coordinator],
  );

  return {
    ...state,
    restoreMatchResult,
    coordinator,
  };
}
