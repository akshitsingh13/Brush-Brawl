import type { MatchRecoveryResponse, RoomState } from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMatchRecovery } from '../../../services/api';
import { getErrorMessage } from '../../../utils/errors';
import type { EvaluationStatusCoordinator } from './useEvaluationStatus';
import type { MatchProgressionCoordinator } from './useMatchProgression';
import type { RoundResultCoordinator } from './useRoundResult';
import type { RoundRevealCoordinator } from './useRoundReveal';

export type MatchRecoveryStatus = 'idle' | 'recovering' | 'ready' | 'error';

export interface MatchRecoveryClientState {
  readonly status: MatchRecoveryStatus;
  readonly recovery: MatchRecoveryResponse | null;
  readonly opponentDisconnected: boolean;
  readonly isInterrupted: boolean;
  readonly error: string | null;
}

export const INITIAL_MATCH_RECOVERY_STATE: MatchRecoveryClientState = {
  status: 'idle',
  recovery: null,
  opponentDisconnected: false,
  isInterrupted: false,
  error: null,
};

export interface ClientMatchRecoveryTransport {
  fetchMatchRecovery: (roomId: string) => Promise<MatchRecoveryResponse>;
}

const defaultTransport: ClientMatchRecoveryTransport = {
  fetchMatchRecovery,
};

export function hasDisconnectedOpponent(
  room: RoomState | null,
  currentGuestId: string | null | undefined,
): boolean {
  if (!room || !currentGuestId) {
    return false;
  }
  return room.players.some(
    (p) =>
      p.guestId !== currentGuestId && p.connectionStatus === 'disconnected',
  );
}

/**
 * Coordinates client-side match state restoration across browser refresh
 * and socket reconnect without resetting server deadlines.
 */
export class MatchRecoveryCoordinator {
  private readonly transport: ClientMatchRecoveryTransport;
  private readonly listeners = new Set<
    (state: MatchRecoveryClientState) => void
  >();
  private roomId: string | null = null;
  private currentGuestId: string | null = null;
  private epoch = 0;
  private state: MatchRecoveryClientState = INITIAL_MATCH_RECOVERY_STATE;

  constructor(transport: ClientMatchRecoveryTransport = defaultTransport) {
    this.transport = transport;
  }

  getState(): MatchRecoveryClientState {
    return this.state;
  }

  subscribe(listener: (state: MatchRecoveryClientState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: MatchRecoveryClientState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setScope(roomId: string | null, currentGuestId: string | null): void {
    if (this.roomId === roomId && this.currentGuestId === currentGuestId) {
      return;
    }
    this.epoch++;
    this.roomId = roomId;
    this.currentGuestId = currentGuestId;
    this.setState(INITIAL_MATCH_RECOVERY_STATE);
  }

  syncRoomPresence(room: RoomState | null): void {
    if (!room || room.id !== this.roomId) {
      return;
    }
    const opponentDisconnected = hasDisconnectedOpponent(
      room,
      this.currentGuestId,
    );
    if (opponentDisconnected !== this.state.opponentDisconnected) {
      this.setState({
        ...this.state,
        opponentDisconnected,
      });
    }
  }

  async recover(targets?: {
    progression?: MatchProgressionCoordinator | null;
    reveal?: RoundRevealCoordinator | null;
    evaluationStatus?: EvaluationStatusCoordinator | null;
    roundResult?: RoundResultCoordinator | null;
    onRoundSubmittedRestore?: (hasSubmitted: boolean) => void;
  }): Promise<MatchRecoveryResponse | null> {
    if (!this.roomId) {
      return null;
    }
    const activeEpoch = this.epoch;
    const roomId = this.roomId;

    this.setState({
      ...this.state,
      status: 'recovering',
      error: null,
    });

    try {
      const recovery = await this.transport.fetchMatchRecovery(roomId);
      if (this.epoch !== activeEpoch) {
        return null;
      }

      if (recovery.match && targets?.progression) {
        targets.progression.setScope(roomId, recovery.match.matchId);
        if (recovery.countdown) {
          targets.progression.handleCountdownEvent(recovery.countdown);
        }
        if (recovery.activeRound) {
          targets.progression.handleGameStartedEvent({
            roomId,
            matchId: recovery.match.matchId,
            roundId: recovery.activeRound.roundId,
            roundNumber: recovery.activeRound.roundNumber,
            totalRegularRounds: recovery.match.totalRegularRounds,
            isSuddenDeath: recovery.activeRound.isSuddenDeath,
            targetWord: recovery.activeRound.targetWord,
            startedAt: recovery.activeRound.startedAt,
            endsAt: recovery.activeRound.endsAt,
          });
          targets.onRoundSubmittedRestore?.(recovery.activeRound.hasSubmitted);
        }
        if (recovery.matchResult) {
          targets.progression.handleMatchResultEvent(recovery.matchResult);
        }
      }

      if (recovery.reveal && targets?.reveal) {
        targets.reveal.setScope(roomId, recovery.reveal.roundId);
        await targets.reveal.handleRevealEvent(recovery.reveal);
      }

      if (recovery.evaluationStatus && targets?.evaluationStatus) {
        targets.evaluationStatus.setScope(
          roomId,
          recovery.evaluationStatus.roundId,
        );
        targets.evaluationStatus.handleStatusEvent(recovery.evaluationStatus);
      }

      if (recovery.roundResult && targets?.roundResult) {
        targets.roundResult.setScope(roomId, recovery.roundResult.roundId);
        targets.roundResult.handleResultEvent(recovery.roundResult);
      }

      this.setState({
        status: 'ready',
        recovery,
        opponentDisconnected: hasDisconnectedOpponent(
          recovery.room,
          this.currentGuestId,
        ),
        isInterrupted: recovery.matchResult?.status === 'INTERRUPTED',
        error: null,
      });
      return recovery;
    } catch (error) {
      if (this.epoch !== activeEpoch) {
        return null;
      }
      this.setState({
        ...this.state,
        status: 'error',
        error: getErrorMessage(error, 'Unable to recover match state.'),
      });
      return null;
    }
  }

  destroy(): void {
    this.epoch++;
    this.listeners.clear();
  }
}

export interface UseMatchRecoveryOptions {
  roomId: string | null;
  currentGuestId: string | null;
  transport?: ClientMatchRecoveryTransport;
}

export function useMatchRecovery({
  roomId,
  currentGuestId,
  transport,
}: UseMatchRecoveryOptions) {
  const coordinatorRef = useRef<MatchRecoveryCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new MatchRecoveryCoordinator(transport);
  }
  const coordinator = coordinatorRef.current;

  const [state, setState] = useState<MatchRecoveryClientState>(() =>
    coordinator.getState(),
  );

  useEffect(() => {
    setState(coordinator.getState());
    return coordinator.subscribe(setState);
  }, [coordinator]);

  useEffect(() => {
    coordinator.setScope(roomId, currentGuestId);
  }, [coordinator, roomId, currentGuestId]);

  useEffect(() => {
    return () => {
      coordinator.destroy();
    };
  }, [coordinator]);

  const recover = useCallback(
    (targets?: Parameters<MatchRecoveryCoordinator['recover']>[0]) =>
      coordinator.recover(targets),
    [coordinator],
  );

  const syncRoomPresence = useCallback(
    (room: RoomState | null) => coordinator.syncRoomPresence(room),
    [coordinator],
  );

  return {
    ...state,
    recover,
    syncRoomPresence,
    coordinator,
  };
}
