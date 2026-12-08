import {
  roundRevealPayloadSchema,
  SOCKET_EVENTS,
  type RevealedDrawingArtifactResponse,
  type RoundRevealPayload,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchRevealedArtifact,
  fetchRevealedRound,
} from '../../../services/api';
import { getErrorMessage } from '../../../utils/errors';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';

export type RoundRevealStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface RoundRevealState {
  readonly status: RoundRevealStatus;
  readonly reveal: RoundRevealPayload | null;
  readonly artifactsBySubmissionId: Readonly<
    Record<string, RevealedDrawingArtifactResponse>
  >;
  readonly error: string | null;
}

export const INITIAL_ROUND_REVEAL_STATE: RoundRevealState = {
  status: 'idle',
  reveal: null,
  artifactsBySubmissionId: {},
  error: null,
};

export interface RoundRevealTransport {
  fetchRevealedRound: (
    roomId: string,
    roundId: string,
  ) => Promise<RoundRevealPayload | null>;
  fetchRevealedArtifact: (
    roomId: string,
    roundId: string,
    submissionId: string,
  ) => Promise<RevealedDrawingArtifactResponse>;
}

const defaultRoundRevealTransport: RoundRevealTransport = {
  fetchRevealedRound,
  fetchRevealedArtifact,
};

/**
 * Framework-independent coordinator for simultaneous round reveal and
 * authorized artifact loading. Ensures both drawings appear together,
 * deduplicates repeat events, and ignores stale round events.
 */
export class RoundRevealCoordinator {
  private readonly transport: RoundRevealTransport;
  private readonly listeners = new Set<(state: RoundRevealState) => void>();
  private roomId: string | null = null;
  private roundId: string | null = null;
  private epoch = 0;
  private state: RoundRevealState = INITIAL_ROUND_REVEAL_STATE;

  constructor(transport: RoundRevealTransport = defaultRoundRevealTransport) {
    this.transport = transport;
  }

  getState(): RoundRevealState {
    return this.state;
  }

  subscribe(listener: (state: RoundRevealState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: RoundRevealState): void {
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
    this.setState(INITIAL_ROUND_REVEAL_STATE);
  }

  async handleRevealEvent(rawPayload: unknown): Promise<void> {
    const parsed = roundRevealPayloadSchema.safeParse(rawPayload);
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

    // Deduplicate identical round reveal once loading or already ready
    if (
      this.state.reveal?.roundId === payload.roundId &&
      (this.state.status === 'loading' || this.state.status === 'ready')
    ) {
      return;
    }

    const activeEpoch = this.epoch;
    this.setState({
      status: 'loading',
      reveal: payload,
      artifactsBySubmissionId: {},
      error: null,
    });

    try {
      const results = await Promise.all(
        payload.drawings.map(async (entry) => {
          if (entry.isBlank) {
            const blankArtifact: RevealedDrawingArtifactResponse = {
              roomId: payload.roomId,
              roundId: payload.roundId,
              submissionId: entry.submissionId,
              guestId: entry.guestId,
              isBlank: true,
              operations: [],
            };
            return [entry.submissionId, blankArtifact] as const;
          }
          if (!entry.artifactRef) {
            throw new Error('Missing authorized drawing artifact reference.');
          }
          const artifact = await this.transport.fetchRevealedArtifact(
            payload.roomId,
            payload.roundId,
            entry.artifactRef,
          );
          return [entry.submissionId, artifact] as const;
        }),
      );

      if (this.epoch !== activeEpoch) {
        return;
      }

      const artifactsBySubmissionId: Record<
        string,
        RevealedDrawingArtifactResponse
      > = {};
      for (const [submissionId, artifact] of results) {
        artifactsBySubmissionId[submissionId] = artifact;
      }

      this.setState({
        status: 'ready',
        reveal: payload,
        artifactsBySubmissionId,
        error: null,
      });
    } catch (error) {
      if (this.epoch !== activeEpoch) {
        return;
      }
      this.setState({
        status: 'error',
        reveal: payload,
        artifactsBySubmissionId: {},
        error: getErrorMessage(error, 'Unable to load revealed drawings.'),
      });
    }
  }

  async restoreReveal(): Promise<boolean> {
    if (!this.roomId || !this.roundId) {
      return false;
    }
    const activeEpoch = this.epoch;
    const roomId = this.roomId;
    const roundId = this.roundId;

    const reveal = await this.transport.fetchRevealedRound(roomId, roundId);
    if (this.epoch !== activeEpoch || !reveal) {
      return false;
    }
    await this.handleRevealEvent(reveal);
    return true;
  }

  destroy(): void {
    this.epoch++;
    this.listeners.clear();
  }
}

export function bindRoundRevealListener(params: {
  socket: DrawingSyncSocket;
  coordinator: RoundRevealCoordinator;
}): () => void {
  const { socket, coordinator } = params;
  if (!socket.on || !socket.off) {
    return () => {};
  }

  const onReveal = (payload: RoundRevealPayload) => {
    void coordinator.handleRevealEvent(payload);
  };

  socket.on(SOCKET_EVENTS.ROUND_REVEAL, onReveal);
  return () => {
    socket.off?.(SOCKET_EVENTS.ROUND_REVEAL, onReveal);
  };
}

export interface UseRoundRevealOptions {
  socket: DrawingSyncSocket | null;
  roomId: string | null;
  roundId: string | null;
  transport?: RoundRevealTransport;
}

export function useRoundReveal({
  socket,
  roomId,
  roundId,
  transport,
}: UseRoundRevealOptions) {
  const coordinatorRef = useRef<RoundRevealCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new RoundRevealCoordinator(transport);
  }
  const coordinator = coordinatorRef.current;

  const [state, setState] = useState<RoundRevealState>(() =>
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
    return bindRoundRevealListener({ socket, coordinator });
  }, [coordinator, socket]);

  useEffect(() => {
    return () => {
      coordinator.destroy();
    };
  }, [coordinator]);

  const restoreReveal = useCallback(
    () => coordinator.restoreReveal(),
    [coordinator],
  );

  return {
    ...state,
    restoreReveal,
    coordinator,
  };
}
